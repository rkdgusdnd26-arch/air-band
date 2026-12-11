"""Jetson 개발 환경 점검: L4T/JetPack, CUDA, TensorRT, OpenCV(GStreamer), 카메라 장치, 서버 패키지.

실행: python3 tools/check_env.py
"""
import glob
import importlib
import os
import platform
import subprocess
import sys

results = []


def report(status, name, detail=""):
    results.append(status)
    print("[{:<4}] {:<22} {}".format(status, name, detail))


def read_file(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except (IOError, OSError):
        return None


def check_system():
    report("INFO", "Python", sys.version.split()[0])
    report("INFO", "Platform", "{} {}".format(platform.system(), platform.machine()))

    l4t = read_file("/etc/nv_tegra_release")
    if l4t:
        report("OK", "L4T", l4t.splitlines()[0])
    else:
        report("WARN", "L4T", "/etc/nv_tegra_release 없음 (Jetson이 아닌 환경)")

    model = read_file("/proc/device-tree/model")
    if model:
        report("INFO", "Board", model.strip("\x00"))


def check_cuda():
    nvcc = "/usr/local/cuda/bin/nvcc"
    if os.path.exists(nvcc):
        out = subprocess.check_output([nvcc, "--version"]).decode()
        report("OK", "CUDA", out.strip().splitlines()[-1])
    else:
        report("FAIL", "CUDA", "nvcc 없음 (/usr/local/cuda/bin 확인, PATH 설정 필요)")


def check_module(name, label=None, attr="__version__", required=True):
    label = label or name
    try:
        mod = importlib.import_module(name)
        report("OK", label, getattr(mod, attr, "?"))
        return mod
    except ImportError as e:
        report("FAIL" if required else "WARN", label, "import 실패: {}".format(e))
        return None


def check_opencv():
    cv2 = check_module("cv2", "OpenCV")
    if cv2 is None:
        return
    info = cv2.getBuildInformation()
    for line in info.splitlines():
        line = line.strip()
        if line.startswith("GStreamer:"):
            ok = "YES" in line
            report("OK" if ok else "FAIL", "OpenCV GStreamer", line.split(":", 1)[1].strip())
        elif line.startswith("NVIDIA CUDA:"):
            report("INFO", "OpenCV CUDA", line.split(":", 1)[1].strip())


def check_cameras():
    devs = sorted(glob.glob("/dev/video*"))
    if devs:
        report("OK", "Camera devices", ", ".join(devs))
    else:
        report("WARN", "Camera devices", "/dev/video* 없음 (카메라 연결 확인)")


def main():
    print("=== Air Band 환경 점검 ===")
    check_system()
    check_cuda()
    check_module("tensorrt", "TensorRT")
    check_module("numpy", "NumPy")
    check_opencv()
    check_cameras()
    check_module("fastapi", "FastAPI", required=False)
    check_module("uvicorn", "Uvicorn", required=False)
    check_module("websockets", "websockets", required=False)

    fails = results.count("FAIL")
    warns = results.count("WARN")
    print("=== FAIL {} / WARN {} ===".format(fails, warns))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
