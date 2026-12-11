"""MediaPipe Hands 래퍼: 손 키포인트 21개 + 실제 왼손/오른손 구분 + 추론 시간 측정.

Jetson Nano(MediaPipe 0.8.5-cuda102, Python 3.6) 기준.
"""
import os

# Jetson용 MediaPipe 빌드는 protobuf C++ 구현과 충돌한다. mediapipe import 전에 설정해야 한다.
os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")
# GPU 빌드는 X 디스플레이를 통해 EGL 컨텍스트를 만든다. SSH 실행 시 데스크톱 세션(:0)을 사용
# (데스크톱에 로그인되어 있어야 함). 없으면 "eglChooseConfig() returned no matching EGL configuration".
os.environ.setdefault("DISPLAY", ":0")

import time  # noqa: E402

import cv2  # noqa: E402
import mediapipe as mp  # noqa: E402

_mp_hands = mp.solutions.hands
_mp_draw = mp.solutions.drawing_utils


class Hand(object):
    """한 손의 추적 결과. landmarks는 [(x, y, z), ...] 21개, x/y는 0~1 정규화 좌표."""

    __slots__ = ("label", "score", "landmarks")

    def __init__(self, label, score, landmarks):
        self.label = label  # "Left" 또는 "Right" (사용자 기준 실제 손)
        self.score = score
        self.landmarks = landmarks

    def __repr__(self):
        return "Hand({}, {:.2f})".format(self.label, self.score)


class HandTracker(object):
    """프레임을 받아 Hand 리스트를 반환한다.

    mirror=True이면 입력을 좌우 반전(거울 모드)한 뒤 처리한다. MediaPipe의 handedness는
    거울 영상을 가정하므로, 이렇게 해야 label이 사용자의 실제 왼손/오른손과 일치하고
    화면도 거울처럼 보여 연주하기 자연스럽다. 반환 좌표는 반전된 프레임 기준이다.
    """

    def __init__(self, max_num_hands=2, min_detection_confidence=0.7,
                 min_tracking_confidence=0.5, mirror=True):
        self.mirror = mirror
        self.last_infer_ms = 0.0
        self._hands = _mp_hands.Hands(
            static_image_mode=False,
            max_num_hands=max_num_hands,
            min_detection_confidence=min_detection_confidence,
            min_tracking_confidence=min_tracking_confidence,
        )
        self._raw = None

    def process(self, frame_bgr):
        """frame_bgr를 처리한다. mirror=True면 frame_bgr를 제자리에서 반전한다."""
        if self.mirror:
            cv2.flip(frame_bgr, 1, dst=frame_bgr)
        rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)

        t0 = time.perf_counter()
        results = self._hands.process(rgb)
        self.last_infer_ms = (time.perf_counter() - t0) * 1000.0
        self._raw = results

        hands = []
        if results.multi_hand_landmarks:
            for lms, handed in zip(results.multi_hand_landmarks, results.multi_handedness):
                cls = handed.classification[0]
                hands.append(Hand(
                    cls.label, cls.score,
                    [(p.x, p.y, p.z) for p in lms.landmark],
                ))
        return hands

    def draw(self, frame_bgr, hands):
        """마지막 process() 결과의 뼈대와 좌우 라벨을 frame_bgr에 그린다."""
        if self._raw is None or not self._raw.multi_hand_landmarks:
            return
        h, w = frame_bgr.shape[:2]
        for lms, hand in zip(self._raw.multi_hand_landmarks, hands):
            _mp_draw.draw_landmarks(frame_bgr, lms, _mp_hands.HAND_CONNECTIONS)
            x, y = hand.landmarks[0][0] * w, hand.landmarks[0][1] * h
            cv2.putText(frame_bgr, "{} {:.2f}".format(hand.label, hand.score),
                        (int(x) - 40, int(y) + 30), cv2.FONT_HERSHEY_SIMPLEX,
                        0.7, (255, 200, 0), 2)

    def close(self):
        self._hands.close()
