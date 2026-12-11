"""손 추적 결과 → 연주 이벤트(chord, strum) 생성."""
from .chord import ChordSelector, parse_chord_map
from .features import (DEFAULT_ASPECT, OPEN_MIN_EXTENDED, PICK_MAX_EXTENDED, extended_fingers,
                       hand_position, palm_center, pick_grip_ratio, pick_point)
from .roles import assign_roles
from .strum import StrumDetector

# 웹에서 실시간으로 바꿀 수 있는 판정 설정의 허용 범위
LINE_Y_RANGE = (0.2, 0.9)
MIN_SPEED_RANGE = (0.2, 2.0)
# both: 현을 지날 때마다 소리 (다운 뒤에는 되돌아오는 업도 울림)
# down: 아래로 지날 때만 소리 → 손 모양과 무관하게 다운-다운 가능, 업 스트로크는 없음
# pick: 피크를 쥔 손(검지~새끼 대부분 구부림)으로 지날 때만 소리 → 펴고 되돌리면 무음 (실험적)
#   2026-10-27 trace: 휘두르는 도중 모션 블러로 편 손이 쥔 손으로 보이는 프레임이 10~30% 있어
#   최근 PICK_VOTE_FRAMES 프레임 다수결로 판정한다 (편 손 오작동 16회 → 4회, 재현 기준).
STRUM_MODES = ("both", "down", "pick")
PICK_VOTE_FRAMES = 5


def _clamp(value, bounds):
    return max(bounds[0], min(bounds[1], float(value)))


class GestureEngine(object):
    """매 프레임 update(hands, ts)를 호출하면 이번 프레임에 발생한 이벤트 리스트를 반환한다.

    hands는 label, score, landmarks 속성을 가진 객체 리스트 (edge.inference.hand_tracker.Hand).
    마지막 프레임의 판정 상태(fret_hand, strum_hand, finger_states 등)는 오버레이 표시용으로 노출한다.
    """

    # strum_point: "pick"(엄지·검지 끝 중간, 기본) 또는 "palm"(손바닥 중심)
    def __init__(self, chords=None, line_y=0.55, aspect=DEFAULT_ASPECT,
                 stable_frames=4, min_speed=0.5, strum_point="pick", strum_mode="both"):
        self.aspect = aspect
        self.strum_point_fn = pick_point if strum_point == "pick" else palm_center
        self.strum_mode = strum_mode
        self.picking = False      # 스트로크 손이 피크를 쥐고 있는지 (최근 프레임 다수결)
        self._pick_raw = False    # 이번 프레임 판정 (손가락 수 히스테리시스 적용)
        self._pick_votes = []
        self.strum_extended = None  # 스트로크 손 검지~새끼 중 펴진 개수, 오버레이·튜닝용
        self.grip_ratio = None      # 엄지-검지 거리 비율, 기록용
        self.chords = ChordSelector(chords, stable_frames)
        self.strummer = StrumDetector(line_y=line_y, min_speed=min_speed)
        self.fret_hand = None
        self.strum_hand = None
        self.finger_states = None

    @property
    def chord(self):
        return self.chords.chord

    def config(self):
        """현재 판정 설정 (JSON으로 보낼 수 있는 형태)."""
        return {
            "chords": {str(k): v for k, v in sorted(self.chords.chords.items())},
            "line_y": round(self.strummer.line_y, 3),
            "min_speed": round(self.strummer.min_speed, 3),
            "strum_mode": self.strum_mode,
        }

    def configure(self, ts, chords=None, line_y=None, min_speed=None, strum_mode=None):
        """실행 중 설정 변경 (값은 허용 범위로 자른다). 현재 코드가 바뀌면 chord 이벤트를 반환한다.

        잘못된 코드 배정은 ValueError.
        """
        events = []
        if line_y is not None:
            self.strummer.line_y = _clamp(line_y, LINE_Y_RANGE)
            self.strummer.reset()  # 기준선이 옮겨져 생긴 가짜 통과를 막는다
        if min_speed is not None:
            self.strummer.min_speed = _clamp(min_speed, MIN_SPEED_RANGE)
        if strum_mode is not None:
            if strum_mode not in STRUM_MODES:
                raise ValueError("스트로크 방식은 {} 중 하나: {}".format(STRUM_MODES, strum_mode))
            self.strum_mode = strum_mode
        if chords is not None and self.chords.set_chords(parse_chord_map(chords)):
            events.append({"type": "chord", "ts": ts, "chord": self.chord,
                           "fingers": self.chords.count})
        return events

    def update(self, hands, ts):
        events = []
        self.fret_hand, self.strum_hand = assign_roles(hands)

        count = None
        self.finger_states = None
        if self.fret_hand is not None:
            self.finger_states = extended_fingers(self.fret_hand.landmarks, self.aspect)
            count = sum(self.finger_states)
        if self.chords.update(count):
            events.append({"type": "chord", "ts": ts, "chord": self.chord, "fingers": count})

        # 스트로크 손을 놓친 프레임은 건너뛴다 (StrumDetector가 max_gap 안에서 마지막 위치 유지)
        if self.strum_hand is not None:
            lms = self.strum_hand.landmarks
            self.grip_ratio = pick_grip_ratio(lms, self.aspect)
            self.strum_extended = sum(extended_fingers(lms, self.aspect)[1:])
            if self.strum_extended <= PICK_MAX_EXTENDED:
                self._pick_raw = True
            elif self.strum_extended >= OPEN_MIN_EXTENDED:
                self._pick_raw = False
            self._pick_votes = (self._pick_votes + [self._pick_raw])[-PICK_VOTE_FRAMES:]
            self.picking = sum(self._pick_votes) * 2 > len(self._pick_votes)

            gate = self.strum_mode != "pick" or self.picking
            directions = ("down",) if self.strum_mode == "down" else ("down", "up")
            hit = self.strummer.update(self.strum_point_fn(lms)[1], ts, gate, directions)
            if hit:
                direction, velocity = hit
                events.append({"type": "strum", "ts": ts, "chord": self.chord,
                               "direction": direction, "velocity": velocity})
        return events

    def positions(self, ts):
        """마지막 update() 프레임의 두 손 위치 (신스 모드 pos 메시지). 안 보이는 손은 None."""
        def pos(hand):
            return hand_position(hand.landmarks, self.aspect) if hand is not None else None
        return {"type": "pos", "ts": ts, "fret": pos(self.fret_hand), "strum": pos(self.strum_hand)}
