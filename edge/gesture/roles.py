"""검출된 손에 연주 역할(운지 / 스트로크)을 배정한다.

MediaPipe handedness 라벨은 두 손이 같은 라벨로 나오거나(약 6%) 손이 3개 반환되는 경우가 있어
신뢰하지 않는다. 기타 자세에서는 두 손이 교차하지 않으므로 화면 위치로 정한다.
거울 화면 기준: 왼쪽 손 = 운지(fret), 오른쪽 손 = 스트로크(strum).
"""
from .features import palm_center

# 손목 사이 거리가 이보다 가까우면 같은 손을 중복 검출한 것으로 본다
DUPLICATE_DIST = 0.05


def _is_duplicate(a, b):
    (ax, ay), (bx, by) = a.landmarks[0][:2], b.landmarks[0][:2]
    return abs(ax - bx) < DUPLICATE_DIST and abs(ay - by) < DUPLICATE_DIST


def assign_roles(hands, split_x=0.5):
    """(fret_hand, strum_hand)를 반환한다. 해당 손이 없으면 None.

    손이 하나만 보이면 화면의 split_x 기준 어느 쪽에 있는지로 역할을 정한다.
    """
    picked = []
    for h in sorted(hands, key=lambda h: h.score, reverse=True):
        if all(not _is_duplicate(h, p) for p in picked):
            picked.append(h)
        if len(picked) == 2:
            break

    if len(picked) == 2:
        left, right = sorted(picked, key=lambda h: palm_center(h.landmarks)[0])
        return left, right
    if len(picked) == 1:
        h = picked[0]
        return (h, None) if palm_center(h.landmarks)[0] < split_x else (None, h)
    return None, None
