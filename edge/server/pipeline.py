"""비전 파이프라인: 캡처 스레드 + 추론/판정 스레드.

캡처와 추론을 분리해 카메라 읽기(8~12 ms)가 추론 루프를 막지 않게 하고, 추론은 항상 가장 최근
프레임만 처리한다(밀린 프레임은 버림 → 지연 누적 없음).
이벤트와 텔레메트리는 emit(dict) 콜백으로 내보낸다 (스레드에서 호출됨).
"""
import glob
import threading
import time
import traceback

from edge.inference.hand_tracker import HandTracker  # mediapipe 환경 변수 때문에 cv2보다 먼저 import

import cv2  # noqa: E402

from edge.capture import open_camera_any  # noqa: E402
from edge.gesture import GestureEngine  # noqa: E402
from edge.overlay import draw_overlay  # noqa: E402

TELEMETRY_SEC = 1.0
HANDS_STABLE_SEC = 0.3  # 손 검출 상태가 이만큼 유지돼야 hands 이벤트를 보낸다 (한두 프레임 놓침은 무시)
STREAM_IDLE_SEC = 1.0  # 이 시간 동안 영상 요청이 없으면 오버레이 그리기를 멈춘다
STREAM_MAX_FPS = 15
JPEG_QUALITY = 70


def read_gpu_temp():
    for zone in glob.glob("/sys/class/thermal/thermal_zone*"):
        try:
            with open(zone + "/type") as f:
                if f.read().strip() != "GPU-therm":
                    continue
            with open(zone + "/temp") as f:
                return int(f.read().strip()) / 1000.0
        except (IOError, OSError, ValueError):
            pass
    return None


class CaptureThread(threading.Thread):
    """카메라를 계속 읽어 최신 프레임 하나만 보관한다.

    시작할 때 카메라를 못 열거나(다른 프로세스 점유 등) 읽기가 RECONNECT_SEC 넘게 실패하면
    (USB 끊김 등) 1초마다 카메라를 다시 찾아 연다. on_status(state, detail)로 "lost" / "ok"를 알린다.
    """

    RECONNECT_SEC = 1.0

    def __init__(self, cam_args, on_status):
        super(CaptureThread, self).__init__(name="capture", daemon=True)
        self.cam_args = cam_args
        self.on_status = on_status
        self.cap, self.device = None, cam_args[1]
        self.running = True
        self.cond = threading.Condition()
        self.frame = None
        self.ts = 0.0
        self.seq = 0

    def _connect(self, first=False):
        if not first:
            self.on_status("lost", "device {}".format(self.device))
        while self.running:
            if self.cap is not None:
                self.cap.release()
                self.cap = None
            try:
                self.cap, self.device = open_camera_any(*self.cam_args)
            except RuntimeError as e:
                if first:
                    self.on_status("lost", str(e))
                    first = False
                print("[capture] open failed: {}".format(e), flush=True)
                time.sleep(1.0)
                continue
            self.on_status("ok", "device {}".format(self.device))
            return

    def run(self):
        self._connect(first=True)
        last_ok = time.time()
        while self.running:
            ok, frame = self.cap.read()
            if not ok:
                if time.time() - last_ok > self.RECONNECT_SEC:
                    self._connect()
                    last_ok = time.time()
                else:
                    time.sleep(0.01)
                continue
            last_ok = time.time()
            with self.cond:
                self.frame, self.ts = frame, last_ok
                self.seq += 1
                self.cond.notify_all()
        if self.cap is not None:
            self.cap.release()

    def latest(self, last_seq, timeout=1.0):
        """last_seq 이후의 새 프레임 (seq, frame, ts). 시간 안에 없으면 같은 seq를 돌려준다."""
        with self.cond:
            if self.seq == last_seq:
                self.cond.wait(timeout)
            return self.seq, self.frame, self.ts


