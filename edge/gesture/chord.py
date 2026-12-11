"""왼손(운지 손) 펼친 손가락 개수 → 코드 선택."""
import re

# I-V-vi-IV 진행과 Em: 대중가요 반주에 가장 많이 쓰이는 코드
DEFAULT_CHORDS = {1: "C", 2: "G", 3: "Am", 4: "F", 5: "Em"}
CHORD_NAME = re.compile(r"^[A-G][#b]?(m|7|m7|maj7|sus2|sus4)?$")


def parse_chord_map(mapping):
    """{"1": "C", ...} 형태(웹에서 온 JSON)를 검증해 {1: "C", ...}로 바꾼다. 잘못되면 ValueError."""
    result = {}
    for key, name in mapping.items():
        count = int(key)
        if not 1 <= count <= 5:
            raise ValueError("손가락 개수는 1~5: {}".format(key))
        if name is not None and not CHORD_NAME.match(str(name)):
            raise ValueError("코드 이름 형식 오류: {}".format(name))
        result[count] = name
    return result


class ChordSelector(object):
    """같은 손가락 개수가 stable_frames 프레임 연속될 때만 코드를 바꿔 떨림을 막는다.

    0개(주먹)는 뮤트(chord=None). 손이 안 보이면(count=None) 직전 코드를 유지한다.
    """

    def __init__(self, chords=None, stable_frames=3):
        self.chords = dict(chords or DEFAULT_CHORDS)
        self.stable_frames = stable_frames
        self.count = None  # 확정된 손가락 개수
        self.chord = None
        self._candidate = None
        self._streak = 0

    def update(self, count):
        """이번 프레임의 손가락 개수를 넣는다. 코드가 바뀌면 True."""
        if count is None:
            self._candidate, self._streak = None, 0
            return False
        if count == self._candidate:
            self._streak += 1
        else:
            self._candidate, self._streak = count, 1

        if self._streak < self.stable_frames or count == self.count:
            return False
        self.count = count
        new_chord = self.chords.get(count)
        changed = new_chord != self.chord
        self.chord = new_chord
        return changed

    def set_chords(self, chords):
        """코드 배정을 바꾼다 ({손가락 수: 코드}, 일부만 줘도 됨). 현재 코드가 바뀌면 True."""
        self.chords.update(chords)
        if self.count is None:
            return False
        new_chord = self.chords.get(self.count)
        changed = new_chord != self.chord
        self.chord = new_chord
        return changed
