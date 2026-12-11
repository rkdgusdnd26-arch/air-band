"""엣지 서버 실행.

  cd ~/air-guitar && python3 -m edge.server [--port 8000] [--line-y 0.55]
브라우저: http://<jetson-ip>:8000
"""
import argparse
import os

from edge.server.pipeline import VisionPipeline  # mediapipe 환경 변수 설정을 위해 먼저 import

import uvicorn  # noqa: E402

from edge.server import app as app_module  # noqa: E402


def main():
    p = argparse.ArgumentParser(description="Air Band 엣지 서버")
    p.add_argument("--host", default="0.0.0.0")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--source", choices=["csi", "usb"], default="usb")
    p.add_argument("--device", type=int, default=0)
    p.add_argument("--width", type=int, default=640)
    p.add_argument("--height", type=int, default=480)
    p.add_argument("--line-y", type=float, default=0.55)
    p.add_argument("--min-speed", type=float, default=0.5)
    p.add_argument("--strum-point", choices=["pick", "palm"], default="pick")
    p.add_argument("--strum-mode", choices=["both", "down", "pick"], default="both",
                   help="both: 지날 때마다 소리, down: 다운만, pick: 피크를 쥔 상태로 지날 때만(실험)")
    args = p.parse_args()

    app_module.pipeline = VisionPipeline(
        app_module.broadcast, args.source, args.device, args.width, args.height,
        line_y=args.line_y, min_speed=args.min_speed, strum_point=args.strum_point,
        strum_mode=args.strum_mode)
    uvicorn.run(app_module.app, host=args.host, port=args.port, log_level="info")
    # MediaPipe 네이티브 스레드가 남아 정상 종료가 멈추는 경우가 있어 바로 프로세스를 끝낸다
    os._exit(0)


if __name__ == "__main__":
    main()
