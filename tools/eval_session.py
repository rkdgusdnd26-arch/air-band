"""성능 평가 세션: 실행 중인 엣지 서버 옆에서 지정 시간 동안 지표를 모아 요약한다 (Jetson에서 실행).

모으는 것:
  - 서버 WebSocket: telemetry(FPS, 추론, 엣지 지연), strum/chord 이벤트, ping 왕복
  - tegrastats: CPU 코어 사용률, GPU(GR3D) 사용률, RAM, 온도, 전력(POM_5V_IN)
  - 서버 프로세스: CPU 사용률(코어 1개 = 100%), RSS 메모리
  - (선택) MJPEG 영상 시청자 1명 흉내: 받은 프레임 수

예시:
  python3 tools/eval_session.py --name idle --seconds 180 --stream
  python3 tools/eval_session.py --name play --seconds 120 --stream
결과: /tmp/eval_<name>.jsonl (원자료), /tmp/eval_<name>.json (요약)
"""
import argparse
import asyncio
import json
import os
import re
import subprocess
import threading
import time
import urllib.request

import websockets

PIDFILE = "/tmp/air-guitar-server.pid"
CLK_TCK = os.sysconf("SC_CLK_TCK")


def pct(values, q):
    if not values:
        return None
    s = sorted(values)
    return s[min(len(s) - 1, int(round(q / 100.0 * (len(s) - 1))))]


def stats(values):
    if not values:
        return None
    return {"mean": round(sum(values) / len(values), 2), "min": round(min(values), 2),
            "p50": round(pct(values, 50), 2), "p95": round(pct(values, 95), 2),
            "max": round(max(values), 2), "n": len(values)}


# ---- tegrastats ----
def parse_tegrastats(line):
    rec = {}
    m = re.search(r"RAM (\d+)/(\d+)MB", line)
    if m:
        rec["ram_mb"], rec["ram_total_mb"] = int(m.group(1)), int(m.group(2))
    m = re.search(r"CPU \[([^\]]+)\]", line)
    if m:
        cores = [int(c.split("%")[0]) for c in m.group(1).split(",") if "%" in c]
        if cores:
            rec["cpu_pct"] = sum(cores) / float(len(cores))
    m = re.search(r"GR3D_FREQ (\d+)%", line)
    if m:
        rec["gpu_pct"] = int(m.group(1))
    for name in ("CPU", "GPU"):
        m = re.search(r"\b{}@([\d.]+)C".format(name), line)
        if m:
            rec[name.lower() + "_temp"] = float(m.group(1))
    m = re.search(r"POM_5V_IN (\d+)/", line)
    if m:
        rec["power_mw"] = int(m.group(1))
    return rec


def tegrastats_thread(samples, stop):
    try:
        proc = subprocess.Popen(["tegrastats", "--interval", "1000"], stdout=subprocess.PIPE,
                                universal_newlines=True)
    except OSError as e:
        print("[eval] tegrastats 실행 실패: {}".format(e))
        return
    while not stop.is_set():
        line = proc.stdout.readline()
        if not line:
            break
        rec = parse_tegrastats(line)
        rec["ts"] = time.time()
        samples.append(rec)
    proc.terminate()


# ---- 서버 프로세스 CPU / 메모리 ----
def proc_thread(pid, samples, stop):
    def read():
        with open("/proc/{}/stat".format(pid)) as f:
            fields = f.read().rsplit(")", 1)[1].split()
        ticks = int(fields[11]) + int(fields[12])  # utime + stime
        with open("/proc/{}/status".format(pid)) as f:
            rss = next(int(l.split()[1]) for l in f if l.startswith("VmRSS"))
        return ticks, rss

    try:
        prev_ticks, _ = read()
    except (IOError, OSError):
        print("[eval] 서버 프로세스 {}를 읽을 수 없습니다".format(pid))
        return
    prev_t = time.time()
    while not stop.wait(1.0):
        try:
            ticks, rss = read()
        except (IOError, OSError):
            break
        now = time.time()
        samples.append({"ts": now, "cpu_pct": (ticks - prev_ticks) / CLK_TCK / (now - prev_t) * 100.0,
                        "rss_mb": rss / 1024.0})
        prev_ticks, prev_t = ticks, now


# ---- 영상 시청자 흉내 ----
def stream_thread(url, counter, stop):
    try:
        resp = urllib.request.urlopen(url, timeout=10)
        while not stop.is_set():
            chunk = resp.read(65536)
            if not chunk:
                break
            counter[0] += chunk.count(b"--frame")
        resp.close()
    except Exception as e:  # 평가 도구라 원인만 남기고 계속
        print("[eval] stream 오류: {}".format(e))


