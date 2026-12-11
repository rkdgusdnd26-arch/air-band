"""카메라 입력 확인 + 실측 FPS 측정.

예시:
  python3 tools/camera_test.py --source csi
  python3 tools/camera_test.py --source usb --device 0 --headless --seconds 10
"""
import argparse
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import cv2  # noqa: E402

from edge.capture import open_camera_any  # noqa: E402


def parse_args():
    p = argparse.ArgumentParser(description="카메라 입력 및 FPS 테스트")
    p.add_argument("--source", choices=["csi", "usb"], default="usb")
    p.add_argument("--device", type=int, default=0, help="CSI sensor-id 또는 USB 장치 번호")
    p.add_argument("--width", type=int, default=1280)
    p.add_argument("--height", type=int, default=720)
    p.add_argument("--fps", type=int, default=30)
    p.add_argument("--flip", type=int, default=0, help="CSI 전용 flip-method (0~7)")
    p.add_argument("--headless", action="store_true", help="화면 없이 실행 (SSH 접속 시)")
    p.add_argument("--seconds", type=float, default=0, help="지정 시간 후 종료 (0이면 무제한)")
    p.add_argument("--snapshot", default="", help="마지막 프레임을 저장할 경로")
    return p.parse_args()


def main():
    args = parse_args()
    cap, _ = open_camera_any(args.source, args.device, args.width, args.height, args.fps, args.flip)

    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    print("[camera] opened: source={} device={} {}x{}".format(args.source, args.device, w, h))

    start = window_start = time.time()
    frames = total = 0
    fps = 0.0
    frame = None
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                print("[camera] 프레임 읽기 실패")
                break
            frames += 1
            total += 1

            now = time.time()
            if now - window_start >= 1.0:
                fps = frames / (now - window_start)
                print("[camera] {:.1f} FPS".format(fps))
                frames, window_start = 0, now

            if not args.headless:
                cv2.putText(frame, "{:.1f} FPS".format(fps), (10, 30),
                            cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 255, 0), 2)
                cv2.imshow("camera_test", frame)
                if cv2.waitKey(1) & 0xFF == ord("q"):
                    break

            if args.seconds and now - start >= args.seconds:
                break
    except KeyboardInterrupt:
        pass
    finally:
        elapsed = time.time() - start
        if elapsed > 0:
            print("[camera] 평균 {:.1f} FPS ({} frames / {:.1f}s)".format(total / elapsed, total, elapsed))
        if args.snapshot and frame is not None:
            cv2.imwrite(args.snapshot, frame)
            print("[camera] snapshot saved: {}".format(args.snapshot))
        cap.release()
        cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
