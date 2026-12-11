"""연주 판정 로직 단위 테스트 (가상 손 좌표 사용, 카메라/mediapipe 불필요).

실행: python -m unittest discover tests
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from edge.gesture import GestureEngine  # noqa: E402
from edge.gesture.chord import ChordSelector  # noqa: E402
from edge.gesture.features import (PINCH_MAX, extended_fingers, hand_position,  # noqa: E402
                                   pick_grip_ratio, pinch_ratio)
from edge.gesture.roles import assign_roles  # noqa: E402
from edge.gesture.strum import StrumDetector  # noqa: E402


class FakeHand(object):
    def __init__(self, landmarks, score=0.9, label="Left"):
        self.landmarks = landmarks
        self.score = score
        self.label = label


def make_hand(fingers=(True, True, True, True, True), cx=0.3, cy=0.8):
    """손바닥을 카메라로 향하고 손가락이 위를 가리키는 손. fingers = [엄지, 검지, 중지, 약지, 새끼]."""
    lms = [(0.0, 0.0, 0.0)] * 21
    lms[0] = (cx, cy, 0.0)
    # 엄지 (CMC, MCP, IP, TIP)
    lms[1] = (cx - 0.04, cy - 0.04, 0.0)
    lms[2] = (cx - 0.06, cy - 0.07, 0.0)
    lms[3] = (cx - 0.08, cy - 0.10, 0.0)
    lms[4] = (cx - 0.14, cy - 0.15, 0.0) if fingers[0] else (cx, cy - 0.10, 0.0)
    # 검지~새끼 (MCP, PIP, DIP, TIP)
    for i, dx in enumerate((-0.04, -0.013, 0.013, 0.04)):
        base = 5 + i * 4
        x = cx + dx
        lms[base] = (x, cy - 0.15, 0.0)
        lms[base + 1] = (x, cy - 0.25, 0.0)
        if fingers[i + 1]:
            lms[base + 2] = (x, cy - 0.30, 0.0)
            lms[base + 3] = (x, cy - 0.35, 0.0)
        else:
            lms[base + 2] = (x, cy - 0.17, 0.0)
            lms[base + 3] = (x, cy - 0.12, 0.0)
    return lms


def fingers_for(count):
    """엄지부터 차례로 count개를 편 손 (1=엄지만 ... 5=모두)."""
    return tuple(i < count for i in range(5))


class FeaturesTest(unittest.TestCase):
    def test_finger_count(self):
        for n in range(6):
            self.assertEqual(sum(extended_fingers(make_hand(fingers_for(n)))), n)

    def test_index_only(self):
        states = extended_fingers(make_hand((False, True, False, False, False)))
        self.assertEqual(states, [False, True, False, False, False])

    def test_thumb_spread_sideways(self):
        # 엄지를 손바닥 옆으로 수평하게 벌린 자세 (1차 실연주에서 오판했던 경우)
        lms = make_hand()
        cx, cy = lms[0][0], lms[0][1]
        lms[3] = (cx - 0.07, cy - 0.08, 0.0)
        lms[4] = (cx - 0.13, cy - 0.08, 0.0)
        self.assertTrue(extended_fingers(lms)[0])

    def test_fist_with_wrapped_thumb(self):
        # 주먹: 엄지가 접은 손가락 위를 감싸 손바닥 중심에서 약간 떨어져 있음 (spread 약 0.8)
        lms = make_hand(fingers_for(0))
        cx, cy = lms[0][0], lms[0][1]
        lms[4] = (cx + 0.09, cy - 0.12, 0.0)
        self.assertEqual(sum(extended_fingers(lms)), 0)
        # 같은 엄지 위치라도 다른 손가락이 펴져 있으면 기준이 낮아져 편 것으로 본다
        lms2 = make_hand((False, True, False, False, False))
        lms2[4] = lms[4]
        self.assertTrue(extended_fingers(lms2)[0])

    def test_pinch(self):
        open_hand = make_hand()
        lms = list(open_hand)
        lms[4] = lms[8]  # 엄지 끝을 검지 끝에 붙임
        self.assertLess(pinch_ratio(lms), 0.05)
        self.assertGreater(pinch_ratio(open_hand), 0.25)


class RolesTest(unittest.TestCase):
    def test_left_screen_hand_is_fret(self):
        right = FakeHand(make_hand(cx=0.75), label="Left")  # 라벨이 틀려도 위치로 판단
        left = FakeHand(make_hand(cx=0.25), label="Left")
        fret, strum = assign_roles([right, left])
        self.assertIs(fret, left)
        self.assertIs(strum, right)

    def test_single_hand_by_side(self):
        h = FakeHand(make_hand(cx=0.8))
        self.assertEqual(assign_roles([h]), (None, h))
        h = FakeHand(make_hand(cx=0.2))
        self.assertEqual(assign_roles([h]), (h, None))

    def test_duplicates_and_extra_hands(self):
        a = FakeHand(make_hand(cx=0.25), score=0.95)
        dup = FakeHand(make_hand(cx=0.26), score=0.90)
        b = FakeHand(make_hand(cx=0.75), score=0.80)
        weak = FakeHand(make_hand(cx=0.5, cy=0.5), score=0.30)
        self.assertEqual(assign_roles([dup, weak, b, a]), (a, b))


class ChordTest(unittest.TestCase):
    def test_debounce(self):
        sel = ChordSelector(stable_frames=3)
        self.assertFalse(sel.update(2))
        self.assertFalse(sel.update(2))
        self.assertTrue(sel.update(2))
        self.assertEqual(sel.chord, "G")
        # 한 프레임 튀는 값은 무시
        self.assertFalse(sel.update(3))
        self.assertFalse(sel.update(2))
        self.assertEqual(sel.chord, "G")

    def test_fist_mutes_and_lost_hand_keeps(self):
        sel = ChordSelector(stable_frames=1)
        sel.update(1)
        self.assertEqual(sel.chord, "C")
        sel.update(None)
        self.assertEqual(sel.chord, "C")
        self.assertTrue(sel.update(0))
        self.assertIsNone(sel.chord)


class ConfigTest(unittest.TestCase):
    def test_remap_current_chord(self):
        eng = GestureEngine(stable_frames=1)
        eng.update([FakeHand(make_hand(fingers_for(2), cx=0.25))], 0.0)
        self.assertEqual(eng.chord, "G")
        events = eng.configure(1.0, chords={"2": "D"})
        self.assertEqual(eng.chord, "D")
        self.assertEqual(events[0]["chord"], "D")
        self.assertEqual(eng.config()["chords"]["1"], "C")  # 나머지 배정은 유지

    def test_clamp_and_validate(self):
        eng = GestureEngine()
        eng.configure(0.0, line_y=5, min_speed=-1)
        self.assertEqual(eng.config()["line_y"], 0.9)
        self.assertEqual(eng.config()["min_speed"], 0.2)
        with self.assertRaises(ValueError):
            eng.configure(0.0, chords={"6": "C"})
        with self.assertRaises(ValueError):
            eng.configure(0.0, chords={"1": "<script>"})


def pick_hand(cx, pick_y, picking):
    """피크 위치(엄지·검지 끝 중간)가 pick_y인 스트로크 손.

    picking이면 검지~새끼를 말고 엄지 끝을 검지 DIP에 붙인다(피크 쥔 손), 아니면 다섯 손가락을 편다.
    """
    if picking:
        lms = list(make_hand(fingers_for(0), cx=cx, cy=0.8))
        lms[4] = lms[7]  # 엄지 끝 = 검지 DIP
    else:
        lms = list(make_hand(cx=cx, cy=0.8))
    dy = pick_y - (lms[4][1] + lms[8][1]) / 2.0  # pick_point의 y가 pick_y가 되도록 평행 이동
    return [(x, y + dy, z) for x, y, z in lms]


class PickModeTest(unittest.TestCase):
    def run_strokes(self, mode, picking_seq, ys):
        eng = GestureEngine(line_y=0.5, strum_mode=mode)
        fret = FakeHand(make_hand(fingers_for(1), cx=0.25))
        events = []
        for i, (y, picking) in enumerate(zip(ys, picking_seq)):
            events += eng.update([fret, FakeHand(pick_hand(0.75, y, picking))], i * 0.04)
        return [e["direction"] for e in events if e["type"] == "strum"]

    def test_pick_state_hysteresis_and_vote(self):
        eng = GestureEngine(strum_mode="pick")
        fret = FakeHand(make_hand(fingers_for(1), cx=0.25))
        ts = [0.0]

        def hold(fingers, frames):
            for _ in range(frames):
                eng.update([fret, FakeHand(make_hand(fingers, cx=0.75))], ts[0])
                ts[0] += 0.04
            return eng.picking

        # 인자: [엄지, 검지, 중지, 약지, 새끼] 펴짐. 판정은 검지~새끼 개수만 본다.
        self.assertTrue(hold((True, False, False, False, False), 5))   # 0개 → 쥠
        self.assertTrue(hold((True, True, True, False, False), 5))     # 2개 → 직전(쥠) 유지
        self.assertFalse(hold((True, True, True, True, False), 5))     # 3개 → 놓음
        self.assertFalse(hold((True, True, True, False, False), 5))    # 2개 → 직전(놓음) 유지
        self.assertTrue(hold((False, True, False, False, False), 5))   # 1개 → 쥠

    def test_vote_ignores_single_blurred_frame(self):
        # 편 손으로 움직이다 모션 블러로 한두 프레임 주먹처럼 보여도 놓은 상태 유지
        eng = GestureEngine(strum_mode="pick")
        fret = FakeHand(make_hand(fingers_for(1), cx=0.25))
        seq = [True] * 5 + [False, False] + [True] * 3  # True = 편 손
        states = []
        for i, open_hand in enumerate(seq):
            fingers = (True,) * 5 if open_hand else (False,) * 5
            eng.update([fret, FakeHand(make_hand(fingers, cx=0.75))], i * 0.04)
            states.append(eng.picking)
        self.assertFalse(any(states))

    def test_open_hand_with_thumb_near_index_is_open(self):
        # 2D에서 엄지가 검지 옆에 붙어 보이는 편 손 (1차 grip trace의 오판 원인)도 손가락이 펴져 있으면 놓은 상태
        eng = GestureEngine(strum_mode="pick")
        lms = list(make_hand(cx=0.75))
        lms[4] = lms[6]
        self.assertLess(pick_grip_ratio(lms), 0.2)
        eng.update([FakeHand(make_hand(fingers_for(1), cx=0.25)), FakeHand(lms)], 0.0)
        self.assertFalse(eng.picking)

    def test_both_mode_return_sounds(self):
        ys = [0.3, 0.4, 0.6, 0.7, 0.6, 0.4, 0.3]
        dirs = self.run_strokes("both", [True, True, True, False, False, False, False], ys)
        self.assertEqual(dirs, ["down", "up"])

    def test_down_mode_ignores_up(self):
        ys = [0.3, 0.4, 0.6, 0.7, 0.6, 0.4, 0.3, 0.4, 0.6]
        self.assertEqual(self.run_strokes("down", [False] * len(ys), ys), ["down", "down"])

    def test_pick_mode_open_return_is_silent(self):
        # 쥐고(위에서 대기) 다운 → 펴고(아래에서 대기) 되돌아옴(무음) → 쥐고 다시 다운
        ys = ([0.3] * 4 + [0.4, 0.6, 0.7]          # 쥔 손으로 내려감
              + [0.7] * 3 + [0.6, 0.4, 0.3]        # 편 손으로 올라옴
              + [0.3] * 3 + [0.4, 0.6])            # 다시 쥐고 내려감
        picking = [True] * 7 + [False] * 6 + [True] * 5
        self.assertEqual(self.run_strokes("pick", picking, ys), ["down", "down"])

    def test_invalid_mode(self):
        with self.assertRaises(ValueError):
            GestureEngine().configure(0.0, strum_mode="air")


class StrumTest(unittest.TestCase):
    def run_path(self, det, ys, dt=0.04, t0=0.0):
        hits = []
        for i, y in enumerate(ys):
            hit = det.update(y, t0 + i * dt)
            if hit:
                hits.append(hit)
        return hits

    def test_down_and_up(self):
        det = StrumDetector(line_y=0.5)
        hits = self.run_path(det, [0.3, 0.4, 0.5, 0.6, 0.7, 0.6, 0.5, 0.4, 0.3])
        self.assertEqual([h[0] for h in hits], ["down", "up"])
        self.assertTrue(all(0.0 <= h[1] <= 1.0 for h in hits))

    def test_slow_crossing_ignored(self):
        det = StrumDetector(line_y=0.5)
        self.assertEqual(self.run_path(det, [0.48, 0.49, 0.50, 0.51, 0.52]), [])

    def test_jitter_cooldown(self):
        det = StrumDetector(line_y=0.5, cooldown=0.08)
        hits = self.run_path(det, [0.4, 0.55, 0.45], dt=0.03)
        self.assertEqual(len(hits), 1)

    def test_gap_resets(self):
        det = StrumDetector(line_y=0.5)
        det.update(0.3, 0.0)
        self.assertIsNone(det.update(0.7, 0.5))  # 0.5초 공백 후 다른 위치 → 무시


class EngineTest(unittest.TestCase):
    def test_chord_then_strum(self):
        eng = GestureEngine(line_y=0.5, stable_frames=2)
        events = []
        ys = [0.3, 0.4, 0.5, 0.6, 0.7]
        for i, y in enumerate(ys):
            fret = FakeHand(make_hand(fingers_for(3), cx=0.25))
            strum = FakeHand(make_hand(cx=0.75, cy=y + 0.25))  # pick_point가 y가 되도록
            events += eng.update([fret, strum], i * 0.04)
        self.assertEqual(events[0]["type"], "chord")
        self.assertEqual(events[0]["chord"], "Am")
        strums = [e for e in events if e["type"] == "strum"]
        self.assertEqual(len(strums), 1)
        self.assertEqual(strums[0]["chord"], "Am")
        self.assertEqual(strums[0]["direction"], "down")

    def test_fast_strum_with_lost_frames(self):
        # 빠른 스트로크 중 모션 블러로 2프레임 손을 놓쳐도 현 통과를 잡아야 한다
        eng = GestureEngine(line_y=0.5)
        fret = FakeHand(make_hand(fingers_for(1), cx=0.25))
        frames = [(0.00, 0.30), (0.04, 0.35), (0.08, None), (0.12, None), (0.16, 0.75)]
        events = []
        for ts, y in frames:
            hands = [fret] if y is None else [fret, FakeHand(make_hand(cx=0.75, cy=y + 0.25))]
            events += eng.update(hands, ts)
        strums = [e for e in events if e["type"] == "strum"]
        self.assertEqual(len(strums), 1)
        self.assertEqual(strums[0]["direction"], "down")


class PositionTest(unittest.TestCase):
    """신스 모드용 pos 메시지 (손바닥 중심, 핀치, 펼친 손가락 수)."""

    def test_hand_position(self):
        pos = hand_position(make_hand(cx=0.7, cy=0.8))
        self.assertAlmostEqual(pos["x"], 0.7, places=2)
        self.assertLess(pos["y"], 0.8)  # 손바닥 중심은 손목보다 위
        self.assertEqual(pos["open"], 5)
        self.assertGreater(pos["pinch"], 0.25)

        pinched = make_hand(cx=0.7, cy=0.8)
        pinched[4] = pinched[8]
        self.assertLess(hand_position(pinched)["pinch"], 0.05)

    def test_pinch_is_json_safe(self):
        flat = [(0.5, 0.5, 0.0)] * 21  # 손바닥 크기 0 → pinch_ratio inf
        pos = hand_position(flat)
        self.assertEqual(pos["pinch"], PINCH_MAX)
        json.dumps(pos, allow_nan=False)

    def test_engine_positions(self):
        eng = GestureEngine()
        eng.update([FakeHand(make_hand(fingers_for(2), cx=0.25)), FakeHand(make_hand(cx=0.75))], 0.0)
        msg = eng.positions(1.5)
        self.assertEqual(msg["type"], "pos")
        self.assertEqual(msg["ts"], 1.5)
        self.assertEqual(msg["fret"]["open"], 2)
        self.assertGreater(msg["strum"]["x"], 0.5)
        json.dumps(msg, allow_nan=False)

        eng.update([FakeHand(make_hand(cx=0.25))], 0.04)  # 오른손이 사라짐
        msg = eng.positions(1.54)
        self.assertIsNotNone(msg["fret"])
        self.assertIsNone(msg["strum"])


if __name__ == "__main__":
    unittest.main()
