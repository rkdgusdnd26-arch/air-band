"""연주 판정 데모: 카메라 + 손 추적 + GestureEngine, 판정 상태를 영상 위에 그린다.

이벤트는 JSON 한 줄씩 stdout으로 출력한다 (SSH에서 확인 가능).

예시:
  python3 tools/gesture_demo.py                       # Jetson 모니터에 창 표시
  python3 tools/gesture_demo.py --headless --seconds 20 --log /tmp/events.jsonl
"""
import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from edge.inference.hand_tracker import HandTracker  # noqa: E402  (mediapipe 환경 변수 때문에 먼저 import)

import cv2  # noqa: E402

from edge.capture import open_camera_any  # noqa: E402
from edge.gesture import GestureEngine  # noqa: E402
from edge.gesture.features import thumb_spread  # noqa: E402
from edge.overlay import draw_overlay  # noqa: E402


def parse_args():
    p = argparse.ArgumentParser(description="에어 기타 연주 판정 데모")
    p.add_argument("--source", choices=["csi", "usb"], default="usb")
    p.add_argument("--device", type=int, default=0)
    p.add_argument("--width", type=int, default=640)
    p.add_argument("--height", type=int, default=480)
    p.add_argument("--line-y", type=float, default=0.55, help="가상 현의 높이 (0=위, 1=아래)")
    p.add_argument("--min-speed", type=float, default=0.5, help="스트로크 최소 속도 (화면 높이/초)")
    p.add_argument("--strum-point", choices=["pick", "palm"], default="pick",
                   help="스트로크 기준점: pick=엄지·검지 끝 중간, palm=손바닥 중심")
    p.add_argument("--strum-mode", choices=["both", "down", "pick"], default="both",
                   help="both: 지날 때마다 소리, down: 다운만, pick: 피크를 쥔 상태로 지날 때만(실험)")
    p.add_argument("--headless", action="store_true")
    p.add_argument("--seconds", type=float, default=0, help="지정 시간 후 종료 (0이면 무제한)")
    p.add_argument("--log", default="", help="이벤트를 JSON Lines로 저장할 경로")
    p.add_argument("--snapshot", default="", help="종료 시 마지막 화면 저장 경로")
    p.add_argument("--trace", action="store_true",
                   help="--log에 매 프레임 판정 상태(type=frame)도 기록 (튜닝용)")
    return p.parse_args()


def main():
    args = parse_args()
    cap, device = open_camera_any(args.source, args.device, args.width, args.height)
    tracker = HandTracker(max_num_hands=2)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    engine = GestureEngine(line_y=args.line_y, aspect=float(w) / h, min_speed=args.min_speed,
                           strum_point=args.strum_point, strum_mode=args.strum_mode)
    log = open(args.log, "w") if args.log else None

    print("[demo] {}x{} line_y={} (종료: q 또는 Ctrl+C)".format(w, h, args.line_y), flush=True)
    start = window_start = time.time()
    frames, fps = 0, 0.0
    last_strum = None
    frame = None
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                print("[demo] 프레임 읽기 실패")
                break
            now = time.time()
            hands = tracker.process(frame)
            for ev in engine.update(hands, now):
                line = json.dumps(ev)
                print(line, flush=True)
                if log:
                    log.write(line + "\n")
                if ev["type"] == "strum":
                    last_strum = (now, ev)
            if log and args.trace:
                rec = {"type": "frame", "ts": now, "chord": engine.chord, "hands": len(hands)}
                if engine.fret_hand is not None:
                    rec["fingers"] = engine.finger_states
                    rec["thumb"] = round(thumb_spread(engine.fret_hand.landmarks, engine.aspect), 3)
                if engine.strum_hand is not None:
                    rec["strum_y"] = round(engine.strum_point_fn(engine.strum_hand.landmarks)[1], 3)
                    rec["vy"] = round(engine.strummer.speed, 2)
                    rec["grip"] = round(engine.grip_ratio, 3)
                    rec["strum_ext"] = engine.strum_extended
                    rec["picking"] = engine.picking
                log.write(json.dumps(rec) + "\n")

            frames += 1
            if now - window_start >= 1.0:
                fps, frames, window_start = frames / (now - window_start), 0, now

            if not args.headless or args.snapshot:
                draw_overlay(frame, engine, tracker, hands, last_strum, fps, now)
            if not args.headless:
                cv2.imshow("air-guitar gesture demo", frame)
                if cv2.waitKey(1) & 0xFF == ord("q"):
                    break
            if args.seconds and now - start >= args.seconds:
                break
    except KeyboardInterrupt:
        pass
    finally:
        if args.snapshot and frame is not None:
            cv2.imwrite(args.snapshot, frame)
        if log:
            log.close()
        tracker.close()
        cap.release()
        cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
