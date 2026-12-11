"""카메라 입력: CSI(nvarguscamerasrc) 또는 USB(V4L2) 카메라를 OpenCV VideoCapture로 연다.

Jetson Nano 기본 Python(3.6)에서 동작하도록 3.6 문법만 사용한다.
"""
import glob
import sys

import cv2


def csi_pipeline(sensor_id=0, width=1280, height=720, fps=30, flip=0):
    """Jetson CSI 카메라용 GStreamer 파이프라인 문자열."""
    return (
        "nvarguscamerasrc sensor-id={sid} ! "
        "video/x-raw(memory:NVMM), width={w}, height={h}, framerate={fps}/1 ! "
        "nvvidconv flip-method={flip} ! "
        "video/x-raw, format=BGRx ! videoconvert ! "
        "video/x-raw, format=BGR ! appsink drop=true max-buffers=1"
    ).format(sid=sensor_id, w=width, h=height, fps=fps, flip=flip)


def open_camera(source="usb", device=0, width=1280, height=720, fps=30, flip=0):
    """카메라를 열어 VideoCapture를 반환한다. 실패하면 RuntimeError."""
    if source == "csi":
        cap = cv2.VideoCapture(
            csi_pipeline(device, width, height, fps, flip), cv2.CAP_GSTREAMER
        )
    elif source == "usb":
        # Linux에서는 V4L2를 명시하고, 그 외(개발 PC)에서는 기본 백엔드 사용
        backend = cv2.CAP_V4L2 if sys.platform.startswith("linux") else cv2.CAP_ANY
        cap = cv2.VideoCapture(device, backend)
        # 대부분의 USB 웹캠은 MJPG일 때 높은 해상도에서 FPS가 잘 나온다
        cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, width)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, height)
        cap.set(cv2.CAP_PROP_FPS, fps)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
    else:
        raise ValueError("source는 'csi' 또는 'usb' 여야 합니다: {}".format(source))

    if not cap.isOpened():
        raise RuntimeError(
            "카메라를 열 수 없습니다 (source={}, device={})".format(source, device)
        )
    return cap


def open_camera_any(source="usb", device=0, width=1280, height=720, fps=30, flip=0):
    """지정한 장치를 먼저 시도하고, USB 카메라면 다른 /dev/videoN도 찾아본다.

    USB 카메라는 끊겼다 다시 연결되면 번호가 바뀐다 (예: video0 → video1).
    반환: (cap, 실제 장치 번호)
    """
    candidates = [device]
    if source == "usb" and sys.platform.startswith("linux"):
        for path in sorted(glob.glob("/dev/video*")):
            idx = int(path[len("/dev/video"):])
            if idx not in candidates:
                candidates.append(idx)
    for idx in candidates:
        try:
            cap = open_camera(source, idx, width, height, fps, flip)
        except RuntimeError:
            continue
        ok, _ = cap.read()
        if ok:
            return cap, idx
        cap.release()
    raise RuntimeError("사용 가능한 카메라가 없습니다 (시도: {})".format(candidates))
