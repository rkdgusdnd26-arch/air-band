#!/bin/bash
# 엣지 서버를 백그라운드로 (재)시작한다. 로그: /tmp/air-guitar-server.log
#   bash tools/run_server.sh [서버 옵션...]     예) bash tools/run_server.sh --line-y 0.6
#   bash tools/run_server.sh stop
cd "$(dirname "$0")/.."
PIDFILE=/tmp/air-guitar-server.pid
LOG=/tmp/air-guitar-server.log

# 이전 서버를 모두 종료한다. 영상 스트림 연결이나 MediaPipe 스레드 때문에 SIGTERM으로
# 끝나지 않는 경우가 있어(카메라를 계속 점유함), 5초 기다린 뒤 강제 종료한다.
PIDS=$(pgrep -f "python3 -m edge.server")
if [ -n "$PIDS" ]; then
  kill $PIDS 2>/dev/null
  for _ in 1 2 3 4 5; do
    sleep 1
    PIDS=$(pgrep -f "python3 -m edge.server") || break
  done
  [ -n "$PIDS" ] && kill -9 $PIDS 2>/dev/null && echo "force killed: $PIDS"
fi
rm -f "$PIDFILE"
[ "$1" = "stop" ] && { echo "stopped"; exit 0; }

# MediaPipe GPU 빌드는 데스크톱 세션(:0)의 EGL이 필요하다
export DISPLAY=${DISPLAY:-:0}
nohup python3 -m edge.server "$@" > "$LOG" 2>&1 &
echo $! > "$PIDFILE"
echo "started pid $(cat $PIDFILE), log $LOG"
