"""손 추적 성능 측정: 루프 FPS, 캡처/추론 시간(평균, p50, p95), 손 검출 비율.

예시:
  python3 tools/hand_bench.py --hands 2 --seconds 20 --headless
  python3 tools/hand_bench.py --hands 2                # 모니터 연결 시 화면 표시
"""
import argparse
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from edge.inference.hand_tracker import HandTracker  # noqa: E402  (mediapipe 환경 변수 때문에 먼저 import)

import cv2  # noqa: E402

from edge.capture import open_camera_any  # noqa: E402


def parse_args():
    p = argparse.ArgumentParser(description="MediaPipe Hands 성능 측정")
    p.add_argument("--source", choices=["csi", "usb"], default="usb")
    p.add_argument("--device", type=int, default=0)
    p.add_argument("--width", type=int, default=640)
    p.add_argument("--height", type=int, default=480)
    p.add_argument("--hands", type=int, default=2, help="max_num_hands")
    p.add_argument("--seconds", type=float, default=20)
    p.add_argument("--warmup", type=int, default=30, help="측정에서 제외할 초기 프레임 수")
    p.add_argument("--headless", action="store_true")
    p.add_argument("--snapshot", default="", help="손이 검출된 마지막 프레임 저장 경로")
    return p.parse_args()


def pct(values, q):
    if not values:
        return 0.0
    s = sorted(values)
    return s[min(len(s) - 1, int(round(q / 100.0 * (len(s) - 1))))]


def summary(name, values):
    if not values:
        return "{:<8} n/a".format(name)
    return "{:<8} mean {:6.1f}  p50 {:6.1f}  p95 {:6.1f}  max {:6.1f} ms".format(
        name, sum(values) / len(values), pct(values, 50), pct(values, 95), max(values))


def main():
    args = parse_args()
    cap, _ = open_camera_any(args.source, args.device, args.width, args.height)
    tracker = HandTracker(max_num_hands=args.hands)
    print("[bench] {}x{} max_num_hands={} {}s".format(
        int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)),
        args.hands, args.seconds))

    cap_ms, infer_ms, loop_ms = [], [], []
    hand_counts = {0: 0, 1: 0, 2: 0}
    label_counts = {}
    snap = None
    frame_idx = 0
    start = None
    try:
        while True:
            t0 = time.perf_counter()
            ok, frame = cap.read()
            t1 = time.perf_counter()
            if not ok:
                print("[bench] 프레임 읽기 실패")
                break
            hands = tracker.process(frame)
            t2 = time.perf_counter()

            frame_idx += 1
            if frame_idx == args.warmup:
                start = time.perf_counter()
            if frame_idx > args.warmup:
                cap_ms.append((t1 - t0) * 1000.0)
                infer_ms.append(tracker.last_infer_ms)
                loop_ms.append((t2 - t0) * 1000.0)
                hand_counts[min(len(hands), 2)] += 1
                combo = "+".join(sorted(h.label for h in hands)) or "-"
                label_counts[combo] = label_counts.get(combo, 0) + 1

            if hands and (args.snapshot or not args.headless):
                tracker.draw(frame, hands)
                snap = frame
            if not args.headless:
                cv2.imshow("hand_bench", frame)
                if cv2.waitKey(1) & 0xFF == ord("q"):
                    break
            if start is not None and time.perf_counter() - start >= args.seconds:
                break
    except KeyboardInterrupt:
        pass
    finally:
        n = len(loop_ms)
        if n and start is not None:
            elapsed = time.perf_counter() - start
            print("[bench] frames {}  loop FPS {:.1f}".format(n, n / elapsed))
            print("  " + summary("capture", cap_ms))
            print("  " + summary("infer", infer_ms))
            print("  " + summary("loop", loop_ms))
            print("  hands detected: 0={:.0%} 1={:.0%} 2={:.0%}".format(
                hand_counts[0] / float(n), hand_counts[1] / float(n), hand_counts[2] / float(n)))
            print("  labels: " + "  ".join("{}={:.0%}".format(k, v / float(n))
                                            for k, v in sorted(label_counts.items())))
        if args.snapshot and snap is not None:
            cv2.imwrite(args.snapshot, snap)
            print("[bench] snapshot saved: {}".format(args.snapshot))
        tracker.close()
        cap.release()
        cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