class VisionPipeline(object):
    def __init__(self, emit, source="usb", device=0, width=640, height=480,
                 line_y=0.55, min_speed=0.5, strum_point="pick", strum_mode="both"):
        self.emit = emit
        self.cam_args = (source, device, width, height)
        self.engine_args = dict(line_y=line_y, min_speed=min_speed, strum_point=strum_point,
                                strum_mode=strum_mode)
        self.engine = None
        self.running = False
        self._thread = None
        self.hands_state = {"fret": False, "strum": False}  # 마지막으로 알린 손 검출 상태
        self._pending_config = None  # 웹에서 온 설정 변경, 추론 스레드가 다음 프레임 전에 적용
        self._config_lock = threading.Lock()
        # MJPEG 스트림용: 판정 오버레이를 그린 영상(스튜디오)과 그리지 않은 영상(아케이드·신스 배경)
        self._out_cond = threading.Condition()
        self._out_frame = None
        self._out_raw = None
        self._out_seq = 0
        self._stream_requested = 0.0
        self._raw_requested = 0.0
        # 손 위치(pos)를 구독한 클라이언트 수 (신스 페이지). 0이면 pos 메시지를 만들지 않는다.
        self.pos_subscribers = 0

    @property
    def chord(self):
        return self.engine.chord if self.engine else None

    def config(self):
        return self.engine.config() if self.engine else None

    def request_config(self, cfg):
        """설정 변경 요청 (asyncio 스레드에서 호출). 연속 요청은 키별로 합쳐 마지막 값만 적용한다."""
        keys = ("chords", "line_y", "min_speed", "strum_mode")
        with self._config_lock:
            merged = dict(self._pending_config or {})
            merged.update({k: cfg[k] for k in keys if cfg.get(k) is not None})
            self._pending_config = merged

    def _apply_pending_config(self, engine):
        with self._config_lock:
            cfg, self._pending_config = self._pending_config, None
        if not cfg:
            return
        try:
            for ev in engine.configure(time.time(), **cfg):
                self.emit(ev)
        except ValueError as e:
            self.emit({"type": "error", "ts": time.time(), "message": "설정 오류: {}".format(e)})
        conf = engine.config()
        conf.update({"type": "config", "ts": time.time()})
        self.emit(conf)
        print("[pipeline] config {}".format(engine.config()), flush=True)

    def start(self):
        self.running = True
        self._thread = threading.Thread(target=self._run_safe, name="vision", daemon=True)
        self._thread.start()

    def stop(self):
        self.running = False

    def _run_safe(self):
        try:
            self._run()
        except Exception as e:  # 스레드 예외는 조용히 사라지므로 클라이언트에 알린다
            traceback.print_exc()
            self.emit({"type": "error", "ts": time.time(), "message": repr(e)})

    def _camera_status(self, state, detail):
        print("[capture] camera {} ({})".format(state, detail), flush=True)
        self.emit({"type": "status", "ts": time.time(), "camera": state, "detail": detail})

    def _run(self):
        capture = CaptureThread(self.cam_args, self._camera_status)
        capture.start()
        w, h = self.cam_args[2], self.cam_args[3]  # 요청 해상도 (카메라를 늦게 열어도 판정 엔진은 바로 준비)
        # MediaPipe(EGL 컨텍스트)는 실제로 추론하는 이 스레드에서 만든다
        tracker = HandTracker(max_num_hands=2)
        self.engine = engine = GestureEngine(aspect=float(w) / h, **self.engine_args)
        print("[pipeline] started {}x{}".format(w, h), flush=True)

        seq = 0
        last_strum = None
        hands_candidate, hands_since = dict(self.hands_state), time.time()
        n, infer_sum, e2e_sum, hands_sum = 0, 0.0, 0.0, 0
        window_start = time.time()
        fps = 0.0
        try:
            while self.running:
                if self._pending_config:
                    self._apply_pending_config(engine)
                new_seq, frame, cap_ts = capture.latest(seq)
                if frame is None or new_seq == seq:
                    continue
                seq = new_seq

                hands = tracker.process(frame)
                events = engine.update(hands, cap_ts)
                done = time.time()
                for ev in events:
                    ev["latency_ms"] = round((done - cap_ts) * 1000.0, 1)
                    self.emit(ev)
                    if ev["type"] == "strum":
                        last_strum = (done, ev)
                if self.pos_subscribers > 0:  # 신스 모드: 매 프레임 손 위치
                    pos = engine.positions(done)
                    pos["latency_ms"] = round((done - cap_ts) * 1000.0, 1)
                    self.emit(pos)

                # 운지 손/스트로크 손이 화면에 보이는지: 바뀐 상태가 잠시 유지되면 알린다
                now_state = {"fret": engine.fret_hand is not None, "strum": engine.strum_hand is not None}
                if now_state != hands_candidate:
                    hands_candidate, hands_since = now_state, done
                elif now_state != self.hands_state and done - hands_since >= HANDS_STABLE_SEC:
                    self.hands_state = now_state
                    self.emit(dict(now_state, type="hands", ts=done))

                n += 1
                infer_sum += tracker.last_infer_ms
                e2e_sum += (done - cap_ts) * 1000.0
                hands_sum += len(hands)
                if done - window_start >= TELEMETRY_SEC:
                    fps = n / (done - window_start)
                    self.emit({
                        "type": "telemetry", "ts": done, "fps": round(fps, 1),
                        "infer_ms": round(infer_sum / n, 1), "e2e_ms": round(e2e_sum / n, 1),
                        "hands": round(hands_sum / float(n), 2), "chord": engine.chord,
                        "gpu_temp": read_gpu_temp(),
                    })
                    n, infer_sum, e2e_sum, hands_sum = 0, 0.0, 0.0, 0
                    window_start = done

                want_overlay = done - self._stream_requested < STREAM_IDLE_SEC
                want_raw = done - self._raw_requested < STREAM_IDLE_SEC
                if want_overlay or want_raw:
                    # 둘 다 보는 접속자가 있을 때만 복사한다 (frame은 이미 거울 반전된 상태)
                    raw = frame.copy() if want_overlay and want_raw else frame
                    if want_overlay:
                        draw_overlay(frame, engine, tracker, hands, last_strum, fps, done)
                    with self._out_cond:
                        self._out_frame = frame if want_overlay else None
                        self._out_raw = raw if want_raw else None
                        self._out_seq += 1
                        self._out_cond.notify_all()
        finally:
            capture.running = False
            tracker.close()

    def mjpeg_frames(self, overlay=True):
        """multipart/x-mixed-replace용 JPEG 프레임 제너레이터 (스레드풀에서 순회됨).

        overlay=False면 판정 표시(코드, 현, FPS 등)를 그리지 않은 거울 영상을 보낸다.
        """
        seq = 0
        min_interval = 1.0 / STREAM_MAX_FPS
        last_sent = 0.0
        while self.running:
            if overlay:
                self._stream_requested = time.time()
            else:
                self._raw_requested = time.time()
            with self._out_cond:
                if self._out_seq == seq:
                    self._out_cond.wait(0.5)
                if self._out_seq == seq:
                    continue
                # 번호를 먼저 갱신: 원하는 쪽 프레임이 비어 있어도 다음 프레임까지 기다리게 (안 그러면 쉬지 않고 돈다)
                seq = self._out_seq
                frame = self._out_frame if overlay else self._out_raw
                if frame is None:
                    continue
            wait = min_interval - (time.time() - last_sent)
            if wait > 0:
                time.sleep(wait)
            ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
            if not ok:
                continue
            last_sent = time.time()
            yield (b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + buf.tobytes() + b"\r\n")
