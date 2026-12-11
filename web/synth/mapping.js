// 에어 신스: 손 위치 → 음 매핑 (순수 로직, 브라우저와 node 테스트 공용).
//
// 오른손 높이를 음계에 맞춘 "레인"으로 나눠 음을 고른다. 레인 경계에서 손이 조금 떨려도
// 음이 깜빡이지 않도록 히스테리시스를 둔다. 핀치(엄지-검지 거리 비율)도 히스테리시스로 판정한다.
(function (root) {
  const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const FLAT_TO_SHARP = { Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#", Cb: "B", Fb: "E" };

  const SCALES = {
    major:       { label: "메이저",           steps: [0, 2, 4, 5, 7, 9, 11] },
    minor:       { label: "마이너",           steps: [0, 2, 3, 5, 7, 8, 10] },
    penta_major: { label: "메이저 펜타토닉",  steps: [0, 2, 4, 7, 9] },
    penta_minor: { label: "마이너 펜타토닉",  steps: [0, 3, 5, 7, 10] },
    blues:       { label: "블루스",           steps: [0, 3, 5, 6, 7, 10] },
  };

  // 서버 코드 이름 형식 ^[A-G][#b]?(m|7|m7|maj7|sus2|sus4)?$ 과 같은 종류
  const CHORD_QUALITIES = {
    "": [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], m7: [0, 3, 7, 10],
    maj7: [0, 4, 7, 11], sus2: [0, 2, 7], sus4: [0, 5, 7],
  };

  function pitchClass(name) {
    const n = FLAT_TO_SHARP[name] || name;
    const pc = NOTE_NAMES.indexOf(n);
    if (pc < 0) throw new Error("음 이름 오류: " + name);
    return pc;
  }

  // "Am" → { root: 9, tones: [0, 3, 7] }, 알 수 없는 이름이나 null(뮤트)이면 null
  function parseChord(name) {
    if (!name) return null;
    const m = /^([A-G][#b]?)(m|7|m7|maj7|sus2|sus4)?$/.exec(name);
    if (!m) return null;
    return { root: pitchClass(m[1]), tones: CHORD_QUALITIES[m[2] || ""] };
  }

  function noteName(midi) {
    return NOTE_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  // 연주할 음 목록(낮은 음 → 높은 음)과 으뜸음.
  //   mode "scale": key + scale의 음, mode "chord": 현재 코드의 구성음 (코드가 없으면 scale로 대체)
  //   범위: 옥타브 octave의 으뜸음부터 octaves 옥타브 위 으뜸음까지 (양 끝 포함)
  function buildNotes({ mode = "scale", key = "C", scale = "penta_minor", chord = null,
                        octave = 3, octaves = 2 } = {}) {
    const parsed = mode === "chord" ? parseChord(chord) : null;
    let rootPc, steps;
    if (parsed) {
      rootPc = parsed.root;
      steps = parsed.tones;
    } else {
      rootPc = pitchClass(key);
      steps = (SCALES[scale] || SCALES.penta_minor).steps;
    }
    const low = 12 * (octave + 1) + rootPc;
    const high = low + 12 * octaves;
    const pcs = new Set(steps.map(s => (rootPc + s) % 12));
    const notes = [];
    for (let m = low; m <= high; m++) if (pcs.has(m % 12)) notes.push(m);
    return { notes, rootPc };
  }

  // 화면 y(0=위, 1=아래)를 연주 영역 [top, bottom] 안의 높이 0(아래)~1(위)로
  function yToLevel(y, top, bottom) {
    return Math.max(0, Math.min(1, (bottom - y) / (bottom - top)));
  }

  // 높이(0~1) → 레인 번호. 경계를 hysteresis(레인 폭 비율)만큼 넘어야 옆 레인으로 바뀐다.
  class LaneQuantizer {
    constructor(hysteresis = 0.3) {
      this.hysteresis = hysteresis;
      this.index = null;
      this.count = 0;
    }

    reset() { this.index = null; }

    update(level, count) {
      if (count <= 0) return (this.index = null);
      if (count !== this.count) { this.index = null; this.count = count; }
      const pos = Math.max(0, Math.min(1, level)) * count;  // 0 ~ count
      const raw = Math.min(count - 1, Math.floor(pos));
      if (this.index !== null && this.index < count) {
        const center = this.index + 0.5;
        if (Math.abs(pos - center) <= 0.5 + this.hysteresis) return this.index;
      }
      return (this.index = raw);
    }
  }

  // 핀치 비율(엄지 끝-검지 끝 거리 / 손바닥 크기)이 on 미만이면 켜고, off 초과면 끈다.
  class PinchGate {
    constructor(on = 0.3, off = 0.45) {
      this.on = on;
      this.off = off;
      this.closed = false;
    }

    setThreshold(on, gap = 0.15) { this.on = on; this.off = on + gap; }

    update(ratio) {
      if (ratio == null) return this.closed;
      if (!this.closed && ratio < this.on) this.closed = true;
      else if (this.closed && ratio > this.off) this.closed = false;
      return this.closed;
    }
  }

  // 지수 이동 평균. alpha가 클수록 새 값을 빨리 따른다.
  class Smoother {
    constructor(alpha = 0.6) { this.alpha = alpha; this.value = null; }
    reset() { this.value = null; }
    update(v) {
      this.value = this.value === null ? v : this.value + this.alpha * (v - this.value);
      return this.value;
    }
  }

  // 손으로 연주할 때의 공통 값 (신스 화면과 게임 신스 모드가 같이 쓴다)
  const HAND = {
    PLAY_TOP: 0.1,       // 화면 y 중 연주에 쓰는 범위 (위아래 끝은 손이 잘 안 잡혀서 뺀다)
    PLAY_BOTTOM: 0.9,
    HAND_LOSS_MS: 200,   // 오른손이 이 시간 넘게 안 보이면 소리를 끈다
    STALE_MS: 400,       // 서버 pos가 이 시간 넘게 안 오면 손이 없는 것으로 본다
    LANE_HYSTERESIS: 0.3,
    Y_SMOOTH: 0.6,
  };

  const api = {
    HAND, NOTE_NAMES, SCALES, CHORD_QUALITIES, pitchClass, parseChord, noteName, midiToFreq,
    buildNotes, yToLevel, LaneQuantizer, PinchGate, Smoother,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SynthMapping = api;
})(typeof window !== "undefined" ? window : globalThis);
