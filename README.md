# Air Band — Jetson 엣지 AI 기반 실시간 핸드 제스처 악기 연주 플랫폼

> NVIDIA Jetson Nano에서 카메라 비전으로 손동작을 인식하여 **기타·신스를 맨손으로** 연주하고,
> 연주 이벤트를 실시간 웹 플랫폼(기타 / 신스 / 게임)으로 전송하는 시스템.
> (처음 이름은 Air Guitar였고, 폴더·저장 키 `air-guitar`·`airguitar.*`는 호환을 위해 그대로 둔다)

---

## 1. 프로젝트 개요

AI 기반 인터랙티브 콘텐츠와 비접촉 인터페이스에 대한 관심이 커지고 있습니다. 이 프로젝트는 마우스, 키보드, 물리 악기 대신 **카메라에 비친 손의 위치와 동작만으로** 기타를 연주하는 시스템을 만듭니다.

- **엣지 추론**: Jetson Nano의 GPU와 TensorRT로 손가락 키포인트를 실시간 추적합니다.
- **연주 판정**: 왼손 위치로 코드(운지)를 인식하고, 오른손 스트로크 모션으로 연주 타이밍을 판정합니다.
- **실시간 통신**: FastAPI 기반 비동기 WebSocket으로 연주 이벤트와 텔레메트리를 웹에 전송합니다.
- **듀얼 웹 인터페이스**: 음색과 이펙터를 제어하는 **스튜디오 모드**, 낙하 노트에 맞춰 채점하는 **아케이드 모드**를 제공합니다.

### 목표
- 고가의 물리 장비 없이 직관적인 음악 교육과 엔터테인먼트 경험을 제공합니다.
- 임베디드 엣지 비전과 웹 기술을 결합한 저지연 고효율 Edge AI 플랫폼을 구현합니다.

---

## 2. 시스템 아키텍처

```
┌──────────────────────── Jetson Nano (Edge) ────────────────────────┐
│                                                                    │
│  Camera ──► Capture ──► Hand Pose Inference ──► Gesture Engine     │
│ (CSI/USB)  (GStreamer)   (TensorRT, 21 kpts)    ├─ 왼손: 코드 인식  │
│                                                 └─ 오른손: 스트로크 │
│                                                        │           │
│                                     Event / Telemetry Generator    │
│                                                        │           │
│                                  FastAPI (WebSocket + 영상 스트림) │
└────────────────────────────────────────────────────────┼───────────┘
                                                         │  LAN
                          ┌──────────────────────────────▼───────────┐
                          │  Web Client (반응형)                     │
                          │  ├─ Studio Mode : 영상 오버레이, 음색/FX │
                          │  ├─ Arcade Mode : 낙하 노트, 정확도 채점 │
                          │  └─ Audio Engine: 브라우저에서 소리 합성 │
                          └──────────────────────────────────────────┘
```

**부하 분산 원칙**: Jetson은 인식과 이벤트 생성만 맡고, **소리 합성과 렌더링은 웹 클라이언트**가 맡습니다.

---

## 3. 핵심 기능

### 3.1 손 인식 (Edge Vision)
- 손 키포인트(21점) 추정과 좌우 손 구분
- TensorRT 최적화(FP16)로 실시간 추론
- 목표 성능: **≥ 20 FPS**, 인식부터 이벤트 송신까지 **≤ 100 ms** *(가목표, 측정 후 조정)*

### 3.2 연주 판정 (Gesture Engine)
| 손 | 역할 | 판정 방식 (초안) |
|---|---|---|
| 왼손 | 코드 운지 | 펼친 손가락 개수로 코드 선택 (1=C, 2=G, 3=Am, 4=F, 5=Em, 주먹=뮤트) |
| 오른손 | 스트로크 | 가상 현(수평선) 통과 감지, 속도로 세기, 방향으로 다운/업 판정 |

- 노이즈 억제를 위한 스무딩, 디바운스, 쿨다운

### 3.3 실시간 통신
- WebSocket으로 연주 이벤트와 텔레메트리 push
- 카메라 영상 스트림 (MJPEG 또는 WebSocket 바이너리, 추후 결정)

### 3.4 웹 플랫폼
- **스튜디오 모드**: 실시간 카메라 + 키포인트 오버레이, 현재 코드 표시, 음색 선택(어쿠스틱, 일렉 등), 이펙터(리버브, 디스토션, 딜레이) 제어
- **게임 (기타 모드)**: 곡 차트를 따라 낙하하는 노트, 타이밍과 코드 정확도 채점(Perfect / Good / Miss), 점수와 콤보 표시
- **게임 (신스 모드)**: 흘러오는 음 레인에 오른손 높이를 맞추고 핀치로 노트 길이만큼 유지, 유지 비율로 채점
- 기타·신스·게임 탭을 여러 개 열어도 마지막으로 보고 있는 탭만 소리를 내고 카메라 연주를 받습니다

---

## 4. 이벤트 프로토콜 (초안)

