// 에어 신스 사운드 엔진 (모노포닉, Web Audio).
//
// 신호 흐름:
//   osc A ┐
//   osc B ┼→ voiceMix → filter(저역통과, 엔벨로프) → amp(ADSR) → mix ─┬──────────────→ comp → master → 출력
//   sub   ┘      ↑ 비브라토 LFO → detune                              ├→ delay ⟲ feedback ┘
//                                                                     └→ reverb(convolver) ┘
//
// 오실레이터는 계속 돌고 amp 엔벨로프로 소리를 켜고 끈다. 손을 움직이면 setNote()로 음 높이만
// 미끄러지듯(glide) 바꾼다 → 테레민처럼 끊기지 않는 레가토. retrigger 프리셋(플럭)은 음마다 다시 튕긴다.

const SYNTH_PRESETS = {
  lead: {
    label: "리드",
    oscs: [{ type: "sawtooth", detune: -7, gain: 0.5 }, { type: "sawtooth", detune: 7, gain: 0.5 }],
    sub: 0.25, transpose: 0,
    attack: 0.01, decay: 0.25, sustain: 0.8, release: 0.25,
    cutoff: [350, 9000], q: 5, filterEnv: 0.35,
    glide: 0.06, vibrato: { rate: 5.5, depth: 14 }, retrigger: false,
    fx: { reverb: 0.25, delay: 0.25 },
  },
  pad: {
    label: "패드",
    oscs: [{ type: "sawtooth", detune: -14, gain: 0.4 }, { type: "sawtooth", detune: 14, gain: 0.4 },
           { type: "triangle", detune: 0, gain: 0.4 }],
    sub: 0, transpose: 0,
    attack: 0.45, decay: 0.8, sustain: 0.9, release: 1.4,
    cutoff: [250, 5000], q: 1.5, filterEnv: 0,
    glide: 0.18, vibrato: { rate: 4, depth: 6 }, retrigger: false,
    fx: { reverb: 0.6, delay: 0.15 },
  },
  bass: {
    label: "베이스",
    oscs: [{ type: "square", detune: 0, gain: 0.55 }, { type: "sawtooth", detune: 4, gain: 0.35 }],
    sub: 0.6, transpose: -12,
    attack: 0.005, decay: 0.3, sustain: 0.65, release: 0.12,
    cutoff: [120, 2600], q: 7, filterEnv: 0.5,
    glide: 0.04, vibrato: { rate: 5, depth: 0 }, retrigger: false,
    fx: { reverb: 0.05, delay: 0 },
  },
  pluck: {
    label: "플럭",
    oscs: [{ type: "square", detune: -5, gain: 0.45 }, { type: "sawtooth", detune: 5, gain: 0.45 }],
    sub: 0.2, transpose: 0,
    attack: 0.002, decay: 0.35, sustain: 0.08, release: 0.3,
    cutoff: [300, 7000], q: 4, filterEnv: 0.85,
    glide: 0, vibrato: { rate: 5, depth: 0 }, retrigger: true,
    fx: { reverb: 0.35, delay: 0.35 },
  },
};

const PEAK_LEVEL = 0.32;  // 음 하나의 최대 음량 (컴프레서 앞)

class AirSynth {
  constructor() {
    this.ctx = null;
    this.presetName = "lead";
    this.preset = SYNTH_PRESETS.lead;
    this.fx = { reverb: 0.25, delay: 0.25, delayTime: 0.33, volume: 0.8 };
    this.cutoff = 0.6;      // 필터 위치 0~1 (왼손 높이)
    this.midi = null;       // 지금 울리는 음 (게이트가 닫혀도 마지막 음 유지)
    this.gate = false;
    this.velocity = 0.8;
    this.oscs = [];
    this.onstate = null;
  }

  get ready() { return this.ctx !== null && this.ctx.state === "running"; }

  start() {
    if (this.ctx) return this.ctx.resume();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = this.ctx = new AC({ latencyHint: "interactive" });
    ctx.onstatechange = () => { if (this.onstate) this.onstate(ctx.state); };

    this.voiceMix = ctx.createGain();
    this.filter = ctx.createBiquadFilter();
    this.filter.type = "lowpass";
    this.amp = ctx.createGain();
    this.amp.gain.value = 0;
    const mix = ctx.createGain();
    this.voiceMix.connect(this.filter).connect(this.amp).connect(mix);

    // 비브라토: LFO(Hz) → depth(센트) → 각 오실레이터 detune
    this.lfo = ctx.createOscillator();
    this.lfo.frequency.value = 5;
    this.vibratoDepth = ctx.createGain();
    this.vibratoDepth.gain.value = 0;
    this.lfo.connect(this.vibratoDepth);
    this.lfo.start();

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 4;
    this.master = ctx.createGain();
    comp.connect(this.master).connect(ctx.destination);
    mix.connect(comp);

    this.delaySend = ctx.createGain();
    this.delayNode = ctx.createDelay(1.0);
    const feedback = ctx.createGain();
    feedback.gain.value = 0.38;
    const delayTone = ctx.createBiquadFilter();  // 반복음은 점점 어둡게
    delayTone.type = "lowpass";
    delayTone.frequency.value = 3500;
    mix.connect(this.delaySend).connect(this.delayNode).connect(comp);
    this.delayNode.connect(delayTone).connect(feedback).connect(this.delayNode);

    this.reverbSend = ctx.createGain();
    const convolver = ctx.createConvolver();
    convolver.buffer = this._impulse(3.0);
    mix.connect(this.reverbSend).connect(convolver).connect(comp);

    this.setPreset(this.presetName, false);
    Object.entries(this.fx).forEach(([k, v]) => this.setEffect(k, v));
    if (this.onstate) this.onstate(ctx.state);
    return ctx.resume();
  }

