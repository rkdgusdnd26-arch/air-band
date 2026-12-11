// Karplus-Strong 기반 기타 합성 + 스튜디오 이펙트 체인.
// 음(MIDI 번호)별 감쇠 파형을 미리 만들어 두고, 스트로크마다 줄 순서대로 짧은 시차를 두고 재생한다.
//
// 신호 흐름:
//   줄 소리 → tone(저역통과) → body(몸통 공진) → drive(입력 이득) → shaper(디스토션) → cab(스피커 대역)
//          → mix ─┬────────────────────────→ comp → master → 출력
//                 ├→ delaySend → delay ⟲ feedback → comp
//                 └→ reverbSend → convolver ─────→ comp

// 표준 튜닝 오픈 코드 보이싱 (6번 줄 → 1번 줄, null = 치지 않는 줄)
const CHORD_VOICINGS = {
  C:  [null, 48, 52, 55, 60, 64], // x32010
  D:  [null, null, 50, 57, 62, 66], // xx0232
  E:  [40, 47, 52, 56, 59, 64],   // 022100
  G:  [43, 47, 50, 55, 59, 67],   // 320003
  A:  [null, 45, 52, 57, 61, 64], // x02220
  Am: [null, 45, 52, 57, 60, 64], // x02210
  Dm: [null, null, 50, 57, 62, 65], // xx0231
  Em: [40, 47, 52, 55, 59, 64],   // 022000
  F:  [41, 48, 53, 57, 60, 65],   // 133211
  Bm: [null, 47, 54, 59, 62, 66], // x24432
};

// decay: 주기마다 곱하는 감쇠(클수록 길게 울림), bright: 튕길 때 고음 성분, drive: 기본 디스토션 양
const TONES = {
  acoustic:   { label: "어쿠스틱",  decay: 0.995, bright: 0.4, lowpass: 5000, body: 4,  drive: 0 },
  clean:      { label: "일렉 클린", decay: 0.998, bright: 0.7, lowpass: 7000, body: 0,  drive: 0 },
  distortion: { label: "디스토션",  decay: 0.998, bright: 0.8, lowpass: 7000, body: -2, drive: 0.6 },
};

const NOTE_SECONDS = 3.0;
const STRING_DAMP = 0.03;  // 같은 줄을 다시 칠 때 이전 울림을 줄이는 시간(초)

class GuitarSynth {
  constructor() {
    this.ctx = null;
    this.tone = "acoustic";
    this.buffers = new Map();
    this.muteBuffer = null;
    this.ringing = new Array(6).fill(null); // 줄별 현재 울리는 {src, gain}
    this.fx = { drive: 0, reverb: 0.2, delay: 0, delayTime: 0.3, volume: 0.8 };
    this.onstate = null; // (state) => void, "running"이 되면 소리가 난다
  }

  get ready() { return this.ctx !== null && this.ctx.state === "running"; }

  // 페이지 로드 때 바로 불러도 된다. 브라우저 자동 재생 정책상 사용자가 페이지와 상호작용하기 전에는
  // "suspended"로 만들어질 수 있고, 그 경우 클릭·키 입력 안에서 다시 부르면 소리가 켜진다.
  start() {
    if (this.ctx) return this.ctx.resume();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = this.ctx = new AC({ latencyHint: "interactive" });
    ctx.onstatechange = () => { if (this.onstate) this.onstate(ctx.state); };

    this.toneFilter = ctx.createBiquadFilter();
    this.toneFilter.type = "lowpass";
    this.body = ctx.createBiquadFilter();
    this.body.type = "peaking";
    this.body.frequency.value = 200;
    this.driveGain = ctx.createGain();
    this.shaper = ctx.createWaveShaper();
    this.shaper.oversample = "4x";
    this.cab = ctx.createBiquadFilter();
    this.cab.type = "lowpass";
    this.trim = ctx.createGain();
    const mix = ctx.createGain();
    this.toneFilter.connect(this.body).connect(this.driveGain).connect(this.shaper)
      .connect(this.cab).connect(this.trim).connect(mix);
    this.bus = this.toneFilter;

    const comp = ctx.createDynamicsCompressor();
    this.master = ctx.createGain();
    comp.connect(this.master).connect(ctx.destination);
    mix.connect(comp);

    this.delaySend = ctx.createGain();
    this.delayNode = ctx.createDelay(1.0);
    const feedback = ctx.createGain();
    feedback.gain.value = 0.35;
    mix.connect(this.delaySend).connect(this.delayNode).connect(comp);
    this.delayNode.connect(feedback).connect(this.delayNode);

    this.reverbSend = ctx.createGain();
    const convolver = ctx.createConvolver();
    convolver.buffer = this._impulse(2.2);
    mix.connect(this.reverbSend).connect(convolver).connect(comp);

    this.muteBuffer = this._mute();
    this.setTone(this.tone);
    Object.entries(this.fx).forEach(([k, v]) => this.setEffect(k, v));
    if (this.onstate) this.onstate(ctx.state);
    return ctx.resume();
  }

  // 음색 프리셋: 파형(감쇠·밝기)을 다시 만들고 필터와 기본 드라이브를 바꾼다. 적용된 drive 값을 반환.
  setTone(name) {
    const t = TONES[name] || TONES.acoustic;
    this.tone = name in TONES ? name : "acoustic";
    if (!this.ctx) return t.drive;
    this.buffers.clear();
    const notes = new Set();
    Object.values(CHORD_VOICINGS).forEach(v => v.forEach(m => m !== null && notes.add(m)));
    notes.forEach(m => this.buffers.set(m, this._pluck(m, t)));
    this.toneFilter.frequency.value = t.lowpass;
    this.body.gain.value = t.body;
    this.setEffect("drive", t.drive);
    return t.drive;
  }