```jsonc
// 연주 이벤트
{ "type": "strum", "ts": 1730000000.123, "chord": "Am",
  "direction": "down", "velocity": 0.82 }

// 코드 변경 (chord가 null이면 뮤트)
{ "type": "chord", "ts": 1730000000.050, "chord": "Am", "fingers": 3 }

// 텔레메트리 (주기 전송)
{ "type": "telemetry", "ts": 1730000000.000,
  "fps": 24.3, "infer_ms": 31.2, "e2e_ms": 68.0, "gpu_temp": 52.5 }
```

---

## 5. 기술 스택 (후보)

| 영역 | 기술 |
|---|---|
| 하드웨어 | NVIDIA Jetson Nano, CSI 또는 USB 카메라 |
| 추론 | TensorRT, 손 포즈 모델 (후보: trt_pose_hand, MediaPipe Hands 등, **미정**) |
| 엣지 서버 | Python, OpenCV / GStreamer, FastAPI, Uvicorn, WebSocket |
| 웹 | HTML/CSS/JS (프레임워크 **미정**), Web Audio API 또는 Tone.js, Canvas |

---

## 6. 디렉터리 구조 (제안)

```
air-guitar/
├── edge/                 # Jetson에서 실행
│   ├── capture/          # 카메라 입력
│   ├── inference/        # 손 포즈 모델, TensorRT 엔진
│   ├── gesture/          # 코드 인식, 스트로크 판정
│   ├── server/           # FastAPI, WebSocket
│   └── config/
├── web/                  # 웹 클라이언트
│   ├── studio/
│   ├── arcade/
│   └── audio/
├── models/               # 모델 가중치, 엔진 파일 (git 제외)
├── docs/                 # 설계 문서, 실험 기록
└── README.md
```

---

## 7. 개발 로드맵

- [x] **M1. 환경 구축**: JetPack 설치, 카메라 입력 확인, 개발 환경 정리 → [docs/setup-jetson.md](docs/setup-jetson.md)
- [x] **M2. 손 인식**: MediaPipe Hands 선정, FPS 측정 → [docs/m2-hand-tracking.md](docs/m2-hand-tracking.md)
- [ ] **M3. 연주 판정**: 왼손 손가락 개수 코드, 오른손 스트로크 판정 (튜닝 중) → [docs/m3-gesture.md](docs/m3-gesture.md)
- [x] **M4. 통신**: FastAPI WebSocket 서버, 웹 모니터와 기타 소리 → [docs/m4-server.md](docs/m4-server.md)
- [ ] **M5. 스튜디오 모드**: 음색, 이펙터, 코드 배정과 판정 설정 실시간 조절 (구현, 청취 확인 중) → [docs/m5-studio.md](docs/m5-studio.md)
- [ ] **M6. 아케이드 모드**: 노트 차트, 채점, 지연 보정 (구현, 플레이 확인 중) → [docs/m6-arcade.md](docs/m6-arcade.md)
- [ ] **M7. 최적화와 평가**: 평가 도구(`tools/eval_session.py`) 완성, 연주 상태 측정 완료 / 대기 상태 측정·최종 보고서 남음
- [ ] **M8. 에어 신스**: 오른손 높이 = 음, 핀치 = 소리, 왼손 = 밝기·코드, 프리셋 4종 (구현, 실제 손 연주 확인 중) → [docs/m8-synth.md](docs/m8-synth.md)

### 다음에 할 일 (2026-10-27 기준)
- [ ] 대기 상태 성능 측정 (2분, 카메라 앞에 손 없이): `python3 tools/eval_session.py --name idle --seconds 120 --stream`
- [ ] 아케이드 난이도 완화 옵션 결정: 연습 모드(노트가 맞는 코드까지 대기) / 판정 범위 넓히기 / 속도 0.75×·0.5×
- [ ] 피크 쥐기 모드(실험) 개선 여부 결정 — 현재 다운-다운은 "다운만" 모드 권장
- [ ] 판정 파라미터를 설정 파일(`edge/config`)로 분리
- [ ] git 저장소 만들기 (PC에 git 설치 필요)

---

## 8. 리스크와 확인 사항

- **Jetson Nano 소프트웨어 버전**: Jetson Nano는 JetPack 4.x(Ubuntu 18.04, 기본 Python 3.6)까지만 지원합니다. 최신 FastAPI와 일부 라이브러리는 Python 3.8 이상을 요구하므로 버전 호환성을 먼저 확인해야 합니다.
- **손 포즈 모델 성능**: Nano의 연산 자원에서 두 손 동시 추적과 실시간성을 함께 확보할 수 있는지 검증이 필요합니다.
- **종단 간 지연**: 음악 연주는 지연에 민감하므로 측정 기준과 목표치를 초기에 정해야 합니다.

---

## 9. 실행 방법

- Jetson 환경 구축과 카메라 테스트: [docs/setup-jetson.md](docs/setup-jetson.md)
- 서버 실행 (Jetson, 데스크톱 로그인 상태):
  ```bash
  cd ~/air-guitar && bash tools/run_server.sh
  ```
  브라우저에서 `http://<jetson-ip>:8000` (기타), `/synth` (신스), `/arcade` (게임: 기타·신스 모드) 접속 → "소리 켜고 시작"
- 판정만 로컬 창으로 확인: `python3 tools/gesture_demo.py`
- 단위 테스트: `python3 -m unittest discover tests`, `node --test tests/js/judge.test.js tests/js/synth.test.js tests/js/synth-game.test.js`
