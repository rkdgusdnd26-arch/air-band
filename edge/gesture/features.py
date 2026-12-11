"""손 랜드마크에서 연주 판정용 특징을 계산한다.

순수 Python (numpy/mediapipe 의존 없음). 좌표는 MediaPipe 정규화 좌표(0~1)이며,
x와 y의 스케일이 다르므로 거리 계산 시 x에 화면 비율(aspect = width / height)을 곱한다.
"""
import math

WRIST = 0
THUMB_TIP = 4
INDEX_TIP = 8
MIDDLE_MCP = 9
# (pip, tip): 검지, 중지, 약지, 새끼
FINGERS = ((6, 8), (10, 12), (14, 16), (18, 20))
PALM = (0, 5, 9, 13, 17)

# 펴짐 판정 비율: 끝마디가 중간마디보다 이 비율 이상 손목에서 멀면 편 것으로 본다
FINGER_RATIO = 1.1
# 엄지: 끝이 손바닥 중심에서 (손바닥 크기 x 기준값) 이상 떨어지면 편 것으로 본다.
# 2차 실연주 trace(2026-10-27) 분포:
#   다른 손가락이 펴져 있을 때  접음 0.2~0.45 / 폄 0.8~1.2  → 기준 0.6
#   주먹(다른 손가락 모두 접음)  엄지를 감싸 쥠 0.4~0.9 / 엄지 척 1.2~1.5 → 기준 1.0
# 주먹에서는 엄지가 손가락 위를 감싸 손바닥 중심에서 멀어지므로 기준을 따로 둔다.
# (처음 쓴 "새끼 MCP 기준 IP/끝 거리 비율"은 엄지를 옆으로 벌렸을 때 차이가 작아 오판했다.)
THUMB_SPREAD = 0.6
THUMB_SPREAD_FIST = 1.0

DEFAULT_ASPECT = 640.0 / 480.0


def dist(a, b, aspect=DEFAULT_ASPECT):
    return math.hypot((a[0] - b[0]) * aspect, a[1] - b[1])


def palm_center(lms):
    """손바닥 중심 (x, y). 손가락 끝보다 떨림이 적어 스트로크 추적에 쓴다."""
    xs = [lms[i][0] for i in PALM]
    ys = [lms[i][1] for i in PALM]
    return sum(xs) / len(xs), sum(ys) / len(ys)


def pick_point(lms):
    """엄지 끝과 검지 끝의 중간 (x, y) — 피크를 쥐는 위치.

    스트로크는 손목 회전으로 손끝이 크게 움직이므로 손바닥 중심보다 이동 폭이 크다.
    """
    (tx, ty), (ix, iy) = lms[THUMB_TIP][:2], lms[INDEX_TIP][:2]
    return (tx + ix) / 2.0, (ty + iy) / 2.0


def palm_size(lms, aspect=DEFAULT_ASPECT):
    """손목 ~ 중지 MCP 거리. 카메라와의 거리에 무관한 정규화 기준."""
    return dist(lms[WRIST], lms[MIDDLE_MCP], aspect)


def thumb_spread(lms, aspect=DEFAULT_ASPECT):
    """엄지 끝 ~ 손바닥 중심 거리 / 손바닥 크기."""
    size = palm_size(lms, aspect)
    if size <= 0:
        return 0.0
    return dist(lms[THUMB_TIP], palm_center(lms), aspect) / size


def extended_fingers(lms, aspect=DEFAULT_ASPECT):
    """[엄지, 검지, 중지, 약지, 새끼] 펴짐 여부.

    y좌표 비교(끝이 마디보다 위인지)는 손이 기울면 틀리므로, 손목 기준 거리 비율을 쓴다.
    """
    wrist = lms[WRIST]
    others = [dist(lms[tip], wrist, aspect) > dist(lms[pip], wrist, aspect) * FINGER_RATIO
              for pip, tip in FINGERS]
    return [thumb_spread(lms, aspect) > thumb_threshold(others)] + others


def thumb_threshold(other_states):
    """검지~새끼 펴짐 상태에 따른 엄지 판정 기준값."""
    return THUMB_SPREAD if any(other_states) else THUMB_SPREAD_FIST


# 피크 쥐기 판정: 검지~새끼 중 펴진 손가락 수. 피크를 쥐려면 검지를 구부려야 하고 보통 나머지도 말린다.
# 1개 이하 = 쥠, 3개 이상 = 놓음, 2개는 직전 상태 유지(경계에서 깜빡임 방지).
# (처음 쓴 엄지-검지 거리 pick_grip_ratio는 편 손에서도 엄지가 검지 옆에 붙어 2D로는 가깝게 보여
#  쥔 손 중앙값 0.16 / 편 손 0.53이지만 겹침이 커서 어떤 기준값도 오판 20% 이상이었다 — 2026-10-27 trace)
PICK_MAX_EXTENDED = 1
OPEN_MIN_EXTENDED = 3


def pick_grip_ratio(lms, aspect=DEFAULT_ASPECT):
    """엄지 끝 ~ 검지(PIP, DIP, 끝) 중 가장 가까운 점 거리 / 손바닥 크기. 판정에는 쓰지 않고 오버레이·기록용."""
    size = palm_size(lms, aspect)
    if size <= 0:
        return float("inf")
    return min(dist(lms[THUMB_TIP], lms[i], aspect) for i in (6, 7, 8)) / size


def pinch_ratio(lms, aspect=DEFAULT_ASPECT):
    """엄지 끝 ~ 검지 끝 거리 / 손바닥 크기. 작을수록 집은 상태 (대략 0.25 미만)."""
    size = palm_size(lms, aspect)
    if size <= 0:
        return float("inf")
    return dist(lms[THUMB_TIP], lms[INDEX_TIP], aspect) / size


PINCH_MAX = 9.99  # JSON은 inf를 표현할 수 없어 이 값으로 자른다


def hand_position(lms, aspect=DEFAULT_ASPECT):
    """신스 모드용 연속 제어 값: 손바닥 중심 (x, y), 핀치 비율, 펼친 손가락 수.

    음 높이처럼 떨리면 안 되는 값에 쓰므로 손끝보다 안정적인 손바닥 중심을 쓴다.
    """
    x, y = palm_center(lms)
    return {
        "x": round(x, 4), "y": round(y, 4),
        "pinch": round(min(pinch_ratio(lms, aspect), PINCH_MAX), 3),
        "open": sum(extended_fingers(lms, aspect)),
    }
