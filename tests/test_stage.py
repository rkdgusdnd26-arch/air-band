"""서버 연주 이벤트 거르기 테스트: 연주 중인 화면에만, 영상·소리 스위치가 켜졌을 때만 보낸다.

edge.server.app은 fastapi가 필요해서, fastapi가 없는 PC에서는 건너뛴다 (Jetson에서 실행).
"""
import unittest

try:
    from edge.server.app import allowed, delivers
except ImportError:  # fastapi 없음
    allowed = delivers = None

ON = {"video": True, "sound": True}


@unittest.skipIf(allowed is None, "fastapi 없음")
class StageFilterTest(unittest.TestCase):
    def test_switches_on_allow_everything(self):
        for topic in ("strum", "pos", "chord", "telemetry", "hands"):
            self.assertTrue(allowed(topic, ON), topic)

    def test_video_off_blocks_camera_playing(self):
        off = {"video": False, "sound": True}
        for topic in ("strum", "pos", "chord"):
            self.assertFalse(allowed(topic, off), topic)
        self.assertTrue(allowed("telemetry", off))

    def test_sound_off_blocks_sounding_events_only(self):
        off = {"video": True, "sound": False}
        self.assertFalse(allowed("strum", off))
        self.assertFalse(allowed("pos", off))
        self.assertTrue(allowed("chord", off))

    def test_play_events_only_to_owner(self):
        owner = {"id": 1, "topics": {"pos"}}
        other = {"id": 2, "topics": {"pos"}}
        self.assertTrue(delivers("strum", owner, 1))
        self.assertFalse(delivers("strum", other, 1))
        self.assertFalse(delivers("pos", other, 1))
        self.assertFalse(delivers("strum", owner, None))  # 연주 중인 화면이 없으면 아무에게도
        self.assertTrue(delivers("chord", other, 1))       # 코드 표시는 모두에게

    def test_pos_needs_subscription(self):
        self.assertFalse(delivers("pos", {"id": 1, "topics": set()}, 1))


if __name__ == "__main__":
    unittest.main()