  setEffect(name, value) {
    this.fx[name] = value;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    switch (name) {
      case "drive": {
        // 0이면 무왜곡. 커질수록 입력을 키우고 부드러운 클리핑 곡선을 강하게, 출력은 줄여 음량을 맞춘다.
        if (value <= 0.001) {
          this.shaper.curve = null;
          this.driveGain.gain.value = 1;
          this.cab.frequency.value = 20000;
          this.trim.gain.value = 1;
        } else {
          const k = value * 60;
          const curve = new Float32Array(1024);
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
          }
          this.shaper.curve = curve;
          this.driveGain.gain.value = 1 + value * 6;
          this.cab.frequency.value = 3800;  // 기타 앰프 스피커처럼 고역을 깎는다
          this.trim.gain.value = 0.5 / (1 + value);
        }
        break;
      }
      case "reverb": this.reverbSend.gain.setTargetAtTime(value * 0.8, now, 0.02); break;
      case "delay": this.delaySend.gain.setTargetAtTime(value * 0.6, now, 0.02); break;
      case "delayTime": this.delayNode.delayTime.setTargetAtTime(value, now, 0.05); break;
      case "volume": this.master.gain.setTargetAtTime(this.muted ? 0 : value, now, 0.02); break;
    }
  }

  // 음소거: 볼륨 설정값은 그대로 두고 출력만 0으로.
  // reason별로 따로 켜고 끈다 (user: 소리 스위치, stage: 다른 탭이 연주 중) — 하나라도 켜져 있으면 무음
  setMuted(muted, reason = "user") {
    this._mutes = this._mutes || new Set();
    if (muted) this._mutes.add(reason); else this._mutes.delete(reason);
    this.muted = this._mutes.size > 0;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.fx.volume, this.ctx.currentTime, 0.02);
  }

  _pluck(midi, tone) {
    const sr = this.ctx.sampleRate;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const period = Math.round(sr / freq);
    const len = Math.floor(sr * NOTE_SECONDS);
    const out = new Float32Array(len);
    // 초기 잡음: bright가 낮을수록 더 부드럽게(저역 통과) → 손가락으로 튕긴 느낌
    let prev = 0;
    for (let i = 0; i < period; i++) {
      prev = (1 - tone.bright) * prev + tone.bright * (Math.random() * 2 - 1);
      out[i] = prev;
    }
    for (let i = period; i < len; i++) {
      out[i] = tone.decay * 0.5 * (out[i - period] + out[Math.max(0, i - period - 1)]);
    }
    const fade = Math.floor(sr * 0.05);  // 끝부분 클릭 방지
    for (let i = 0; i < fade; i++) out[len - 1 - i] *= i / fade;
    const buf = this.ctx.createBuffer(1, len, sr);
    buf.copyToChannel(out, 0);
    return buf;
  }

  // 뮤트 스트로크: 줄을 손바닥으로 누른 채 긁는 "칙" 소리
  _mute() {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * 0.08);
    const out = new Float32Array(len);
    let prev = 0;
    for (let i = 0; i < len; i++) {
      prev = 0.8 * prev + 0.2 * (Math.random() * 2 - 1);
      out[i] = prev * Math.exp(-i / (sr * 0.015)) * 2.5;
    }
    const buf = this.ctx.createBuffer(1, len, sr);
    buf.copyToChannel(out, 0);
    return buf;
  }

  _impulse(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    return buf;
  }

  // chord: "C" 등 또는 null(뮤트), direction: "down" | "up", velocity: 0~1
  strum(chord, direction, velocity) {
    if (!this.ready) return;
    const t0 = this.ctx.currentTime + 0.005;
    const level = 0.3 + 0.7 * velocity;
    const voicing = CHORD_VOICINGS[chord];

    if (!voicing) {
      this._play(this.muteBuffer, t0, level, null);
      return;
    }
    // 다운: 6번 줄(저음) → 1번 줄, 업: 반대. 빠를수록 줄 사이 간격이 좁다.
    const strings = [0, 1, 2, 3, 4, 5].filter(s => voicing[s] !== null);
    if (direction === "up") strings.reverse();
    const gap = 0.008 + (1 - velocity) * 0.018;
    strings.forEach((s, i) => {
      // 업 스트로크는 고음 줄 위주로 가볍게 울린다
      const g = direction === "up" ? level * (0.55 + 0.1 * s) : level;
      this._play(this.buffers.get(voicing[s]), t0 + i * gap, g * 0.35, s);
    });
  }

  _play(buffer, when, level, string) {
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const gain = this.ctx.createGain();
    gain.gain.value = level;
    src.connect(gain).connect(this.bus);
    if (string !== null) {
      const prev = this.ringing[string];
      if (prev) {  // 실제 기타처럼 같은 줄을 다시 치면 이전 진동은 멈춘다
        prev.gain.gain.setTargetAtTime(0, when, STRING_DAMP / 3);
        prev.src.stop(when + STRING_DAMP * 2);
      }
      this.ringing[string] = { src, gain };
      src.onended = () => { if (this.ringing[string] && this.ringing[string].src === src) this.ringing[string] = null; };
    }
    src.start(when);
  }
}

window.GuitarSynth = GuitarSynth;
window.CHORD_VOICINGS = CHORD_VOICINGS;
window.GUITAR_TONES = TONES;
