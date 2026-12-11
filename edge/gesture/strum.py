"""오른손(스트로크 손) 판정: 가상 현(수평선)을 일정 속도 이상으로 통과하면 스트로크."""


class StrumDetector(object):
    """손바닥 중심 y좌표의 흐름을 보고 현 통과를 감지한다.

    속도 단위는 화면 높이/초 (y는 0~1 정규화). 화면 아래로 이동 = 다운 스트로크.
    - min_speed 미만의 느린 통과는 무시 (손을 천천히 옮기는 동작)
    - cooldown 안의 재통과는 무시 (현 근처 떨림)
    - 손을 잠깐 놓쳐도(update를 안 부름) 마지막 위치를 유지하고, 다시 잡혔을 때 그 사이에
      현을 넘었는지 판정한다. 빠른 스트로크는 모션 블러로 1~3프레임 놓치기 쉽기 때문이다.
      놓친 시간이 max_gap보다 길면 이전 위치를 버린다.
    """

    # max_speed 2.5, cooldown 0.12: 1차 실연주(2026-10-27)에서 4.0은 세기가 평균 0.14로 낮게 나왔고,
    # 0.08초 쿨다운에서는 89 ms 간격 이중 인식이 있었다.
    # min_speed 0.5: 3차 실연주에서 빠른 스트로크의 현 통과 속도가 0.6~1.2로 측정되어(18 FPS에서
    # 프레임 간 속도는 실제보다 낮게 잡힘) 0.8 기준으로는 통과의 약 15%를 놓쳤다.
    def __init__(self, line_y=0.55, min_speed=0.5, max_speed=2.5,
                 cooldown=0.12, max_gap=0.25):
        self.line_y = line_y
        self.min_speed = min_speed
        self.max_speed = max_speed
        self.cooldown = cooldown
        self.max_gap = max_gap
        self.speed = 0.0  # 최근 y 속도 (부호 포함), 오버레이 표시용
        self._prev = None
        self._last_hit = -1e9

    def reset(self):
        self._prev = None
        self.speed = 0.0

    def update(self, y, ts, gate=True, directions=("down", "up")):
        """(direction, velocity) 또는 None. velocity는 0~1.

        gate가 False면 현을 통과해도 소리를 내지 않는다 (피크를 놓고 손을 되돌리는 동작).
        directions에 없는 방향의 통과도 무시한다 (다운만 모드).
        """
        prev, self._prev = self._prev, (y, ts)
        if prev is None:
            return None
        py, pt = prev
        dt = ts - pt
        if dt <= 0 or dt > self.max_gap:
            self.speed = 0.0
            return None

        vy = (y - py) / dt
        self.speed = vy
        line = self.line_y
        crossed = (py < line <= y) or (py > line >= y)
        direction = "down" if vy > 0 else "up"
        if (not crossed or not gate or direction not in directions
                or abs(vy) < self.min_speed or ts - self._last_hit < self.cooldown):
            return None

        self._last_hit = ts
        span = self.max_speed - self.min_speed
        velocity = min(1.0, (abs(vy) - self.min_speed) / span) if span > 0 else 1.0
        return direction, round(velocity, 2)
