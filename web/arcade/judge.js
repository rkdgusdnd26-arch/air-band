// 아케이드 모드 판정 로직과 곡 차트 (DOM 없음, 브라우저와 Node 테스트 공용).
(function (root) {
  // 판정 허용 오차(초). 스트로크 시각은 지연 보정을 뺀 값이다.
  const WINDOWS = { perfect: 0.08, good: 0.16 };
  const POINTS = { perfect: 100, good: 50 };
  const COUNT_IN_BEATS = 4;

  // 자체 제작 연습곡. progression: 마디별 코드, pattern: 마디 안의 [박 위치, 방향]
  const CHARTS = [
    { id: "basic", title: "첫 스트로크", level: "쉬움", bpm: 76, repeat: 2,
      progression: ["C", "G", "Am", "F"],
      pattern: [[0, "down"], [1, "down"], [2, "down"], [3, "down"]] },
    { id: "ballad", title: "Em 발라드", level: "보통", bpm: 72, repeat: 2,
      progression: ["Em", "C", "G", "Am"],
      pattern: [[0, "down"], [2, "down"], [2.5, "up"], [3, "down"]] },
    { id: "pop", title: "팝 진행 (D-DU-UDU)", level: "보통", bpm: 84, repeat: 2,
      progression: ["C", "G", "Am", "F"],
      pattern: [[0, "down"], [1, "down"], [1.5, "up"], [2.5, "up"], [3, "down"], [3.5, "up"]] },
    { id: "eight", title: "8비트 질주", level: "어려움", bpm: 100, repeat: 2,
      progression: ["Em", "G", "C", "Am", "Em", "G", "F", "C"],
      pattern: [[0, "down"], [0.5, "up"], [1, "down"], [1.5, "up"], [2, "down"], [2.5, "up"], [3, "down"], [3.5, "up"]] },
  ];

  function buildNotes(chart) {
    const beat = 60 / chart.bpm;
    const notes = [];
    const barChords = [];
    let bar = 0;
    for (let r = 0; r < chart.repeat; r++) {
      for (const chord of chart.progression) {
        barChords.push(chord);
        for (const [pos, dir] of chart.pattern) {
          notes.push({ t: (COUNT_IN_BEATS + bar * 4 + pos) * beat, chord, dir, result: null, delta: null });
        }
        bar++;
      }
    }
    return { notes, beat, bars: bar, barChords, countIn: COUNT_IN_BEATS,
             endT: (COUNT_IN_BEATS + bar * 4 + 1) * beat };
  }

  function chartChords(chart) {
    return Array.from(new Set(chart.progression));
  }

  class Judge {
    constructor(notes) {
      this.notes = notes;
      this.score = 0;
      this.combo = 0;
      this.maxCombo = 0;
      this.counts = { perfect: 0, good: 0, miss: 0, wrong: 0 };
      this.cursor = 0; // 이 앞의 노트는 모두 판정 완료
    }

    // 스트로크 하나를 판정 범위 안의 가장 가까운 미판정 노트에 매칭한다.
    // 반환: {result, note, delta} 또는 null (근처에 노트가 없으면 점수에 영향 없음)
    strum(time, chord, dir) {
      let best = null;
      for (let i = this.cursor; i < this.notes.length; i++) {
        const n = this.notes[i];
        if (n.t - time > WINDOWS.good) break;
        if (n.result) continue;
        const delta = time - n.t;
        if (Math.abs(delta) <= WINDOWS.good && (!best || Math.abs(delta) < Math.abs(best.delta))) {
          best = { note: n, delta };
        }
      }
      if (!best) return null;

      const n = best.note;
      let result;
      if (chord !== n.chord) {
        result = "wrong";
      } else {
        result = Math.abs(best.delta) <= WINDOWS.perfect ? "perfect" : "good";
        if (dir !== n.dir && result === "perfect") result = "good"; // 방향이 틀리면 한 단계 낮춤
      }
      n.result = result;
      n.delta = best.delta;
      this._apply(result);
      return { result, note: n, delta: best.delta };
    }

    // 판정 범위를 지난 미판정 노트를 miss 처리하고 그 노트들을 반환한다.
    expire(time) {
      const missed = [];
      while (this.cursor < this.notes.length) {
        const n = this.notes[this.cursor];
        if (!n.result) {
          if (time - n.t <= WINDOWS.good) break;
          n.result = "miss";
          this._apply("miss");
          missed.push(n);
        }
        this.cursor++;
      }
      return missed;
    }

    _apply(result) {
      this.counts[result]++;
      if (result === "perfect" || result === "good") {
        this.combo++;
        this.maxCombo = Math.max(this.maxCombo, this.combo);
        this.score += POINTS[result] + Math.min(this.combo, 50) * 2;
      } else {
        this.combo = 0;
      }
    }

    get judged() {
      const c = this.counts;
      return c.perfect + c.good + c.miss + c.wrong;
    }

    // Perfect 1점, Good 0.5점 기준 정확도 (0~1)
    get accuracy() {
      return this.judged ? (this.counts.perfect + 0.5 * this.counts.good) / this.judged : 1;
    }

    get rank() {
      const a = this.accuracy;
      return a >= 0.95 ? "S" : a >= 0.85 ? "A" : a >= 0.7 ? "B" : a >= 0.5 ? "C" : "D";
    }
  }

  // 지연 보정: 각 스트로크 시각과 가장 가까운 박 사이의 차이(반 박 이내)의 중앙값
  function medianOffset(strumTimes, beatTimes, beat) {
    const diffs = [];
    for (const s of strumTimes) {
      let best = null;
      for (const b of beatTimes) {
        if (best === null || Math.abs(s - b) < Math.abs(best)) best = s - b;
      }
      if (best !== null && Math.abs(best) < beat / 2) diffs.push(best);
    }
    if (!diffs.length) return null;
    diffs.sort((a, b) => a - b);
    const m = Math.floor(diffs.length / 2);
    return { offset: diffs.length % 2 ? diffs[m] : (diffs[m - 1] + diffs[m]) / 2, samples: diffs.length };
  }

  // ---- 신스 모드: 음 높이 레인에 맞춰 손을 대고 핀치로 길게 유지 ----
  // 판정: 노트 길이 중 (시작 직후 여유 GRACE를 뺀 구간에서) 맞는 레인으로 소리를 낸 비율
  const HOLD = { perfect: 0.75, good: 0.4 };
  const GRACE_SEC = 0.12;

  // 자체 제작 멜로디. melody: [시작 박, 길이(박), 레인(아래=0)], bass: 마디별 베이스 코드(반복)
  const SYNTH_CHARTS = [
    { id: "steps", title: "다섯 계단", level: "쉬움", bpm: 76,
      key: "C", scale: "penta_major", octave: 4, octaves: 1, bars: 8,
      bass: ["C", "Am", "F", "G", "C", "Am", "G", "C"],
      melody: [[0, 2, 0], [2, 2, 1], [4, 2, 2], [6, 2, 3], [8, 2, 4], [10, 2, 5], [12, 4, 4],
               [16, 2, 3], [18, 2, 2], [20, 2, 1], [22, 2, 2], [24, 2, 3], [26, 2, 1], [28, 4, 0]] },
    { id: "riff", title: "펜타 리프", level: "보통", bpm: 88,
      key: "A", scale: "penta_minor", octave: 3, octaves: 1, bars: 8,
      bass: ["Am", "Am", "F", "G", "Am", "Am", "Em", "Am"],
      melody: [[0, 1, 0], [1, 1, 1], [2, 2, 2], [4, 1, 3], [5, 1, 2], [6, 2, 1],
               [8, 1, 0], [9, 1, 1], [10, 1, 2], [11, 1, 3], [12, 4, 4],
               [16, 1, 5], [17, 1, 4], [18, 2, 3], [20, 1, 2], [21, 1, 3], [22, 2, 2],
               [24, 1, 1], [25, 1, 2], [26, 1, 1], [27, 1, 0], [28, 4, 0]] },
    { id: "blue", title: "블루 나이트", level: "어려움", bpm: 100,
      key: "E", scale: "blues", octave: 3, octaves: 1, bars: 8,
      bass: ["E", "E", "A", "E", "B", "A", "E", "E"],
      melody: [[0, .5, 0], [.5, .5, 1], [1, 1, 2], [2, .5, 3], [2.5, .5, 2], [3, 1, 1],
               [4, 2, 0], [6, .5, 1], [6.5, .5, 2], [7, 1, 4],
               [8, .5, 4], [8.5, .5, 5], [9, 1, 6], [10, .5, 5], [10.5, .5, 4], [11, 1, 2],
               [12, 3, 4],
               [16, .5, 6], [16.5, .5, 5], [17, .5, 4], [17.5, .5, 3], [18, 1, 2], [19, 1, 1],
               [20, 2, 0], [22, 1, 2], [23, 1, 4],
               [24, .5, 5], [24.5, .5, 4], [25, .5, 2], [25.5, .5, 1], [26, 2, 2],
               [28, 4, 0]] },
  ];

  function buildMelody(chart) {
    const beat = 60 / chart.bpm;
    const notes = chart.melody.map(([pos, len, lane]) => ({
      t: (COUNT_IN_BEATS + pos) * beat, dur: len * beat, lane, held: 0, live: false, result: null,
    }));
    const barChords = Array.from({ length: chart.bars }, (_, i) => chart.bass[i % chart.bass.length]);
    return { notes, beat, bars: chart.bars, barChords, countIn: COUNT_IN_BEATS,
             endT: (COUNT_IN_BEATS + chart.bars * 4 + 1) * beat };
  }

  class HoldJudge extends Judge {
    constructor(notes) {
      super(notes);
      this.lastT = null;
    }

    // time: 판정 시각, lane: 지금 소리 내는 레인 (소리를 안 내면 null).
    // 반환: 이번에 판정이 끝난 노트들 [{result, note, ratio}]
    update(time, lane) {
      const dt = this.lastT === null ? 0 : Math.min(0.1, Math.max(0, time - this.lastT));
      this.lastT = time;
      const done = [];
      for (let i = this.cursor; i < this.notes.length; i++) {
        const n = this.notes[i];
        if (n.t > time) break;
        if (n.result) continue;
        const end = n.t + n.dur;
        if (time <= end) {
          n.live = lane === n.lane;
          if (n.live && time >= n.t + this.grace(n)) n.held += dt;
        } else {
          n.live = false;
          const ratio = Math.min(1, n.held / (n.dur - this.grace(n)));
          n.result = ratio >= HOLD.perfect ? "perfect" : ratio >= HOLD.good ? "good" : "miss";
          n.ratio = ratio;
          this._apply(n.result);
          done.push({ result: n.result, note: n, ratio });
        }
      }
      while (this.cursor < this.notes.length && this.notes[this.cursor].result) this.cursor++;
      return done;
    }

    grace(n) {
      return Math.min(GRACE_SEC, n.dur * 0.3);
    }
  }

  const api = { WINDOWS, POINTS, CHARTS, COUNT_IN_BEATS, buildNotes, chartChords, Judge, medianOffset,
                HOLD, SYNTH_CHARTS, buildMelody, HoldJudge };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcadeJudge = api;
})(typeof window !== "undefined" ? window : globalThis);
