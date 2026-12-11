// 에어 신스 페이지: 서버의 손 위치(pos) → 음 높이·게이트·필터 → AirSynth, 무대 캔버스 그리기.
(() => {
  const $ = id => document.getElementById(id);
  const M = window.SynthMapping;
  const synth = new AirSynth();
  const STORE_KEY = "airguitar.synth";

  const { PLAY_TOP, PLAY_BOTTOM, HAND_LOSS_MS, STALE_MS } = M.HAND;


  const settings = {
    preset: "lead", mode: "scale", key: "A", scale: "penta_minor", octave: 3, octaves: 2,
    gate: "pinch", pinch: 0.3, cutoff: 0.6,
    fx: { reverb: 0.25, delay: 0.25, delayTime: 0.33, volume: 0.8 },
  };

  let ws = null;
  let paused = false;        // 영상을 끄면 손 위치 구독을 끊고 카메라 연주를 멈춘다 (마우스 테스트는 동작)
  let away = false;          // 다른 연주 탭(기타·게임)이 연주를 가져가면 이 탭은 쉰다
  const idle = () => paused || away;
  let chordMap = { 1: "C", 2: "G", 3: "Am", 4: "F", 5: "Em" };
  let chordLabel = null;     // 지금 왼손 코드 (뮤트면 null)
  let activeChord = "Am";    // 코드 따라가기에 쓰는 코드 (뮤트일 때는 직전 코드 유지)
  let noteSet = { notes: [], rootPc: 0 };

  const quantizer = new M.LaneQuantizer(M.HAND.LANE_HYSTERESIS);
  const pinchGate = new M.PinchGate();
  const ySmooth = new M.Smoother(M.HAND.Y_SMOOTH);
  const cutoffSmooth = new M.Smoother(0.35);

  // 손 상태
  let serverStrum = null, serverFret = null, lastPosAt = 0;
  const mouse = { active: false, down: false, x: 0, y: 0 };
  let lastStrumSeen = 0;
  let cursor = null;         // 그리기용 오른손 {x, y, pinch}
  let lane = null;
  let gateOpen = false;
  let cutoff = settings.cutoff;
  let shownHands = null;
  const trail = [];
  const sparks = [];
  const latencies = [];

  // ---- 설정 저장 ----
  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY)) || {};
      Object.assign(settings, saved, { fx: Object.assign({}, settings.fx, saved.fx || {}) });
    } catch (e) { /* 저장 불가 환경 */ }
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) { /* 무시 */ }
  }

  function rebuildNotes() {
    noteSet = M.buildNotes({
      mode: settings.mode, key: settings.key, scale: settings.scale, chord: activeChord,
      octave: Number(settings.octave), octaves: Number(settings.octaves),
    });
    quantizer.reset();
    lane = null;
  }

  // 들리는 음 (베이스 프리셋은 한 옥타브 아래)
  const heard = midi => midi + synth.preset.transpose;

  // ---- 손 → 소리 ----
  function control(now) {
    let hand = null, wantGate = false;
    if (idle()) {
      // 쉬는 중: 어떤 입력도 받지 않는다 (아래에서 손 없음 → 소리 끔)
    } else if (mouse.active) {
      hand = { x: mouse.x, y: mouse.y, pinch: mouse.down ? 0.05 : 1.0 };
    } else if (serverStrum) {
      hand = serverStrum;
    }

    if (hand) {
      lastStrumSeen = now;
      const y = ySmooth.update(hand.y);
      cursor = { x: hand.x, y, pinch: hand.pinch };
      lane = quantizer.update(M.yToLevel(y, PLAY_TOP, PLAY_BOTTOM), noteSet.notes.length);
      if (mouse.active) wantGate = mouse.down;
      else if (settings.gate === "pinch") wantGate = pinchGate.update(hand.pinch);
      else wantGate = true;
    } else if (now - lastStrumSeen > HAND_LOSS_MS) {
      cursor = null;
      lane = null;
      ySmooth.reset();
      quantizer.reset();
      pinchGate.closed = false;
    } else {
      wantGate = gateOpen;  // 한두 프레임 놓침은 무시
    }

    const fretLevel = serverFret && !mouse.active ? M.yToLevel(serverFret.y, PLAY_TOP, PLAY_BOTTOM) : null;
    const nextCutoff = fretLevel !== null ? cutoffSmooth.update(fretLevel) : settings.cutoff;
    if (fretLevel === null) cutoffSmooth.reset();
    if (Math.abs(nextCutoff - cutoff) > 0.004) { cutoff = nextCutoff; synth.setCutoff(cutoff); }

    const midi = lane !== null ? noteSet.notes[lane] : null;
    if (wantGate && midi != null && !idle()) {
      if (!synth.gate) { synth.noteOn(midi, 0.85); spark(); }
      else if (midi !== synth.midi) { synth.setNote(midi); spark(); }
      gateOpen = true;
    } else {
      if (synth.gate) synth.noteOff();
      gateOpen = false;
    }
    renderNow();
  }

  function spark() {
    if (!cursor) return;
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = 0.15 + Math.random() * 0.35;
      sparks.push({ x: cursor.x, y: cursor.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, born: performance.now() });
    }
  }

  // ---- 화면 (텍스트) ----
  function renderNow() {
    const noteEl = $("note");
    if (lane !== null && noteSet.notes[lane] != null) {
      noteEl.textContent = M.noteName(heard(noteSet.notes[lane]));
    } else {
      noteEl.textContent = "—";
    }
    noteEl.classList.toggle("on", gateOpen);
    $("chord").textContent = settings.mode === "chord" ? `${activeChord}${chordLabel ? "" : " (유지)"}` : (chordLabel || "Mute");
    $("cutoff-v").textContent = Math.round(cutoff * 100) + "%";
    $("pinch-v").textContent = cursor && cursor.pinch != null && !mouse.active ? cursor.pinch.toFixed(2) : "-";
  }

  function renderHands(h) {
    if (shownHands && shownHands.fret === h.fret && shownHands.strum === h.strum) return;
    shownHands = h;
    const part = (label, on) => `<span class="${on ? "on" : "off"}">${label}${on ? "" : " 안 보임"}</span>`;
    $("hands-state").innerHTML = part("왼손 · 밝기·코드", h.fret) + part("오른손 · 음", h.strum);
  }

  function setStatus(state, text) {
    $("status").dataset.state = state;
    $("status").textContent = text;
  }

  // ---- 무대 캔버스 ----
  const canvas = $("stage-canvas");
  const g = canvas.getContext("2d");

  function fitCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
  }
  new ResizeObserver(fitCanvas).observe(canvas);

  const levelToY = level => PLAY_BOTTOM - level * (PLAY_BOTTOM - PLAY_TOP);

  function draw() {
    const W = canvas.width, H = canvas.height;
    const s = W / 800;  // 글자·선 굵기 기준
    const now = performance.now();
    g.clearRect(0, 0, W, H);

    // 오른쪽(음 영역)을 살짝 밝게, 가운데 경계선
    const grad = g.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, "rgba(79, 209, 232, 0.05)");
    grad.addColorStop(0.5, "rgba(0, 0, 0, 0)");
    grad.addColorStop(1, "rgba(143, 124, 255, 0.10)");
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = "rgba(255, 255, 255, 0.12)";
    g.setLineDash([6 * s, 8 * s]);
    g.beginPath(); g.moveTo(W / 2, PLAY_TOP * H); g.lineTo(W / 2, PLAY_BOTTOM * H); g.stroke();
    g.setLineDash([]);

    // 음 레인 (오른쪽 절반)
    const n = noteSet.notes.length;
    g.textBaseline = "middle";
    for (let i = 0; i < n; i++) {
      const y0 = levelToY((i + 1) / n) * H, y1 = levelToY(i / n) * H;
      const midi = noteSet.notes[i];
      const isRoot = ((midi % 12) + 12) % 12 === noteSet.rootPc;
      const active = i === lane;
      let fill = i % 2 ? "rgba(255, 255, 255, 0.035)" : "rgba(255, 255, 255, 0.015)";
      if (isRoot) fill = "rgba(143, 124, 255, 0.10)";
      if (active) fill = gateOpen ? "rgba(79, 209, 232, 0.32)" : "rgba(79, 209, 232, 0.12)";
      g.fillStyle = fill;
      g.fillRect(W / 2, y0, W / 2, y1 - y0);
      g.fillStyle = "rgba(255, 255, 255, 0.07)";
      g.fillRect(W / 2, y0, W / 2, Math.max(1, s));
      g.font = `${isRoot || active ? 700 : 500} ${Math.round(13 * s)}px system-ui, sans-serif`;
      g.textAlign = "right";
      g.fillStyle = active ? "#bff3fb" : isRoot ? "#c9c0ff" : "rgba(232, 230, 227, 0.55)";
      g.fillText(M.noteName(heard(midi)), W - 10 * s, (y0 + y1) / 2);
    }

    // 왼쪽: 밝기 미터
    const mx = 18 * s, mw = 10 * s, top = PLAY_TOP * H, bot = PLAY_BOTTOM * H;
    g.fillStyle = "rgba(255, 255, 255, 0.08)";
    g.fillRect(mx, top, mw, bot - top);
    const my = levelToY(cutoff) * H;
    const mg = g.createLinearGradient(0, bot, 0, top);
    mg.addColorStop(0, "#5b4bd6");
    mg.addColorStop(1, "#4fd1e8");
    g.fillStyle = mg;
    g.fillRect(mx, my, mw, bot - my);
    g.font = `${Math.round(11 * s)}px system-ui, sans-serif`;
    g.textAlign = "left";
    g.fillStyle = "rgba(232, 230, 227, 0.6)";
    g.fillText("밝기", mx - 4 * s, top - 12 * s);

    // 왼손 표시
    if (serverFret && !mouse.active) {
      const fx = serverFret.x * W, fy = serverFret.y * H, r = 9 * s;
      g.strokeStyle = "rgba(143, 124, 255, 0.9)";
      g.lineWidth = 2 * s;
      g.beginPath(); g.moveTo(fx, fy - r); g.lineTo(fx + r, fy); g.lineTo(fx, fy + r); g.lineTo(fx - r, fy); g.closePath(); g.stroke();
      g.setLineDash([3 * s, 5 * s]);
      g.beginPath(); g.moveTo(mx + mw + 4 * s, fy); g.lineTo(fx - r - 4 * s, fy); g.stroke();
      g.setLineDash([]);
    }

    // 오른손 궤적과 커서
    if (cursor) {
      trail.push({ x: cursor.x, y: cursor.y, t: now, on: gateOpen });
    }
    while (trail.length && now - trail[0].t > 450) trail.shift();
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1], b = trail[i];
      const age = 1 - (now - b.t) / 450;
      g.strokeStyle = b.on ? `rgba(79, 209, 232, ${0.6 * age})` : `rgba(232, 230, 227, ${0.25 * age})`;
      g.lineWidth = (b.on ? 6 : 3) * s * age;
      g.lineCap = "round";
      g.beginPath(); g.moveTo(a.x * W, a.y * H); g.lineTo(b.x * W, b.y * H); g.stroke();
    }
    if (cursor) {
      const cx = cursor.x * W, cy = cursor.y * H;
      if (gateOpen) {
        const glow = g.createRadialGradient(cx, cy, 0, cx, cy, 46 * s);
        glow.addColorStop(0, "rgba(79, 209, 232, 0.55)");
        glow.addColorStop(1, "rgba(79, 209, 232, 0)");
        g.fillStyle = glow;
        g.beginPath(); g.arc(cx, cy, 46 * s, 0, Math.PI * 2); g.fill();
      }
      g.fillStyle = gateOpen ? "#4fd1e8" : "rgba(232, 230, 227, 0.85)";
      g.beginPath(); g.arc(cx, cy, 9 * s, 0, Math.PI * 2); g.fill();
      // 핀치 고리: 엄지·검지가 벌어질수록 크게, 기준선(점선)보다 작아지면 소리
      if (!mouse.active && settings.gate === "pinch" && cursor.pinch != null) {
        const ring = r => 12 * s + Math.min(1.2, r) * 40 * s;
        g.strokeStyle = gateOpen ? "#4fd1e8" : "rgba(232, 230, 227, 0.7)";
        g.lineWidth = 2 * s;
        g.beginPath(); g.arc(cx, cy, ring(cursor.pinch), 0, Math.PI * 2); g.stroke();
        g.strokeStyle = "rgba(245, 185, 66, 0.7)";
        g.setLineDash([3 * s, 4 * s]);
        g.beginPath(); g.arc(cx, cy, ring(pinchGate.on), 0, Math.PI * 2); g.stroke();
        g.setLineDash([]);
      }
    }

    // 음이 바뀔 때 튀는 불꽃
    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i], age = (now - p.born) / 500;
      if (age >= 1) { sparks.splice(i, 1); continue; }
      const px = (p.x + p.vx * age * 0.25) * W, py = (p.y + p.vy * age * 0.25) * H;
      g.fillStyle = `rgba(191, 243, 251, ${1 - age})`;
      g.beginPath(); g.arc(px, py, 3 * s * (1 - age), 0, Math.PI * 2); g.fill();
    }

    if (!cursor) {
      g.textAlign = "center";
      g.font = `600 ${Math.round(16 * s)}px system-ui, sans-serif`;
      g.fillStyle = "rgba(232, 230, 227, 0.75)";
      g.fillText("오른손을 화면 오른쪽에 올려주세요", W * 0.75, H * 0.5);
    }
    requestAnimationFrame(draw);
  }

  // ---- 서버 연결 ----
  function handle(msg) {
    playStage.handle(msg);
    switch (msg.type) {
      case "hello":
        if (msg.config && msg.config.chords) chordMap = msg.config.chords;
        onChord(msg.chord);
        break;
      case "config":
        if (msg.chords) chordMap = msg.chords;
        break;
      case "chord":
        if (!idle()) onChord(msg.chord);
        break;
      case "pos": {
        if (idle()) break;
        serverStrum = msg.strum;
        serverFret = msg.fret;
        lastPosAt = performance.now();
        latencies.push(msg.latency_ms);
        if (latencies.length > 30) latencies.shift();
        renderHands({ fret: !!msg.fret, strum: !!msg.strum });
        control(lastPosAt);
        break;
      }
      case "telemetry":
        $("t-fps").textContent = msg.fps;
        if (latencies.length) {
          const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;
          $("t-lat").textContent = avg.toFixed(0) + " ms";
        }
        break;
      case "pong":
        $("t-rtt").textContent = (performance.now() - msg.t).toFixed(0) + " ms";
        break;
      case "status":
        setStatus(msg.camera === "lost" ? "error" : "ok", msg.camera === "lost" ? "카메라 연결 끊김 — 재연결 중" : "연결됨");
        break;
    }
  }

  function onChord(chord) {
    chordLabel = chord || null;
    if (chord) activeChord = chord;
    if (settings.mode === "chord") rebuildNotes();
    renderNow();
  }

  function subscribe() {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "subscribe", topics: idle() ? [] : ["pos"] }));
  }

  // 쉬는 중이면 손 위치 구독을 끊고 손이 없는 것으로 → 소리 끔
  function applyIdle() {
    subscribe();
    if (!idle()) return;
    serverStrum = serverFret = null;
    renderHands({ fret: false, strum: false });
    lastStrumSeen = 0;
    control(performance.now());
  }

  function connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    setStatus("connecting", "연결 중…");
    ws.onopen = () => {
      setStatus("ok", "연결됨");
      subscribe();
    };
    ws.onmessage = e => handle(JSON.parse(e.data));
    ws.onclose = () => { playStage.closed(); setStatus("error", "연결 끊김 — 재연결 중"); setTimeout(connect, 1000); };
  }

  setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", t: performance.now() }));
  }, 2000);

  // 서버 pos가 끊기면(연결 끊김 등) 손이 없는 것으로 보고 소리를 끈다
  setInterval(() => {
    const now = performance.now();
    if (!mouse.active && (serverStrum || serverFret) && now - lastPosAt > STALE_MS) {
      serverStrum = serverFret = null;
      renderHands({ fret: false, strum: false });
    }
    if (!mouse.active && !serverStrum) control(now);
  }, 100);

  // ---- 마우스 테스트 ----
  const stage = $("stage");
  function mousePos(e) {
    const r = stage.getBoundingClientRect();
    mouse.x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    mouse.y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
  }
  stage.addEventListener("pointermove", e => { mouse.active = true; mousePos(e); control(performance.now()); });
  stage.addEventListener("pointerdown", e => {
    mouse.active = true; mouse.down = true; mousePos(e);
    stage.setPointerCapture(e.pointerId);
    control(performance.now());
  });
  stage.addEventListener("pointerup", e => { mouse.down = false; mousePos(e); control(performance.now()); });
  stage.addEventListener("pointerleave", () => {
    if (mouse.down) return;
    mouse.active = false;
    ySmooth.reset();
    control(performance.now());
  });

  document.addEventListener("keydown", e => {
    if (idle() || e.target.tagName === "SELECT" || e.target.tagName === "INPUT") return;
    if (e.key >= "0" && e.key <= "5") onChord(e.key === "0" ? null : chordMap[e.key] || null);
  });

  // ---- 설정 패널 ----
  const FX = [
    ["fx-reverb", "reverb", v => Math.round(v * 100) + "%"],
    ["fx-delay", "delay", v => Math.round(v * 100) + "%"],
    ["fx-delay-time", "delayTime", v => Math.round(v * 1000) + " ms"],
    ["fx-volume", "volume", v => Math.round(v * 100) + "%"],
  ];

  function showFx() {
    FX.forEach(([id, name, fmt]) => { $(id).value = settings.fx[name]; $(id + "-v").textContent = fmt(settings.fx[name]); });
  }

  function selectPreset(name) {
    settings.preset = name;
    const fx = synth.setPreset(name, true);
    Object.assign(settings.fx, { reverb: fx.reverb, delay: fx.delay });
    document.querySelectorAll("#presets .chip").forEach(b => b.classList.toggle("active", b.dataset.preset === name));
    showFx();
    save();
    renderNow();
  }

  function syncModeUi() {
    const chordMode = settings.mode === "chord";
    $("s-key").disabled = chordMode;
    $("s-scale").disabled = chordMode;
  }

  function initControls() {
    Object.entries(SYNTH_PRESETS).forEach(([key, p]) => {
      const b = document.createElement("button");
      b.className = "chip";
      b.dataset.preset = key;
      b.textContent = p.label;
      b.addEventListener("click", () => selectPreset(key));
      $("presets").appendChild(b);
    });
    M.NOTE_NAMES.forEach(n => $("s-key").add(new Option(n, n)));
    Object.entries(M.SCALES).forEach(([k, sc]) => $("s-scale").add(new Option(sc.label, k)));

    FX.forEach(([id, name, fmt]) => {
      $(id).addEventListener("input", e => {
        const v = Number(e.target.value);
        settings.fx[name] = v;
        synth.setEffect(name, v);
        $(id + "-v").textContent = fmt(v);
      });
      $(id).addEventListener("change", save);
    });

    const selects = { "s-mode": "mode", "s-key": "key", "s-scale": "scale", "s-octave": "octave", "s-octaves": "octaves", "s-gate": "gate" };
    Object.entries(selects).forEach(([id, key]) => {
      $(id).value = settings[key];
      $(id).addEventListener("change", e => {
        settings[key] = e.target.value;
        save();
        syncModeUi();
        rebuildNotes();
        renderNow();
      });
    });

    $("s-pinch").value = settings.pinch;
    $("s-pinch-v").textContent = Number(settings.pinch).toFixed(2);
    $("s-pinch").addEventListener("input", e => {
      settings.pinch = Number(e.target.value);
      pinchGate.setThreshold(settings.pinch);
      $("s-pinch-v").textContent = settings.pinch.toFixed(2);
    });
    $("s-pinch").addEventListener("change", save);

    $("s-cutoff").value = settings.cutoff;
    $("s-cutoff-v").textContent = Math.round(settings.cutoff * 100) + "%";
    $("s-cutoff").addEventListener("input", e => {
      settings.cutoff = Number(e.target.value);
      $("s-cutoff-v").textContent = Math.round(settings.cutoff * 100) + "%";
      control(performance.now());
    });
    $("s-cutoff").addEventListener("change", save);

    pinchGate.setThreshold(settings.pinch);
    syncModeUi();
    showFx();
  }

  // ---- 소리: 로드 즉시 켜고, 브라우저가 막으면 첫 클릭·키 입력 때 켠다 ----
  synth.onstate = state => { $("audio-hint").hidden = state === "running"; };
  const unlockAudio = () => { if (!synth.ready) synth.start(); };
  ["pointerdown", "keydown", "touchstart"].forEach(t => document.addEventListener(t, unlockAudio, true));

  load();
  synth.presetName = settings.preset;
  synth.preset = SYNTH_PRESETS[settings.preset] || SYNTH_PRESETS.lead;
  synth.fx = Object.assign({}, settings.fx);
  initControls();
  document.querySelectorAll("#presets .chip").forEach(b => b.classList.toggle("active", b.dataset.preset === synth.presetName));
  rebuildNotes();
  cutoff = settings.cutoff;
  synth.cutoff = cutoff;
  synth.start();
  const send = m => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
  // 연주 차례·영상·소리 스위치는 서버 기준 (무음 처리는 createStage가 한다)
  const playStage = createStage({
    engines: [synth], send,
    onActive: on => { away = !on; applyIdle(); },
    // 영상 끄면: 영상, 손 위치 수신, 카메라·마우스·키보드 연주 모두 멈춤
    onVideo: on => {
      paused = !on;
      $("stage-video").hidden = paused;
      $("stage-video").src = paused ? "" : "/stream.mjpg?overlay=0";
      $("paused").hidden = !paused;
      applyIdle();
    },
  });

  connect();
  renderNow();
  requestAnimationFrame(draw);
})();
