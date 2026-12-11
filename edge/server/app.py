"""FastAPI 서버: 연주 이벤트 WebSocket 방송, 오버레이 MJPEG 스트림, 웹 클라이언트 제공.

Jetson Nano 시스템 Python 3.6 / FastAPI 0.83 / Uvicorn 0.16 기준
(asyncio.create_task, get_running_loop 같은 3.7+ API는 쓰지 않는다).
"""
import asyncio
import json
import mimetypes
import os
import time

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, Response, StreamingResponse

WEB_DIR = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "web"))
QUEUE_MAX = 200  # 느린 클라이언트 때문에 메모리가 쌓이지 않도록 넘치면 오래된 메시지를 버림
# 구독한 클라이언트에게만 보내는 메시지 종류 (pos: 매 프레임 손 위치, 신스 페이지용)
OPT_IN_TOPICS = ("pos",)
# 소리를 내는 연주 이벤트: 연주 중인 화면(owner) 하나에만, 영상·소리 스위치가 모두 켜졌을 때만 보낸다.
# 브라우저·기기·오래된 탭이 몇 개 붙어 있어도 소리는 한 곳에서만 나게 서버에서 막는다.
PLAY_TOPICS = ("strum", "pos")
BUILD = str(int(time.time()))  # 서버를 다시 띄우면 바뀐다 → 열린 화면이 새 코드로 새로고침

app = FastAPI(title="Air Band Edge Server")
pipeline = None  # __main__에서 설정
_clients = {}  # 클라이언트별 asyncio.Queue → {"id": 번호, "topics": 구독한 OPT_IN_TOPICS 집합}
_loop = None
_next_id = 1
_owner = None  # 지금 연주 중인 화면의 id (마지막으로 claim한 화면)
_switches = {"video": True, "sound": True}  # 모든 화면 공용 영상·소리 스위치


def _enqueue(q, data):
    if q.qsize() >= QUEUE_MAX:
        q.get_nowait()
    q.put_nowait(data)


def broadcast(msg):
    """파이프라인 스레드에서 호출된다. 이벤트 루프로 넘겨 모든 클라이언트 큐에 넣는다."""
    if _loop is None:
        return
    if msg.get("type") == "telemetry":
        msg["clients"] = len(_clients)
    topic = msg.get("type")
    if not allowed(topic, _switches):
        return
    data = json.dumps(msg)
    for q, c in list(_clients.items()):
        if not delivers(topic, c, _owner):
            continue
        _loop.call_soon_threadsafe(_enqueue, q, data)


def allowed(topic, switches):
    """영상이 꺼지면 카메라 연주(코드·스트로크·손 위치) 전부, 소리가 꺼지면 소리 내는 이벤트를 막는다."""
    if topic in ("chord",) + PLAY_TOPICS and not switches["video"]:
        return False
    if topic in PLAY_TOPICS and not switches["sound"]:
        return False
    return True


def delivers(topic, client, owner):
    """이 클라이언트에게 보낼지: 연주 이벤트는 owner에게만, pos는 구독한 경우에만."""
    if topic in PLAY_TOPICS and client["id"] != owner:
        return False
    if topic in OPT_IN_TOPICS and topic not in client["topics"]:
        return False
    return True


def _update_subscribers():
    # 손 위치는 연주 중인 화면만 받으므로, 그 화면이 구독했을 때만 계산한다
    pipeline.pos_subscribers = sum(1 for c in _clients.values() if c["id"] == _owner and "pos" in c["topics"])


def _send_all(msg):
    data = json.dumps(msg)
    for q in list(_clients):
        _enqueue(q, data)


def _set_owner(cid):
    global _owner
    _owner = cid
    _update_subscribers()
    _send_all({"type": "stage", "owner": _owner})


@app.on_event("startup")
async def _startup():
    global _loop
    _loop = asyncio.get_event_loop()
    pipeline.start()


@app.on_event("shutdown")
async def _shutdown():
    pipeline.stop()


async def _sender(ws, q):
    while True:
        await ws.send_text(await q.get())


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    global _next_id
    q = asyncio.Queue()
    cid = _next_id
    _next_id += 1
    _clients[q] = {"id": cid, "topics": set()}
    await q.put(json.dumps({
        "type": "hello", "ts": time.time(), "chord": pipeline.chord, "config": pipeline.config(),
        "hands": pipeline.hands_state, "id": cid, "owner": _owner, "switches": _switches, "build": BUILD,
    }))
    sender = asyncio.ensure_future(_sender(ws, q))
    try:
        while True:
            msg = json.loads(await ws.receive_text())
            if msg.get("type") == "ping":  # 왕복 지연 측정
                _enqueue(q, json.dumps({"type": "pong", "t": msg.get("t"), "server_ts": time.time()}))
            elif msg.get("type") == "config":  # 스튜디오 판정 설정 → 적용 후 모든 클라이언트에 config 방송
                pipeline.request_config(msg)
            elif msg.get("type") == "subscribe":  # {"type": "subscribe", "topics": ["pos"]}
                _clients[q]["topics"] = set(msg.get("topics") or []) & set(OPT_IN_TOPICS)
                _update_subscribers()
            elif msg.get("type") == "claim":  # 이 화면에서 연주하겠다 (보고 있는 화면이 보낸다)
                if _owner != cid:
                    _set_owner(cid)
            elif msg.get("type") == "switches":  # {"type": "switches", "video": bool, "sound": bool}
                for key in ("video", "sound"):
                    if isinstance(msg.get(key), bool):
                        _switches[key] = msg[key]
                _send_all({"type": "switches", "video": _switches["video"], "sound": _switches["sound"]})
    except (WebSocketDisconnect, ValueError):
        pass
    finally:
        _clients.pop(q, None)
        if _owner == cid:
            _set_owner(None)  # 연주하던 화면이 닫히면 남은 화면 중 보고 있는 화면이 다시 가져간다
        else:
            _update_subscribers()
        sender.cancel()


@app.get("/stream.mjpg")
def stream(overlay: int = 1):
    """판정 오버레이 영상. ?overlay=0이면 표시 없는 영상 (아케이드·신스 배경용)."""
    return StreamingResponse(pipeline.mjpeg_frames(overlay=bool(overlay)),
                             media_type="multipart/x-mixed-replace; boundary=frame")


def _page(name):
    with open(os.path.join(WEB_DIR, name), encoding="utf-8") as f:
        return f.read()


@app.get("/", response_class=HTMLResponse)
def index():
    return _page("index.html")


@app.get("/arcade", response_class=HTMLResponse)
def arcade():
    return _page("arcade.html")


@app.get("/synth", response_class=HTMLResponse)
def synth():
    return _page("synth.html")


@app.get("/static/{path:path}")
def static(path: str):
    full = os.path.realpath(os.path.join(WEB_DIR, path))
    if not full.startswith(WEB_DIR + os.sep) or not os.path.isfile(full):
        return Response(status_code=404)
    with open(full, "rb") as f:
        body = f.read()
    media_type = mimetypes.guess_type(full)[0] or "application/octet-stream"
    return Response(body, media_type=media_type, headers={"Cache-Control": "no-cache"})
