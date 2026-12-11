"""판정 상태 오버레이: 손 뼈대, 가상 현, 손 역할, 코드, 손가락 상태, 마지막 스트로크, FPS.

tools/gesture_demo.py(로컬 창)와 edge/server(웹 MJPEG 스트림)가 함께 쓴다.
"""
import cv2

from edge.gesture.features import palm_center, thumb_spread, thumb_threshold

FINGER_NAMES = ("T", "I", "M", "R", "P")
FLASH_SEC = 0.15


def draw_overlay(frame, engine, tracker, hands, last_strum, fps, now):
    """last_strum: (발생 시각, strum 이벤트) 또는 None."""
    h, w = frame.shape[:2]
    tracker.draw(frame, hands)

    # 가상 현: 스트로크 직후 노란색으로 굵게
    line_y = int(engine.strummer.line_y * h)
    flash = last_strum is not None and now - last_strum[0] < FLASH_SEC
    cv2.line(frame, (w // 2, line_y), (w, line_y),
             (0, 255, 255) if flash else (255, 255, 255), 6 if flash else 2)
    cv2.line(frame, (w // 2, 0), (w // 2, h), (90, 90, 90), 1)

    # 손 역할 표시 (스트로크 손은 판정 기준점 위치에)
    for hand, name, color, point_fn in (
            (engine.fret_hand, "FRET", (255, 120, 0), palm_center),
            (engine.strum_hand, "STRUM", (0, 200, 255), engine.strum_point_fn)):
        if hand is not None:
            cx, cy = point_fn(hand.landmarks)
            px, py = int(cx * w), int(cy * h)
            if name == "STRUM" and engine.strum_mode == "pick":
                # 피크 모드: 쥐면 꽉 찬 노란 점 + PICK, 펴면 빈 회색 원 + OPEN
                if engine.picking:
                    cv2.circle(frame, (px, py), 12, (0, 230, 255), -1)
                else:
                    cv2.circle(frame, (px, py), 12, (160, 160, 160), 2)
                name = "PICK" if engine.picking else "OPEN"
                color = (0, 230, 255) if engine.picking else (160, 160, 160)
            else:
                cv2.circle(frame, (px, py), 10, color, -1)
            cv2.putText(frame, name, (px - 30, py - 18), cv2.FONT_HERSHEY_SIMPLEX, 0.7, color, 2)
            if name in ("PICK", "OPEN") and engine.strum_extended is not None:
                # 검지~새끼 중 펴진 개수: 1 이하 = 쥠, 3 이상 = 놓음
                cv2.putText(frame, "fingers {}".format(engine.strum_extended), (px - 30, py + 32),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)

    # 현재 코드와 손가락 상태
    chord = engine.chord or "MUTE"
    cv2.putText(frame, chord, (20, 70), cv2.FONT_HERSHEY_SIMPLEX, 2.2, (0, 0, 0), 8)
    cv2.putText(frame, chord, (20, 70), cv2.FONT_HERSHEY_SIMPLEX, 2.2, (255, 255, 255), 3)
    if engine.finger_states is not None:
        for i, (name, up) in enumerate(zip(FINGER_NAMES, engine.finger_states)):
            x = 30 + i * 28
            cv2.circle(frame, (x, 100), 10, (0, 220, 0) if up else (80, 80, 80), -1)
            cv2.putText(frame, name, (x - 6, 125), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
        # 엄지 판정값 / 적용 중인 기준값 — 튜닝용
        spread = thumb_spread(engine.fret_hand.landmarks, engine.aspect)
        threshold = thumb_threshold(engine.finger_states[1:])
        cv2.putText(frame, "thumb {:.2f} / {:.2f}".format(spread, threshold), (20, 150),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 2)

    # 마지막 스트로크
    if last_strum is not None:
        _, ev = last_strum
        cv2.putText(frame, "{} {:.2f}".format(ev["direction"].upper(), ev["velocity"]),
                    (w - 200, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 255, 255), 2)
    cv2.putText(frame, "{:.1f} FPS  v={:+.1f}".format(fps, engine.strummer.speed),
                (20, h - 15), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 0), 2)
