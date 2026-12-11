// 게임 화면: 기타 모드(떨어지는 노트에 맞춰 스트로크)와 신스 모드(흘러오는 음 레인에 손을 대고 핀치로 유지).
// 시계는 지금 모드의 AudioContext.currentTime 하나만 쓴다 (메트로놈 소리, 노트 위치, 판정이 같은 시계를 공유).
(() => {
  const $ = id => document.getElementById(id);
  const { CHARTS, buildNotes, chartChords, Judge, medianOffset, SYNTH_CHARTS, buildMelody, HoldJudge } = ArcadeJudge;
  const M = window.SynthMapping;
  const guitar = new GuitarSynth();
  const air = new AirSynth();
  let synth = guitar;          // 지금 모드의 소리 엔진
  const SOUND_KEY = "airguitar.studio";
  const SYNTH_KEY = "airguitar.synth";
  const { PLAY_TOP, PLAY_BOTTOM, HAND_LOSS_MS, STALE_MS } = M.HAND;  // 신스 화면과 같은 값

  const SYNTH_LEAD = 3.0;      // 신스 노트가 오른쪽 끝에서 판정선까지 오는 시간(초)
  const LANE_COLORS = ["#4fd1e8", "#8f80ff", "#4cc38a", "#f5b942", "#ff5d8f", "#f08c4a", "#b48ef0"];
  const ARCADE_KEY = "airguitar.arcade";
  const LEAD = 2.0;            // 노트가 화면 위에서 판정선까지 내려오는 시간(초)
  const FEEDBACK_SEC = 0.6;
  const CALIB_BPM = 90;
  const CALIB_COUNT_IN = 4;
  const CALIB_BEATS = 8;
  const CHORD_COLORS = {
    C: "#f5b942", G: "#4cc38a", Am: "#5aa9e6", F: "#e5604d", Em: "#b48ef0",
    D: "#f08c4a", E: "#3fc1c9", A: "#e6d85a", Dm: "#7b8cde", Bm: "#d46aa3",
  };
  const ROOTS = { C: 36, D: 38, E: 40, F: 41, G: 43, A: 45, B: 47 }; // 베이스 루트음 (MIDI)
  const LABELS = { perfect: "PERFECT", good: "GOOD", miss: "MISS", wrong: "코드 틀림" };

  let config = null;   // 서버 판정 설정 (코드 배정)
  let ws = null;
  let chart = CHARTS[0];
  let game = null;     // 진행 중 또는 끝난 게임
  let calib = null;    // 진행 중 지연 보정
  let feedback = null; // {text, sub, cls, at}
  let keyChord = null; // 키보드 테스트용 현재 코드
  let myChord = null;  // 서버가 인식한 내 왼손 코드
  let myFingers = null;
  let hands = null;    // {fret, strum}: 운지 손(화면 왼쪽)·스트로크 손이 카메라에 보이는지
  let paused = false;  // 영상을 끄면 카메라 연주도 멈춘다 (게임 중지, 시작 불가)
  let away = false;    // 다른 연주 탭(기타·신스)이 연주를 가져가면 이 탭은 쉰다
  const idle = () => paused || away;
  const store = loadStore();
  const isSynth = () => store.mode === "synth";
  const chartsOf = () => (isSynth() ? SYNTH_CHARTS : CHARTS);
  const bestKey = c => (isSynth() ? "synth:" : "") + c.id;
  chart = chartsOf()[0];

  // 신스 모드 입력 상태
  const synthSettings = { gate: "pinch", pinch: 0.3 };
  const quantizer = new M.LaneQuantizer(M.HAND.LANE_HYSTERESIS);
  const pinchGate = new M.PinchGate();
  const ySmooth = new M.Smoother(M.HAND.Y_SMOOTH);
  const mouse = { active: false, down: false, y: 0 };
  let posStrum = null, lastPosAt = 0, lastHandAt = 0;
  let cursorY = null;  // 오른손 높이 (화면 비율)
  let lane = null;     // 지금 가리키는 레인
  let gateOpen = false;

  // ---- 저장 (이 브라우저) ----
  function loadStore() {
    const base = { offset: 0.12, best: {}, mode: "guitar" };
    try { return Object.assign(base, JSON.parse(localStorage.getItem(ARCADE_KEY))); }
    catch (e) { return base; }
  }
  function saveStore() {
    try { localStorage.setItem(ARCADE_KEY, JSON.stringify(store)); } catch (e) { /* 저장 불가 환경 */ }
  }
  function applySavedSound() {
    try {
      const saved = JSON.parse(localStorage.getItem(SOUND_KEY)) || {};
      if (saved.tone in GUITAR_TONES) guitar.tone = saved.tone;
      Object.assign(guitar.fx, saved.fx || {});
    } catch (e) { /* 기본값 사용 */ }
    // 신스 음색·핀치 기준은 신스 화면 설정을 그대로 쓴다
    try {
      const s = JSON.parse(localStorage.getItem(SYNTH_KEY)) || {};
      if (s.preset in SYNTH_PRESETS) { air.presetName = s.preset; air.preset = SYNTH_PRESETS[s.preset]; }
      Object.assign(air.fx, s.fx || {});
      if (typeof s.cutoff === "number") air.cutoff = s.cutoff;
      if (s.gate) synthSettings.gate = s.gate;
      if (typeof s.pinch === "number") synthSettings.pinch = s.pinch;
    } catch (e) { /* 기본값 사용 */ }
    pinchGate.setThreshold(synthSettings.pinch);
  }

  // ---- 소리: 메트로놈, 베이스 ----
  function click(when, accent) {
    const ctx = synth.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = accent ? 1500 : 1000;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(accent ? 0.35 : 0.2, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
    osc.connect(g).connect(synth.master);  // 볼륨·소리 스위치를 따르도록
    osc.start(when);
    osc.stop(when + 0.07);
  }

  function bass(when, chord, dur) {
    const root = ROOTS[chord[0]];
    if (root === undefined) return;
    const ctx = synth.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.value = 440 * Math.pow(2, (root - 69) / 12);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(0.22, when + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    osc.connect(g).connect(synth.master);  // 볼륨·소리 스위치를 따르도록
    osc.start(when);
    osc.stop(when + dur + 0.05);
  }

  // ---- 시간 ----
  // 화면용: 스피커에서 소리가 나는 시점에 노트가 판정선에 닿도록 출력 지연을 뺀다
  function visualTime(g, now) {
    return now - g.startAt - (synth.ctx.outputLatency || synth.ctx.baseLatency || 0);
  }
  // 판정용: 이벤트 도착 시각에서 보정값(카메라+추론+네트워크+출력 지연 합)을 뺀다
  function judgeTime(g, now) {
    return now - g.startAt - store.offset;
  }

  // ---- 코드 배정 ----
  function fingersOf(chord) {
    if (!config) return "?";
    const hit = Object.entries(config.chords).find(([, c]) => c === chord);
    return hit ? hit[0] : "?";
  }

  function missingChords(c) {
    if (!config) return chartChords(c);
    const assigned = Object.values(config.chords);
    return chartChords(c).filter(ch => !assigned.includes(ch));
  }

  function sendConfig(partial) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(Object.assign({ type: "config" }, partial)));
  }

  function applyChartMapping(c) {
    const mapping = {};
    chartChords(c).forEach((ch, i) => { mapping[i + 1] = ch; });
    sendConfig({ chords: mapping });
  }

  // ---- 게임 진행 ----
  function startGame() {
    if (!synth.ready || calib || idle()) return;
    let built, judge;
    if (isSynth()) {
      built = buildMelody(chart);
      built.lanes = lanesOf(chart);
      judge = new HoldJudge(built.notes);
    } else {
      if (missingChords(chart).length) applyChartMapping(chart);
      built = buildNotes(chart);
      judge = new Judge(built.notes);
    }
    game = Object.assign(built, {
      chart, mode: store.mode, judge, startAt: synth.ctx.currentTime + 0.4,
      nextBeat: 0, totalBeats: built.countIn + built.bars * 4, finished: false,
    });
    feedback = null;
    $("result").hidden = true;
    renderControls();
  }

  function stopGame() {
    game = null;
    renderControls();
  }

  function finishGame() {
    const j = game.judge;
    game.finished = true;
    const prev = store.best[bestKey(game.chart)] || 0;
    const isBest = j.score > prev;
    if (isBest) { store.best[bestKey(game.chart)] = j.score; saveStore(); }
    $("r-rank").textContent = j.rank;
    $("r-rank").dataset.rank = j.rank;
    $("r-title").textContent = game.chart.title;
    $("r-score").textContent = j.score.toLocaleString();
    $("r-best").hidden = !isBest;
    $("r-acc").textContent = (j.accuracy * 100).toFixed(1) + "%";
    $("r-combo").textContent = j.maxCombo;
    $("r-counts").textContent = `Perfect ${j.counts.perfect} · Good ${j.counts.good} · Miss ${j.counts.miss}` +
                                (game.mode === "synth" ? "" : ` · 코드 틀림 ${j.counts.wrong}`);
    $("result").hidden = false;
    renderCharts();
    renderControls();
  }

  function schedule(now) {
    const g = game;
    while (g.nextBeat < g.totalBeats && g.startAt + g.nextBeat * g.beat < now + 0.2) {
      const when = g.startAt + g.nextBeat * g.beat;
      click(when, g.nextBeat % 4 === 0);
      const sinceIntro = g.nextBeat - g.countIn;
      if (sinceIntro >= 0 && sinceIntro % 4 === 0) bass(when, g.barChords[sinceIntro / 4], g.beat * 3.5);
      g.nextBeat++;
    }
  }

  function onStrum(chord, direction, velocity) {
    synth.strum(chord, direction, velocity);
    const now = synth.ctx ? synth.ctx.currentTime : 0;
    if (calib) {
      calib.strums.push(now - calib.startAt);
      return;
    }
    if (!game || game.finished) return;
    const res = game.judge.strum(judgeTime(game, now), chord, direction);
    if (!res) return;
    const ms = Math.round(res.delta * 1000);
    const sub = res.result === "wrong" ? `${res.note.chord} 필요 (손가락 ${fingersOf(res.note.chord)})`
                                       : (Math.abs(ms) < 15 ? "정확" : ms > 0 ? `${ms} ms 늦음` : `${-ms} ms 빠름`);
    feedback = { text: LABELS[res.result], sub, cls: res.result, at: now };
  }

  // ---- 신스 모드: 손 → 레인·소리 ----
  function lanesOf(c) {
    return M.buildNotes({ mode: "scale", key: c.key, scale: c.scale, octave: c.octave, octaves: c.octaves }).notes;
  }

  function synthInput(nowMs) {
    const lanes = game && game.lanes ? game.lanes : lanesOf(chart);
    let hand = null, want = false;
    if (idle()) hand = null;  // 쉬는 중: 어떤 입력도 받지 않는다
    else if (mouse.active) hand = { y: mouse.y, pinch: mouse.down ? 0.05 : 1 };
    else if (posStrum && nowMs - lastPosAt < STALE_MS) hand = posStrum;

    if (hand) {
      lastHandAt = nowMs;
      cursorY = ySmooth.update(hand.y);
      lane = quantizer.update(M.yToLevel(cursorY, PLAY_TOP, PLAY_BOTTOM), lanes.length);
      if (mouse.active) want = mouse.down;
      else if (synthSettings.gate === "pinch") want = pinchGate.update(hand.pinch);
      else want = true;
    } else if (nowMs - lastHandAt > HAND_LOSS_MS) {
      cursorY = null;
      lane = null;
      ySmooth.reset();
      quantizer.reset();
      pinchGate.closed = false;
    } else {
      want = gateOpen;  // 한두 프레임 놓침은 무시
    }

    const midi = lane !== null ? lanes[lane] : null;
    if (want && midi != null && air.ready && !idle()) {
      if (!air.gate) { air.noteOn(midi, 0.85); onGateOpen(); }
      else if (midi !== air.midi) air.setNote(midi);
      gateOpen = true;
    } else {
      if (air.gate) air.noteOff();
      gateOpen = false;
    }
  }

  // 핀치로 소리를 낸 순간: 지연 보정에서는 스트로크 대신 이것을 박자 입력으로 쓴다
  function onGateOpen() {
    if (calib) calib.strums.push(air.ctx.currentTime - calib.startAt);
  }

  // ---- 지연 보정 ----
  function startCalibration() {
    if (!synth.ready || (game && !game.finished) || idle()) return;
    const beat = 60 / CALIB_BPM;
    const startAt = synth.ctx.currentTime + 0.4;
    const total = CALIB_COUNT_IN + CALIB_BEATS;
    for (let i = 0; i < total; i++) click(startAt + i * beat, i % 4 === 0);
    calib = {
      startAt, beat, total, strums: [],
      beatTimes: Array.from({ length: CALIB_BEATS }, (_, i) => (CALIB_COUNT_IN + i) * beat),
    };
    $("calib-msg").textContent = `4박을 들은 뒤, 이어지는 8박에 맞춰 ${isSynth() ? "핀치하세요" : "스트로크하세요"}.`;
    renderControls();
  }

  function finishCalibration() {
    const r = medianOffset(calib.strums, calib.beatTimes, calib.beat);
    if (r && r.samples >= 4) {
      store.offset = Math.max(0, Math.min(0.5, r.offset));
      saveStore();
      $("calib-msg").textContent = `보정 완료: ${Math.round(store.offset * 1000)} ms (${isSynth() ? "핀치" : "스트로크"} ${r.samples}회 기준)`;
    } else {
      $("calib-msg").textContent = `입력이 부족해 보정하지 못했어요. 박자에 맞춰 4번 이상 ${isSynth() ? "핀치해" : "쳐"} 주세요.`;
    }
    calib = null;
    renderOffset();
    renderControls();
  }

  // ---- 그리기 ----
  const canvas = $("stage");
  const ctx2d = canvas.getContext("2d");

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener("resize", resize);

  function roundRect(x, y, w, h, r) {
    ctx2d.beginPath();
    ctx2d.moveTo(x + r, y);
    ctx2d.arcTo(x + w, y, x + w, y + h, r);
    ctx2d.arcTo(x + w, y + h, x, y + h, r);
    ctx2d.arcTo(x, y + h, x, y, r);
    ctx2d.arcTo(x, y, x + w, y, r);
    ctx2d.closePath();
  }

  function drawGuitar(now) {
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const hitY = H - 90, topY = 20;
    const pps = (hitY - topY) / LEAD;
    // 레인은 가운데만 좁게: 양옆(운지 손, 스트로크 손)의 카메라 영상이 가려지지 않도록
    const laneX = W * 0.3, laneW = W * 0.4;
    ctx2d.clearRect(0, 0, W, H);
    ctx2d.shadowColor = "rgba(0, 0, 0, .85)";  // 카메라 영상 위에서도 글자가 읽히도록
    ctx2d.shadowBlur = 6;

    ctx2d.fillStyle = "rgba(17, 19, 23, .6)";
    ctx2d.fillRect(laneX, 0, laneW, H);

    if (game) {
      const vt = visualTime(game, now);
      // 박/마디 선과 마디 코드
      const firstBeat = Math.max(0, Math.floor(vt / game.beat));
      for (let k = firstBeat; k * game.beat < vt + LEAD + game.beat; k++) {
        const y = hitY - (k * game.beat - vt) * pps;
        if (y < topY - 10 || y > H) continue;
        const bar = (k - game.countIn) / 4;
        const isBar = Number.isInteger(bar) && bar >= 0 && bar < game.bars;
        ctx2d.strokeStyle = isBar ? "rgba(255,255,255,.25)" : "rgba(255,255,255,.07)";
        ctx2d.lineWidth = isBar ? 2 : 1;
        ctx2d.beginPath(); ctx2d.moveTo(laneX, y); ctx2d.lineTo(laneX + laneW, y); ctx2d.stroke();
        if (isBar) {
          const chord = game.barChords[bar];
          ctx2d.fillStyle = CHORD_COLORS[chord] || "#ccc";
          ctx2d.font = "600 15px system-ui, sans-serif";
          ctx2d.textAlign = "right";
          ctx2d.fillText(`${chord}  ✋${fingersOf(chord)}`, laneX - 10, y + 5);
        }
      }

      // 노트
      for (const n of game.notes) {
        const dt = n.t - vt;
        if (dt > LEAD + 0.2) break;
        if (dt < -0.6) continue;
        const y = hitY - dt * pps;
        const hit = n.result === "perfect" || n.result === "good";
        if (hit && dt < -0.25) continue;
        const color = CHORD_COLORS[n.chord] || "#ccc";
        const w = laneW * 0.85, h = 30, x = laneX + (laneW - w) / 2;
        ctx2d.globalAlpha = n.result === "miss" || n.result === "wrong" ? 0.25 : hit ? Math.max(0, 1 + dt * 4) : 1;
        ctx2d.fillStyle = color;
        roundRect(x, y - h / 2, w, h, 8);
        ctx2d.fill();
        ctx2d.fillStyle = "#111";
        ctx2d.font = "700 16px system-ui, sans-serif";
        ctx2d.textAlign = "center";
        ctx2d.fillText(`${n.dir === "down" ? "↓" : "↑"}  ${n.chord}  ✋${fingersOf(n.chord)}`, x + w / 2, y + 6);
        ctx2d.globalAlpha = 1;
      }

      drawCountIn(vt, W / 2, H * 0.42);
    } else if (calib) {
      drawCalib(now, W / 2, H * 0.42, "#f5b942", "스트로크");
    } else {
      drawIdleHint(W / 2, H * 0.42);
    }

    // 판정선
    ctx2d.strokeStyle = "#e8e6e3";
    ctx2d.lineWidth = 3;
    ctx2d.beginPath(); ctx2d.moveTo(laneX - 6, hitY); ctx2d.lineTo(laneX + laneW + 6, hitY); ctx2d.stroke();

    drawFingerHud(W, game && !game.finished ? upcoming(game) : null);

    drawFeedback(now, W / 2, hitY - 60, hitY - 36);
  }

  // ---- 두 모드 공용 그리기 ----
  function drawCountIn(vt, x, y) {
    if (!(vt < game.countIn * game.beat && vt > -0.4)) return;
    const left = game.countIn - Math.floor(Math.max(0, vt) / game.beat);
    ctx2d.fillStyle = "rgba(255,255,255,.85)";
    ctx2d.font = "700 72px system-ui, sans-serif";
    ctx2d.textAlign = "center";
    ctx2d.fillText(String(left), x, y);
  }

  // 지연 보정: 박마다 깜빡이는 원 + 진행 표시. verb: "스트로크" / "핀치"
  function drawCalib(now, x, y, color, verb) {
    const t = now - calib.startAt;
    const k = Math.floor(t / calib.beat);
    const measuring = k >= CALIB_COUNT_IN;
    ctx2d.fillStyle = measuring ? color : "#8b9099";
    ctx2d.globalAlpha = t >= 0 && k < calib.total ? Math.max(0.15, 1 - (t / calib.beat - k) * 1.5) : 0.15;
    ctx2d.beginPath(); ctx2d.arc(x, y, 60, 0, Math.PI * 2); ctx2d.fill();
    ctx2d.globalAlpha = 1;
    ctx2d.fillStyle = "#e8e6e3";
    ctx2d.font = "600 18px system-ui, sans-serif";
    ctx2d.textAlign = "center";
    ctx2d.fillText(measuring ? `${verb}! (${Math.min(k - CALIB_COUNT_IN + 1, CALIB_BEATS)}/${CALIB_BEATS})` : "듣기…", x, y + 100);
  }

  function drawIdleHint(x, y) {
    ctx2d.fillStyle = "#c4c7cf";
    ctx2d.font = "16px system-ui, sans-serif";
    ctx2d.textAlign = "center";
    ctx2d.fillText(synth.ready ? "곡을 고르고 시작을 누르세요" : "먼저 소리를 켜 주세요", x, y);
  }

  // 판정 글자(y)와 보조 설명(subY): 잠깐 떠올랐다 사라진다
  function drawFeedback(now, x, y, subY) {
    if (!feedback || now - feedback.at >= FEEDBACK_SEC) return;
    const a = 1 - (now - feedback.at) / FEEDBACK_SEC;
    ctx2d.globalAlpha = a;
    ctx2d.fillStyle = { perfect: "#f5b942", good: "#4cc38a", miss: "#8b9099", wrong: "#e5604d" }[feedback.cls];
    ctx2d.font = "800 32px system-ui, sans-serif";
    ctx2d.textAlign = "center";
    ctx2d.fillText(feedback.text, x, y - (1 - a) * 10);
    ctx2d.font = "14px system-ui, sans-serif";
    ctx2d.fillText(feedback.sub, x, subY);
    ctx2d.globalAlpha = 1;
  }

  function draw(now) {
    if (isSynth()) drawSynth(now);
    else drawGuitar(now);
  }

  // 신스 모드 무대: 가로 레인(아래가 낮은 음). 오른손으로 연주하므로 판정선은 오른쪽, 노트는 왼쪽에서 흘러온다
  function drawSynth(now) {
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const top = PLAY_TOP * H, bot = PLAY_BOTTOM * H;
    const lanes = game && game.lanes ? game.lanes : lanesOf(chart);
    const n = lanes.length, laneH = (bot - top) / n;
    const laneMid = i => bot - (i + 0.5) * laneH;
    const hitX = W - Math.max(90, W * 0.2);
    const pps = (hitX - 16) / SYNTH_LEAD;
    const xAt = (t, vt) => hitX - (t - vt) * pps;  // 시각 t가 화면에서 놓이는 x (미래일수록 왼쪽)
    const heard = midi => midi + air.preset.transpose;
    const rootPc = M.NOTE_NAMES.indexOf(chart.key);

    ctx2d.clearRect(0, 0, W, H);
    ctx2d.shadowColor = "rgba(0, 0, 0, .85)";
    ctx2d.shadowBlur = 6;
    ctx2d.textBaseline = "middle";

    // 레인 배경과 음 이름
    for (let i = 0; i < n; i++) {
      const y0 = bot - (i + 1) * laneH;
      const isRoot = ((lanes[i] % 12) + 12) % 12 === rootPc;
      let fill = i % 2 ? "rgba(17, 19, 23, .55)" : "rgba(17, 19, 23, .4)";
      if (i === lane) fill = gateOpen ? "rgba(79, 209, 232, .28)" : "rgba(79, 209, 232, .12)";
      ctx2d.fillStyle = fill;
      ctx2d.fillRect(0, y0, W, laneH);
      ctx2d.fillStyle = "rgba(255, 255, 255, .06)";
      ctx2d.fillRect(0, y0, W, 1);
      ctx2d.textAlign = "right";
      ctx2d.font = `${isRoot || i === lane ? 700 : 500} 13px system-ui, sans-serif`;
      ctx2d.fillStyle = i === lane ? "#bff3fb" : isRoot ? "#c9c0ff" : "rgba(232, 230, 227, .6)";
      ctx2d.fillText(M.noteName(heard(lanes[i])), W - 12, laneMid(i));
    }

    if (game) {
      const vt = visualTime(game, now);
      // 박/마디 세로선
      const firstBeat = Math.max(0, Math.floor(vt / game.beat));
      for (let k = firstBeat; k * game.beat < vt + SYNTH_LEAD + game.beat; k++) {
        const x = xAt(k * game.beat, vt);
        if (x > hitX || x < 0) continue;
        const bar = (k - game.countIn) / 4;
        const isBar = Number.isInteger(bar) && bar >= 0 && bar < game.bars;
        ctx2d.fillStyle = isBar ? "rgba(255,255,255,.2)" : "rgba(255,255,255,.06)";
        ctx2d.fillRect(x, top, isBar ? 2 : 1, bot - top);
      }

      // 노트 막대
      const h = Math.min(34, laneH * 0.62);
      for (const nt of game.notes) {
        const x1 = xAt(nt.t, vt);  // 머리 (시작, 오른쪽 끝)
        if (x1 < -10) break;
        const x0 = xAt(nt.t + nt.dur, vt) + Math.min(10, nt.dur * pps * 0.15);  // 꼬리 (끝, 왼쪽 끝)
        if (x0 > W + 10) continue;
        const done = nt.result === "perfect" || nt.result === "good";
        ctx2d.globalAlpha = nt.result === "miss" ? 0.25 : done ? Math.max(0, 1 - (vt - nt.t - nt.dur) * 3) : 1;
        if (ctx2d.globalAlpha <= 0) { ctx2d.globalAlpha = 1; continue; }
        ctx2d.fillStyle = LANE_COLORS[nt.lane % LANE_COLORS.length];
        roundRect(x0, laneMid(nt.lane) - h / 2, Math.max(8, x1 - x0), h, h / 2);
        ctx2d.fill();
        if (nt.live) {
          ctx2d.strokeStyle = "#fff";
          ctx2d.lineWidth = 3;
          ctx2d.stroke();
        }
        if (x1 - x0 > 44) {
          ctx2d.fillStyle = "#111";
          ctx2d.font = "700 13px system-ui, sans-serif";
          ctx2d.textAlign = "right";
          ctx2d.fillText(M.noteName(heard(lanes[nt.lane])), Math.min(x1, hitX) - 10, laneMid(nt.lane) + 1);
        }
        ctx2d.globalAlpha = 1;
      }

      drawCountIn(vt, hitX / 2, H * 0.45);
    } else if (calib) {
      drawCalib(now, W / 2, H * 0.42, "#ff5d8f", "핀치");
    } else {
      drawIdleHint(hitX / 2, H * 0.06);
    }

    // 판정선과 내 손
    ctx2d.fillStyle = "#e8e6e3";
    ctx2d.fillRect(hitX - 1.5, top - 6, 3, bot - top + 12);
    if (cursorY !== null) {
      const cy = cursorY * H;
      if (gateOpen) {
        const glow = ctx2d.createRadialGradient(hitX, cy, 0, hitX, cy, 40);
        glow.addColorStop(0, "rgba(79, 209, 232, .6)");
        glow.addColorStop(1, "rgba(79, 209, 232, 0)");
        ctx2d.fillStyle = glow;
        ctx2d.beginPath(); ctx2d.arc(hitX, cy, 40, 0, Math.PI * 2); ctx2d.fill();
      }
      ctx2d.fillStyle = gateOpen ? "#4fd1e8" : "rgba(232, 230, 227, .9)";
      ctx2d.beginPath(); ctx2d.arc(hitX, cy, 10, 0, Math.PI * 2); ctx2d.fill();
    }

    drawFeedback(now, hitX / 2, top / 2 + 4, bot + (H - bot) / 2);

    // 오른손이 카메라에서 빠지면 경고
    if (!mouse.active && hands && !hands.strum) {
      const text = "⚠ 오른손이 카메라에 안 보여요";
      ctx2d.font = "700 15px system-ui, sans-serif";
      const tw = ctx2d.measureText(text).width + 28;
      ctx2d.fillStyle = "rgba(229, 96, 77, .92)";
      roundRect(12, H - 46, tw, 32, 16);
      ctx2d.fill();
      ctx2d.fillStyle = "#fff";
      ctx2d.textAlign = "center";
      ctx2d.fillText(text, 12 + tw / 2, H - 30);
    }
    ctx2d.textBaseline = "alphabetic";
  }

  // 아직 판정되지 않은 첫 노트의 코드(지금 칠 코드)와, 그 뒤 처음으로 바뀌는 코드
  function upcoming(g) {
    const i = g.notes.findIndex(n => !n.result);
    if (i < 0) return null;
    const now = g.notes[i].chord;
    const next = g.notes.slice(i).find(n => n.chord !== now);
    return { now, next: next ? next.chord : null };
  }

  function hudBox(x, y, w, h, title, chord, fingers, border) {
    ctx2d.fillStyle = "rgba(17, 19, 23, .75)";
    roundRect(x, y, w, h, 10);
    ctx2d.fill();
    ctx2d.strokeStyle = border;
    ctx2d.lineWidth = 2;
    ctx2d.stroke();
    ctx2d.textAlign = "left";
    ctx2d.fillStyle = "#8b9099";
    ctx2d.font = "12px system-ui, sans-serif";
    ctx2d.fillText(title, x + 12, y + 18);
    ctx2d.fillStyle = chord ? (CHORD_COLORS[chord] || "#e8e6e3") : "#8b9099";
    ctx2d.font = "800 30px system-ui, sans-serif";
    ctx2d.fillText(chord || "Mute", x + 12, y + 54);
    ctx2d.fillStyle = "#e8e6e3";
    ctx2d.font = "700 26px system-ui, sans-serif";
    ctx2d.textAlign = "right";
    ctx2d.fillText(fingers === null || fingers === undefined ? "✋ -" : `✋ ${fingers}`, x + w - 12, y + 54);
  }

  // 화면 상단: 칠 코드(필요한 손가락 수)와 지금 인식된 내 손을 나란히 계속 보여준다
  function drawFingerHud(W, need) {
    const w = Math.min(170, W * 0.26), h = 68, y = 12;
    const mine = myChord === undefined ? null : myChord;
    let border = "#2a2e36";
    if (need) border = mine === need.now ? "#4cc38a" : "#e5604d";
    if (need) {
      hudBox(12, y, w, h, "칠 코드", need.now, fingersOf(need.now), "#f5b942");
      if (need.next) {
        ctx2d.textAlign = "left";
        ctx2d.fillStyle = "#e8e6e3";
        ctx2d.font = "13px system-ui, sans-serif";
        ctx2d.fillText(`다음 → ${need.next} ✋${fingersOf(need.next)}`, 16, y + h + 20);
      }
    }
    hudBox(W - w - 12, y, w, h, need ? (mine === need.now ? "내 손 · 일치" : "내 손 · 바꾸세요") : "내 손",
           mine, myFingers, border);

    // 손이 카메라에서 빠지면 크게 경고: 코드 손이 안 보이면 코드가 바뀌지 않고, 스트로크 손이 안 보이면 소리가 안 난다
    const missing = [];
    if (hands && !hands.fret) missing.push("왼손(코드)");
    if (hands && !hands.strum) missing.push("오른손(스트로크)");
    if (missing.length) {
      const text = `⚠ ${missing.join(" · ")}이 카메라에 안 보여요`;
      ctx2d.font = "700 16px system-ui, sans-serif";
      const tw = ctx2d.measureText(text).width + 28;
      ctx2d.fillStyle = "rgba(229, 96, 77, .92)";
      roundRect((W - tw) / 2, y + h + 32, tw, 34, 17);
      ctx2d.fill();
      ctx2d.fillStyle = "#fff";
      ctx2d.textAlign = "center";
      ctx2d.fillText(text, W / 2, y + h + 54);
    }
  }

  // ---- 사이드 패널 ----
  function renderCharts() {
    const el = $("charts");
    el.innerHTML = "";
    chartsOf().forEach(c => {
      const b = document.createElement("button");
      b.className = "chart" + (c === chart ? " active" : "");
      const best = store.best[bestKey(c)];
      b.innerHTML = `<span class="c-title"></span><span class="c-meta"></span>`;
      b.querySelector(".c-title").textContent = c.title;
      const what = isSynth() ? `${c.key} ${M.SCALES[c.scale].label}` : chartChords(c).join(" ");
      b.querySelector(".c-meta").textContent =
        `${c.level} · ${c.bpm} BPM · ${what}` + (best ? ` · 최고 ${best.toLocaleString()}` : "");
      b.disabled = !!(game && !game.finished) || !!calib;
      b.addEventListener("click", () => { chart = c; renderCharts(); renderGuide(); });
      el.appendChild(b);
    });
  }

  function renderGuide() {
    if (isSynth()) {
      $("guide").textContent = `음 ${lanesOf(chart).length}개 · 오른손 높이로 음을 고르고, ` +
        (synthSettings.gate === "pinch" ? "엄지·검지를 모아 노트 길이만큼 유지" : "손을 올린 동안 소리");
      $("guide-warn").hidden = true;
      return;
    }
    const missing = missingChords(chart);
    $("guide").textContent = chartChords(chart).map(ch => `${ch} = 손가락 ${fingersOf(ch)}`).join(" · ");
    $("guide-warn").hidden = !missing.length;
    $("guide-warn").textContent = missing.length
      ? `배정에 없는 코드 ${missing.join(", ")} — 시작하면 이 곡에 맞게 바꿉니다 (모든 접속자 적용)`
      : "";
  }

  function renderOffset() {
    $("offset").value = store.offset;
    $("offset-v").textContent = Math.round(store.offset * 1000) + " ms";
  }

  function renderControls() {
    const playing = !!(game && !game.finished);
    $("start").disabled = !synth.ready || playing || !!calib || idle();
    $("stop").disabled = !playing;
    $("calibrate").disabled = !synth.ready || playing || !!calib || idle();
    document.querySelectorAll("#mode-seg > button").forEach(b => {
      b.classList.toggle("active", b.dataset.mode === store.mode);
      b.setAttribute("aria-pressed", String(b.dataset.mode === store.mode));
      b.disabled = playing || !!calib;
    });
    $("kbd-hint").innerHTML = isSynth()
      ? "마우스: 무대에서 누른 채 위아래"
      : "<kbd>0</kbd>–<kbd>5</kbd> 코드 <kbd>↓</kbd><kbd>↑</kbd> 스트로크";
    renderCharts();
  }

  // 모드 전환: 소리 엔진, 곡 목록, 손 위치 구독을 바꾼다
  function setMode(mode) {
    if (mode === store.mode || (game && !game.finished) || calib) return;
    store.mode = mode;
    saveStore();
    synth = isSynth() ? air : guitar;
    chart = chartsOf()[0];
    game = null;
    feedback = null;
    $("result").hidden = true;
    if (air.gate) air.noteOff();
    gateOpen = false;
    quantizer.reset();
    subscribe();
    renderGuide();
    renderControls();
  }

  function renderHud() {
    const j = game && game.judge;
    $("h-score").textContent = j ? j.score.toLocaleString() : "0";
    $("h-combo").textContent = j ? j.combo : "0";
    $("h-acc").textContent = j && j.judged ? (j.accuracy * 100).toFixed(1) + "%" : "-";
    $("h-counts").textContent = j ? `P ${j.counts.perfect} · G ${j.counts.good} · M ${j.counts.miss}` +
                                    (game.mode === "synth" ? "" : ` · X ${j.counts.wrong}`) : "";
  }

  // ---- 메인 루프 ----
  function frame() {
    requestAnimationFrame(frame);
    const now = synth.ctx ? synth.ctx.currentTime : 0;
    if (isSynth()) synthInput(performance.now());
    if (game && !game.finished) {
      schedule(now);
      if (game.mode === "synth") {
        for (const r of game.judge.update(judgeTime(game, now), gateOpen ? lane : null)) {
          const name = M.noteName(game.lanes[r.note.lane] + air.preset.transpose);
          feedback = { text: LABELS[r.result], sub: `${name} · ${Math.round(r.ratio * 100)}% 유지`, cls: r.result, at: now };
        }
      } else {
        for (const n of game.judge.expire(judgeTime(game, now))) {
          feedback = { text: LABELS.miss, sub: `${n.dir === "down" ? "↓" : "↑"} ${n.chord}`, cls: "miss", at: now };
        }
      }
      if (judgeTime(game, now) > game.endT) finishGame();
    }
    if (calib && now - calib.startAt > calib.total * calib.beat + 0.4) finishCalibration();
    draw(now);
    renderHud();
  }

  // ---- 서버 연결 ----
  function setStatus(state, text) {
    $("status").dataset.state = state;
    $("status").textContent = text;
  }

  function handle(msg) {
    stage.handle(msg);
    switch (msg.type) {
      case "hello":
        if (msg.config) config = msg.config;
        myChord = msg.chord;
        myFingers = msg.chord ? fingersOf(msg.chord) : null;
        if (msg.hands) hands = msg.hands;
        renderGuide();
        break;
      case "hands":
        hands = { fret: msg.fret, strum: msg.strum };
        break;
      case "chord":
        if (idle() || isSynth()) break;
        myChord = msg.chord;
        myFingers = msg.fingers;
        break;
      case "config":
        config = { chords: msg.chords, line_y: msg.line_y, min_speed: msg.min_speed, strum_mode: msg.strum_mode };
        renderGuide();
        break;
      case "strum":
        if (idle() || isSynth()) break;  // 신스 모드에서는 기타 소리를 내지 않는다
        onStrum(msg.chord, msg.direction, msg.velocity);
        break;
      case "pos":
        if (idle() || !isSynth()) break;
        posStrum = msg.strum;
        lastPosAt = performance.now();
        hands = { fret: !!msg.fret, strum: !!msg.strum };
        break;
      case "status":
        setStatus(msg.camera === "lost" ? "error" : "ok", msg.camera === "lost" ? "카메라 연결 끊김" : "연결됨");
        break;
    }
  }

  // 손 위치(pos)는 신스 모드에서 연주 중인 탭만 받는다
  function subscribe() {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "subscribe", topics: isSynth() && !idle() ? ["pos"] : [] }));
    }
  }

  function connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    setStatus("connecting", "연결 중…");
    ws.onopen = () => { setStatus("ok", "연결됨"); subscribe(); };
    ws.onmessage = e => handle(JSON.parse(e.data));
    ws.onclose = () => { stage.closed(); setStatus("error", "연결 끊김 — 재연결 중"); setTimeout(connect, 1000); };
  }

  // 영상을 끄거나 다른 탭이 연주를 가져가면: 진행 중인 게임·보정을 멈추고 손 입력을 끊는다
  function applyIdle(reason) {
    subscribe();
    if (idle()) {
      if (game && !game.finished) stopGame();
      if (calib) { calib = null; $("calib-msg").textContent = `${reason} 보정을 취소했어요.`; }
      posStrum = null;
      if (air.gate) air.noteOff();
      gateOpen = false;
    }
    renderControls();
  }

  // ---- 입력 ----
  // 소리: 로드 즉시 켜고, 브라우저가 막으면 첫 클릭·키 입력 때 켠다 (두 엔진 모두)
  [guitar, air].forEach(s => {
    s.onstate = () => {
      $("audio-hint").hidden = synth.ready;
      renderControls();
    };
  });
  const unlockAudio = () => { [guitar, air].forEach(s => { if (!s.ready) s.start(); }); };
  ["pointerdown", "keydown", "touchstart"].forEach(t => document.addEventListener(t, unlockAudio, true));
  $("start").addEventListener("click", startGame);
  $("stop").addEventListener("click", stopGame);
  $("again").addEventListener("click", startGame);
  $("calibrate").addEventListener("click", startCalibration);
  document.querySelectorAll("#mode-seg > button").forEach(b => b.addEventListener("click", () => setMode(b.dataset.mode)));
  $("offset").addEventListener("input", e => {
    store.offset = Number(e.target.value);
    renderOffset();
  });
  $("offset").addEventListener("change", saveStore);

  // 신스 모드 마우스 테스트: 무대 위에서 위아래 = 음, 누름 = 소리
  const stageEl = $("stage");
  const mouseY = e => {
    const r = stageEl.getBoundingClientRect();
    mouse.y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
  };
  stageEl.addEventListener("pointermove", e => { if (isSynth()) { mouse.active = true; mouseY(e); } });
  stageEl.addEventListener("pointerdown", e => {
    if (!isSynth()) return;
    mouse.active = true; mouse.down = true; mouseY(e);
    stageEl.setPointerCapture(e.pointerId);
  });
  stageEl.addEventListener("pointerup", e => { mouse.down = false; mouseY(e); });
  stageEl.addEventListener("pointerleave", () => { if (!mouse.down) { mouse.active = false; ySmooth.reset(); } });

  // 키보드 테스트 (기타 모드): 숫자로 코드(현재 배정 기준), ↓/↑로 스트로크
  document.addEventListener("keydown", e => {
    if (isSynth() || idle() || !synth.ready || e.target.tagName === "INPUT") return;
    if (e.key >= "0" && e.key <= "5") {
      keyChord = config && config.chords[e.key] || null;
      myChord = keyChord;
      myFingers = Number(e.key);
    }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      onStrum(keyChord, e.key === "ArrowDown" ? "down" : "up", 0.7);
    }
  });

  applySavedSound();
  synth = isSynth() ? air : guitar;
  unlockAudio();
  const send = m => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
  // 연주 차례·영상·소리 스위치는 서버 기준 (무음 처리는 createStage가 한다)
  const stage = createStage({
    engines: [guitar, air], send,
    onActive: on => { away = !on; applyIdle("다른 화면으로 옮겨서"); },
    // 영상 끄면: 영상, 카메라·마우스·키보드 연주, 진행 중인 게임·보정 모두 멈춤
    onVideo: on => {
      paused = !on;
      $("stage-video").hidden = paused;
      $("stage-video").src = paused ? "" : "/stream.mjpg?overlay=0";
      $("paused").hidden = !paused;
      applyIdle("영상을 꺼서");
    },
  });
  resize();
  renderOffset();
  renderGuide();
  renderControls();
  connect();
  requestAnimationFrame(frame);
})();