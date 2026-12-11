# M4. 실시간 통신 (Edge Server + Web Monitor)

## 구조

```
Jetson
  CaptureThread ──(최신 프레임 1장)──▶ vision 스레드: HandTracker → GestureEngine
                                              │ emit(event / telemetry)
                                              ▼
  FastAPI (uvicorn, asyncio)
    WS  /ws          연주 이벤트, 텔레메트리 방송 / ping→pong
    GET /stream.mjpg 판정 오버레이 영상 (요청이 있을 때만 그림, 최대 15 FPS)
        ?overlay=0   표시 없는 거울 영상 (아케이드·신스 배경). 두 종류를 동시에 볼 때만 프레임을 복사한다
    GET /            웹 모니터 (web/index.html), /static/* (web/)
PC 브라우저: http://<jetson-ip>:8000 → Web Audio로 기타 소리 합성
```

- 캡처와 추론을 스레드로 분리: 추론은 항상 최신 프레임만 처리하고 밀린 프레임은 버린다 (지연 누적 없음).
- MediaPipe(EGL)는 실제로 추론하는 vision 스레드에서 생성한다.
- 스레드 → asyncio 전달은 `loop.call_soon_threadsafe`, 클라이언트별 큐(최대 200, 넘치면 오래된 것부터 버림).
- 소리 합성은 브라우저에서 한다 (Jetson 부하 분산). Karplus-Strong으로 음별 파형을 미리 만들고, 다운은 저음 줄부터, 업은 고음 줄부터 시차를 두고 재생. 같은 줄을 다시 치면 이전 울림을 멈춘다.

## 메시지

| type | 방향 | 필드 |
|---|---|---|
| `hello` | 서버→클라 | `chord`, `chords` (손가락 수→코드) |
| `chord` | 서버→클라 | `chord`(null=뮤트), `fingers`, `latency_ms` |
| `strum` | 서버→클라 | `chord`, `direction`, `velocity`, `latency_ms` (캡처→이벤트 생성) |
| `telemetry` | 서버→클라 (1초) | `fps`, `infer_ms`, `e2e_ms`, `hands`, `chord`, `gpu_temp`, `clients` |
| `ping` / `pong` | 클라↔서버 | `t` (클라이언트 시각, 왕복 지연 계산) |
| `error` | 서버→클라 | `message` (vision 스레드 예외) |

## 실행

```bash
cd ~/air-guitar
bash tools/run_server.sh                 # 백그라운드 (재)시작, 로그 /tmp/air-guitar-server.log
bash tools/run_server.sh --line-y 0.6    # 옵션 전달
bash tools/run_server.sh stop
```

브라우저에서 `http://<jetson-ip>:8000` → "소리 켜고 시작" 클릭.
카메라 없이 소리만 확인: 숫자 0~5로 코드, ↓/↑로 스트로크.

## 검증 (2026-10-27, PC에서 확인)

- `/`, `/static/*` 200, WebSocket hello/pong/telemetry 수신 확인
- MJPEG 스트림: 4초에 40프레임 (9.9 FPS), 오버레이 포함
- 텔레메트리: 손 없음 기준 추론 20 ms, 엣지 지연(캡처→판정) 23 ms, 손 추적 중 29~43 ms

## 웹 연동 실연주 (2026-10-27, 90초, 브라우저에서 소리 재생)

| 항목 | 결과 |
|---|---|
| 스트로크 | **279회** (다운 144 / 업 135), 세기 평균 0.64 |
| 코드 변경 | 62회, 6가지 모두 사용 (C 36, G 59, Am 61, F 59, Em 44, 뮤트 20 스트로크) |
| 두 손 검출 | 평균 1.94개 (거의 항상 두 손) |
| 서버 FPS | 평균 26.8 (최저 23.8) |
| 엣지 지연 (캡처→이벤트) | p50 36 ms, p95 49 ms, 최대 74 ms |
| 400 ms 미만 코드 | 6회 (144 ms 1회는 깜빡임으로 보임) |
| 150 ms 미만 스트로크 간격 | 3회 (126~148 ms, 빠른 왕복일 가능성) |

엣지 지연에는 카메라 노출·USB 전송, 네트워크, 브라우저 오디오 출력 지연이 포함되지 않는다. 체감 지연은 이보다 크다.

## 카메라 끊김 대응

- 1차 연주 테스트 중 카메라를 건드려 USB가 11초 동안 3번 끊겼고, 다시 연결되며 `/dev/video0` → `/dev/video1`로 번호가 바뀌었다.
  서버는 계속 video0을 읽어 영상이 멈췄다 (`VIDIOC_DQBUF: No such device`).
- 조치: `CaptureThread`가 읽기 실패 1초 이상이면 `open_camera_any()`로 지정 장치와 다른 `/dev/videoN`을 차례로 시도해 재연결한다.
  클라이언트에 `{"type": "status", "camera": "lost" | "ok"}`를 보내고 웹 상단 상태에 표시한다.
- 실제 USB 재연결 상황에서의 동작은 아직 확인하지 않았다.

## 발견한 문제: 카메라 18.7 FPS

- 서버 FPS가 18.7로 고정. 카메라 단독 측정도 18.7 FPS (12시 30분 측정은 28~30 FPS).
- 추론+판정은 23 ms라 처리 여력은 40 FPS 이상 → **병목은 카메라**.
- USB 웹캠이 실내 조명이 어두우면 자동 노출로 노출 시간을 늘려 프레임레이트를 낮추는 것으로 추정.
  OpenCV로는 이 웹캠의 노출 속성을 바꿀 수 없다 (`property exposure is not supported`).
- `v4l-utils`로 확인한 결과 이 웹캠은 **밝기 외의 컨트롤(노출, 노출 우선순위)을 지원하지 않는다**.
- 방을 밝게 하자 **30 FPS로 회복**했다 (추론 20 ms, 엣지 지연 23 ms). → 데모 환경은 조명을 충분히 밝게 해야 한다.
