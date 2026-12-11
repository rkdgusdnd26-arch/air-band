# M1. Jetson Nano 환경 구축 가이드

목표: Jetson Nano에서 카메라 영상을 받아 FPS를 측정하고, 이후 단계(TensorRT 추론, FastAPI 서버)에 필요한 환경을 갖춘다.

## 체크리스트

- [ ] 1. JetPack 설치 (SD 카드 이미지)
- [ ] 2. 첫 부팅 및 기본 설정
- [ ] 3. 성능 모드와 스왑 설정
- [ ] 4. 개발 PC에서 원격 접속 (SSH, VS Code)
- [ ] 5. 프로젝트 코드 전송과 의존성 설치
- [ ] 6. 환경 점검 스크립트 통과 (`tools/check_env.py`)
- [ ] 7. 카메라 테스트와 FPS 기록 (`tools/camera_test.py`)

---

## 1. JetPack 설치

Jetson Nano가 지원하는 마지막 버전은 **JetPack 4.6.x** (L4T R32.7.x, Ubuntu 18.04)이다.

1. NVIDIA 개발자 사이트에서 *Jetson Nano Developer Kit SD Card Image* (JetPack 4.6.x)를 내려받는다.
2. **balenaEtcher**로 microSD 카드(64GB 이상, UHS-I 권장)에 굽는다.
3. 전원은 **5V 4A 배럴 잭** 사용을 권장한다. 마이크로 USB 전원은 추론 부하에서 전압 부족으로 꺼질 수 있다. 배럴 잭을 쓸 때는 J48 점퍼를 연결해야 한다.

## 2. 첫 부팅

모니터, 키보드, 랜선을 연결하고 부팅해 Ubuntu 초기 설정을 마친다.

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y python3-pip nano htop v4l-utils
```

`~/.bashrc`에 CUDA 경로를 추가한다.

```bash
echo 'export PATH=/usr/local/cuda/bin:$PATH' >> ~/.bashrc
echo 'export LD_LIBRARY_PATH=/usr/local/cuda/lib64:$LD_LIBRARY_PATH' >> ~/.bashrc
source ~/.bashrc
```

## 3. 성능 모드와 스왑

```bash
# 최대 성능 모드(10W) 설정과 클럭 고정
sudo nvpmodel -m 0
sudo jetson_clocks

# 스왑 4GB 추가 (TensorRT 엔진 빌드 시 4GB RAM이 부족할 수 있음)
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# 모니터링 도구 jtop
sudo -H pip3 install -U jetson-stats
sudo reboot
```

재부팅 후 `jtop`을 실행해 GPU 사용률, 온도, 전력을 확인한다. 장시간 추론할 때는 **방열판 팬** 장착을 권장한다.

## 4. 원격 개발 환경 (Windows PC → Jetson)

```bash
# Jetson에서 IP 확인
hostname -I
```

Windows PowerShell에서 접속한다.

```powershell
ssh <user>@<jetson-ip>
```

VS Code의 **Remote - SSH** 확장을 쓰면 Jetson의 파일을 PC에서 바로 편집할 수 있다.

## 5. 코드 전송과 의존성 설치

Windows PC에서 프로젝트 폴더를 복사한다 (git 저장소를 만든 뒤에는 `git clone`으로 대체).

```powershell
scp -r <프로젝트 폴더>\air-guitar <user>@<jetson-ip>:~/
```

Jetson에서 서버 패키지를 설치한다.

```bash
cd ~/air-guitar
pip3 install --user -r edge/requirements.txt
```

> **Python 버전 주의**: JetPack 4.6의 TensorRT와 OpenCV Python 바인딩은 **시스템 Python 3.6** 전용이다.
> 가상환경이나 다른 Python 버전을 쓰면 `import tensorrt`가 실패한다.
> 따라서 서버 패키지도 3.6을 지원하는 버전(`edge/requirements.txt`)으로 고정했다.

## 6. 환경 점검

```bash
python3 tools/check_env.py
```

예상 결과는 다음과 같다.

| 항목 | 기대값 |
|---|---|
| L4T | R32 (release), REVISION: 7.x |
| CUDA | 10.2 |
| TensorRT | 8.2.x |
| OpenCV GStreamer | YES |
| FastAPI / Uvicorn / websockets | 0.83.0 / 0.16.0 / 9.1 |

`FAIL`이 하나라도 있으면 이 문서의 해당 단계를 다시 확인한다.

## 7. 카메라 테스트

```bash
# 장치 확인 (USB 카메라 지원 해상도와 포맷)
v4l2-ctl --list-devices
v4l2-ctl -d /dev/video0 --list-formats-ext

# USB 카메라, 모니터 연결 시
python3 tools/camera_test.py --source usb --device 0

# CSI 카메라 (예: Raspberry Pi Camera v2 / IMX219)
python3 tools/camera_test.py --source csi

# SSH 접속만 했을 때 (화면 없음): 10초 측정 후 스냅샷 저장
python3 tools/camera_test.py --source usb --headless --seconds 10 --snapshot snap.jpg
```

CSI 카메라가 열리지 않으면 `sudo systemctl restart nvargus-daemon`을 실행한 뒤 다시 시도한다.

### 측정 기록

| 카메라 | 해상도 | 설정 FPS | 실측 평균 FPS | 비고 |
|---|---|---|---|---|
| USB "GENERAL WEBCAM" (UVC, /dev/video0) | 1280x720 | 30 | 24.1 (안정 구간 29~30) | 2026-10-27, 8초 측정, 첫 1초 워밍업 포함 |
| USB "GENERAL WEBCAM" (UVC, /dev/video0) | 640x480 | 30 | 24.2 (안정 구간 28) | 2026-10-27, 8초 측정, 첫 1초 워밍업 포함 |

### 점검 결과 (2026-10-27)

L4T R32.7.1 (JetPack 4.6.1), Python 3.6.9, CUDA 10.2, TensorRT 8.2.1.8, OpenCV 4.1.1 (GStreamer YES), NumPy 1.19.4,
FastAPI 0.83.0 / Uvicorn 0.16.0 / websockets 9.1 → **FAIL 0 / WARN 0**. MediaPipe(cp36 aarch64 빌드)도 설치되어 있다.

> 손 포즈 추론 입력은 보통 224~256px 크기이므로 640x480 캡처로도 충분할 가능성이 크다. M2에서 확인한다.

---

## 완료 기준

- `check_env.py`에서 FAIL 0개
- 사용할 카메라로 **640x480 기준 실측 25 FPS 이상** 확보
- 위 측정 기록 표 작성