# ---- WebSocket ----
async def ws_collect(url, seconds, out):
    async with websockets.connect(url) as ws:
        async def pinger():
            while True:
                await ws.send(json.dumps({"type": "ping", "t": time.time() * 1000.0}))
                await asyncio.sleep(1.0)

        task = asyncio.ensure_future(pinger())
        end = time.time() + seconds
        try:
            while True:
                left = end - time.time()
                if left <= 0:
                    break
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=left)
                except asyncio.TimeoutError:
                    break
                msg = json.loads(raw)
                msg["_recv"] = time.time()
                out.append(msg)
        finally:
            task.cancel()


def summarize(name, seconds, msgs, teg, procs, stream_frames, args):
    tele = [m for m in msgs if m["type"] == "telemetry"]
    strums = [m for m in msgs if m["type"] == "strum"]
    chords = [m for m in msgs if m["type"] == "chord"]
    pongs = [m for m in msgs if m["type"] == "pong"]
    return {
        "name": name, "seconds": seconds, "stream_viewer": args.stream,
        "server_fps": stats([t["fps"] for t in tele]),
        "infer_ms": stats([t["infer_ms"] for t in tele]),
        "edge_latency_ms": stats([t["e2e_ms"] for t in tele]),
        "hands_avg": round(sum(t["hands"] for t in tele) / len(tele), 2) if tele else None,
        "strums": len(strums), "chord_changes": len(chords),
        "strum_latency_ms": stats([s["latency_ms"] for s in strums]),
        "ws_rtt_local_ms": stats([m["_recv"] * 1000.0 - m["t"] for m in pongs]),
        "stream_fps": round(stream_frames / float(seconds), 1) if args.stream else None,
        "jetson_cpu_pct": stats([r["cpu_pct"] for r in teg if "cpu_pct" in r]),
        "jetson_gpu_pct": stats([r["gpu_pct"] for r in teg if "gpu_pct" in r]),
        "jetson_ram_mb": stats([r["ram_mb"] for r in teg if "ram_mb" in r]),
        "cpu_temp_c": stats([r["cpu_temp"] for r in teg if "cpu_temp" in r]),
        "gpu_temp_c": stats([r["gpu_temp"] for r in teg if "gpu_temp" in r]),
        "power_mw": stats([r["power_mw"] for r in teg if "power_mw" in r]),
        "server_cpu_pct_of_core": stats([p["cpu_pct"] for p in procs]),
        "server_rss_mb": stats([p["rss_mb"] for p in procs]),
    }


def main():
    p = argparse.ArgumentParser(description="엣지 서버 성능 평가 세션")
    p.add_argument("--name", default="session")
    p.add_argument("--seconds", type=float, default=120)
    p.add_argument("--host", default="127.0.0.1:8000")
    p.add_argument("--stream", action="store_true", help="MJPEG 영상 시청자 1명을 흉내 낸다")
    args = p.parse_args()

    with open(PIDFILE) as f:
        pid = int(f.read().strip())
    stop = threading.Event()
    teg, procs, msgs, frames = [], [], [], [0]
    threads = [threading.Thread(target=tegrastats_thread, args=(teg, stop), daemon=True),
               threading.Thread(target=proc_thread, args=(pid, procs, stop), daemon=True)]
    if args.stream:
        threads.append(threading.Thread(
            target=stream_thread, args=("http://{}/stream.mjpg".format(args.host), frames, stop), daemon=True))
    for t in threads:
        t.start()

    print("[eval] {} {}s (server pid {}, stream {})".format(args.name, args.seconds, pid, args.stream), flush=True)
    loop = asyncio.get_event_loop()
    loop.run_until_complete(ws_collect("ws://{}/ws".format(args.host), args.seconds, msgs))
    stop.set()
    time.sleep(1.2)

    with open("/tmp/eval_{}.jsonl".format(args.name), "w") as f:
        for kind, rows in (("ws", msgs), ("tegrastats", teg), ("proc", procs)):
            for r in rows:
                f.write(json.dumps(dict(r, _kind=kind)) + "\n")
    summary = summarize(args.name, args.seconds, msgs, teg, procs, frames[0], args)
    with open("/tmp/eval_{}.json".format(args.name), "w") as f:
        json.dump(summary, f, indent=2, ensure_ascii=False)
    print(json.dumps(summary, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