  // 프리셋을 바꾼다. applyFx=true면 프리셋의 리버브·딜레이 기본값도 적용하고 그 값을 반환한다.
  setPreset(name, applyFx = true) {
    this.presetName = name in SYNTH_PRESETS ? name : "lead";
    const p = this.preset = SYNTH_PRESETS[this.presetName];
    if (applyFx) Object.assign(this.fx, p.fx);
    if (!this.ctx) return this.fx;
    const now = this.ctx.currentTime;

    this.oscs.forEach(o => { o.osc.stop(now + 0.05); o.gain.gain.setTargetAtTime(0, now, 0.01); });
    const freq = this._freq(this.midi === null ? 60 : this.midi);
    this.oscs = p.oscs.map(def => this._osc(def.type, freq, def.detune, def.gain));
    if (p.sub > 0) {
      const sub = this._osc("sine", freq / 2, 0, p.sub);
      sub.isSub = true;
      this.oscs.push(sub);
    }
    this.filter.Q.value = p.q;
    this.lfo.frequency.value = p.vibrato.rate;
    this.vibratoDepth.gain.setTargetAtTime(p.vibrato.depth, now, 0.05);
    this._applyCutoff(0.03);
    if (applyFx) ["reverb", "delay"].forEach(k => this.setEffect(k, this.fx[k]));
    return this.fx;
  }

  setEffect(name, value) {
    this.fx[name] = value;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    switch (name) {
      case "reverb": this.reverbSend.gain.setTargetAtTime(value * 0.9, now, 0.02); break;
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

  // 필터 위치 0(어둡게)~1(밝게). 왼손 높이로 계속 바뀐다.
  setCutoff(value) {
    this.cutoff = Math.max(0, Math.min(1, value));
    if (this.ctx) this._applyCutoff(0.04);
  }

  noteOn(midi, velocity = 0.8) {
    if (!this.ready) return;
    this.velocity = velocity;
    const t = this.ctx.currentTime;
    this._setPitch(midi, 0);  // 새로 누를 때는 미끄러지지 않고 바로 그 음
    this.gate = true;
    this._envelope(t);
  }

  // 게이트가 열린 채 음만 바꾼다 (레가토 glide, retrigger 프리셋은 다시 튕김)
  setNote(midi) {
    if (!this.ready || midi === this.midi) return;
    this._setPitch(midi, this.preset.glide);
    if (this.gate && this.preset.retrigger) this._envelope(this.ctx.currentTime);
  }

  noteOff() {
    // ready(running)가 아니어도 끈다: 컨텍스트가 잠깐 멈춘 사이 놓치면 재개될 때 음이 계속 울린다
    if (!this.ctx || !this.gate) return;
    this.gate = false;
    const t = this.ctx.currentTime;
    this._hold(this.amp.gain, t);
    this.amp.gain.setTargetAtTime(0, t, this.preset.release / 3);
  }

  // 사용 가능한 경우 현재 값에서 멈추고 이후 예약을 지운다 (클릭 소리 방지)
  _hold(param, t) {
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
    else { const v = param.value; param.cancelScheduledValues(t); param.setValueAtTime(v, t); }
  }

  _envelope(t) {
    const p = this.preset;
    const peak = PEAK_LEVEL * (0.4 + 0.6 * this.velocity);
    const g = this.amp.gain;
    this._hold(g, t);
    g.linearRampToValueAtTime(peak, t + p.attack);
    g.setTargetAtTime(peak * p.sustain, t + p.attack, Math.max(0.01, p.decay / 3));

    // 필터 엔벨로프: 튕기는 순간 밝게 열렸다가 기본 위치로 닫힌다
    if (p.filterEnv > 0) {
      const base = this._cutoffHz(this.cutoff);
      const peakHz = Math.min(18000, base * Math.pow(2, 4 * p.filterEnv));
      const f = this.filter.frequency;
      this._hold(f, t);
      f.linearRampToValueAtTime(peakHz, t + Math.max(0.003, p.attack));
      f.setTargetAtTime(base, t + p.attack, Math.max(0.02, p.decay / 2.5));
    }
  }

  _setPitch(midi, glide) {
    this.midi = midi;
    const t = this.ctx.currentTime;
    const freq = this._freq(midi);
    this.oscs.forEach(o => {
      const target = o.isSub ? freq / 2 : freq;
      this._hold(o.osc.frequency, t);
      if (glide > 0) o.osc.frequency.setTargetAtTime(target, t, glide / 3);
      else o.osc.frequency.setValueAtTime(target, t);
    });
  }

  _freq(midi) { return 440 * Math.pow(2, (midi + this.preset.transpose - 69) / 12); }

  // 0~1 → 프리셋 범위 안의 주파수 (귀에 고르게 들리도록 지수 곡선)
  _cutoffHz(v) {
    const [lo, hi] = this.preset.cutoff;
    return lo * Math.pow(hi / lo, v);
  }

  _applyCutoff(timeConstant) {
    const t = this.ctx.currentTime;
    const f = this.filter.frequency;
    this._hold(f, t);
    f.setTargetAtTime(this._cutoffHz(this.cutoff), t, timeConstant);
  }

  _osc(type, freq, detune, level) {
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    osc.detune.value = detune;
    this.vibratoDepth.connect(osc.detune);
    const gain = this.ctx.createGain();
    gain.gain.value = level;
    osc.connect(gain).connect(this.voiceMix);
    osc.start();
    return { osc, gain, isSub: false };
  }

  _impulse(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
    }
    return buf;
  }
}

window.AirSynth = AirSynth;
window.SYNTH_PRESETS = SYNTH_PRESETS;
