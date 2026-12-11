// 엣지 서버 WebSocket 연결 → 연주 이벤트 표시 + 기타 소리 재생 + 스튜디오 설정.
(() => {
  const $ = id => document.getElementById(id);
  const synth = new GuitarSynth();
  const STORE_KEY = "airguitar.studio";
  let config = { chords: { 1: "C", 2: "G", 3: "Am", 4: "F", 5: "Em" }, line_y: 0.55, min_speed: 0.5 };
  let currentChord = null;
  let ws = null;
  let strumCount = 0;
  let paused = false;  // 영상을 끄면 카메라 연주(코드·스트로크 이벤트)도 멈춘다
  let away = false;    // 다른 연주 탭(신스·게임)이 연주를 가져가면 이 탭은 쉰다

  // ---- 화면 ----
  function renderChordMap() {
    const el = $("chord-map");
    el.innerHTML = "";
    const entries = [[0, null]].concat(Object.entries(config.chords).map(([k, v]) => [Number(k), v]));
    entries.forEach(([fingers, chord]) => {
      const item = document.createElement("div");
      item.className = "map-item" + (chord === currentChord ? " active" : "");
      item.innerHTML = `<span class="map-fingers">${fingers}</span>` +
                       `<span class="map-chord">${chord || "Mute"}</span>`;
      el.appendChild(item);
    });
  }

  function setChord(chord) {
    currentChord = chord;
    $("chord").textContent = chord || "Mute";
    $("chord").classList.toggle("muted", !chord);
    renderChordMap();
  }

  function showStrum(ev) {
    strumCount += 1;
    const el = $("strum");
    el.textContent = ev.direction === "down" ? "↓" : "↑";
    el.classList.remove("hit");
    void el.offsetWidth; // 애니메이션 재시작
    el.classList.add("hit");
    $("velocity-bar").style.width = Math.round(ev.velocity * 100) + "%";
    $("strum-count").textContent = strumCount;
  }

  function log(text) {
    const el = $("log");
    const line = document.createElement("div");
    line.textContent = new Date().toLocaleTimeString() + "  " + text;
    el.prepend(line);
    while (el.childElementCount > 60) el.lastChild.remove();
  }

  function setStatus(state, text) {
    const el = $("status");
    el.dataset.state = state;
    el.textContent = text;
  }

  // ---- 스튜디오: 소리 설정 (이 브라우저에만 적용, localStorage에 저장) ----
  const FX_CONTROLS = [
    // id, synth 효과 이름, 표시 형식
    ["fx-drive", "drive", v => Math.round(v * 100) + "%"],
    ["fx-reverb", "reverb", v => Math.round(v * 100) + "%"],
    ["fx-delay", "delay", v => Math.round(v * 100) + "%"],
    ["fx-delay-time", "delayTime", v => Math.round(v * 1000) + " ms"],
    ["fx-volume", "volume", v => Math.round(v * 100) + "%"],
  ];

  function loadSoundSettings() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveSoundSettings() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ tone: synth.tone, fx: synth.fx })); } catch (e) { /* 저장 불가 환경 */ }
  }

  function setFxControl(id, value) {
    const [, , fmt] = FX_CONTROLS.find(c => c[0] === id);
    $(id).value = value;
    $(id + "-v").textContent = fmt(value);
  }

  function selectTone(name) {
    const drive = synth.setTone(name);
    document.querySelectorAll(".tone-btn").forEach(b => b.classList.toggle("active", b.dataset.tone === synth.tone));
    setFxControl("fx-drive", drive);
    saveSoundSettings();
  }

  function initSoundControls() {
    const tones = $("tones");
    Object.entries(GUITAR_TONES).forEach(([key, t]) => {
      const b = document.createElement("button");
      b.className = "tone-btn";
      b.dataset.tone = key;
      b.textContent = t.label;
      b.addEventListener("click", () => selectTone(key));
      tones.appendChild(b);
    });
    FX_CONTROLS.forEach(([id, name]) => {
      $(id).addEventListener("input", e => {
        const v = Number(e.target.value);
        synth.setEffect(name, v);
        setFxControl(id, v);
      });
      $(id).addEventListener("change", saveSoundSettings);
    });

    const saved = loadSoundSettings();
    synth.tone = saved.tone in GUITAR_TONES ? saved.tone : "acoustic";
    Object.assign(synth.fx, saved.fx || {});
    FX_CONTROLS.forEach(([id, name]) => setFxControl(id, synth.fx[name]));
    document.querySelectorAll(".tone-btn").forEach(b => b.classList.toggle("active", b.dataset.tone === synth.tone));
  }

  // ---- 스튜디오: 판정 설정 (서버에 적용, 모든 접속자 공유) ----
  function sendConfig(partial) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(Object.assign({ type: "config" }, partial)));
  }

  function renderConfig() {
    const sel = $("chord-assign");
    Object.entries(config.chords).forEach(([k, v]) => {
      const s = sel.querySelector(`select[data-fingers="${k}"]`);
      if (s && document.activeElement !== s) s.value = v;
    });
    if (document.activeElement !== $("cfg-line")) $("cfg-line").value = config.line_y;
    if (document.activeElement !== $("cfg-speed")) $("cfg-speed").value = config.min_speed;
    if (config.strum_mode && document.activeElement !== $("cfg-mode")) $("cfg-mode").value = config.strum_mode;
    $("cfg-line-v").textContent = Math.round(config.line_y * 100) + "%";
    $("cfg-speed-v").textContent = Number(config.min_speed).toFixed(2);
    renderChordMap();
  }

  function initConfigControls() {
    const sel = $("chord-assign");
    for (let n = 1; n <= 5; n++) {
      const label = document.createElement("label");
      label.innerHTML = `<span>${n}</span>`;
      const s = document.createElement("select");
      s.dataset.fingers = n;
      Object.keys(CHORD_VOICINGS).forEach(c => s.add(new Option(c, c)));
      s.addEventListener("change", () => sendConfig({ chords: { [n]: s.value } }));
      label.appendChild(s);
      sel.appendChild(label);
    }
    $("cfg-line").addEventListener("input", e => { $("cfg-line-v").textContent = Math.round(e.target.value * 100) + "%"; });
    $("cfg-line").addEventListener("change", e => sendConfig({ line_y: Number(e.target.value) }));
    $("cfg-speed").addEventListener("input", e => { $("cfg-speed-v").textContent = Number(e.target.value).toFixed(2); });
    $("cfg-speed").addEventListener("change", e => sendConfig({ min_speed: Number(e.target.value) }));
    $("cfg-mode").addEventListener("change", e => sendConfig({ strum_mode: e.target.value }));
    renderConfig();
  }

  function renderHands(h) {
    const part = (label, on) => `<span class="${on ? "on" : "off"}">${label}${on ? "" : " 안 보임"}</span>`;
    $("hands-state").innerHTML = part("왼손 · 코드", h.fret) + part("오른손 · 스트로크", h.strum);
  }

  // ---- 이벤트 처리 ----
  function handle(msg) {
    stage.handle(msg);
    switch (msg.type) {
      case "hello":
        if (msg.config) { config = msg.config; renderConfig(); }
        if (msg.hands) renderHands(msg.hands);
        setChord(msg.chord);
        break;
      case "hands":
        renderHands(msg);
        break;
      case "config":
        config = { chords: msg.chords, line_y: msg.line_y, min_speed: msg.min_speed, strum_mode: msg.strum_mode };
        renderConfig();
        log(`설정 적용: 현 ${Math.round(msg.line_y * 100)}%, 민감도 ${msg.min_speed}, ` +
            `${{ both: "양방향", down: "다운만", pick: "피크 쥐기" }[msg.strum_mode] || msg.strum_mode}, ` +
            Object.entries(msg.chords).map(([k, v]) => `${k}=${v}`).join(" "));
        break;
      case "chord":
        if (paused || away) break;
        setChord(msg.chord);
        log(`chord ${msg.chord || "mute"} (${msg.fingers})`);
        break;
      case "strum":
        if (paused || away) break;
        synth.strum(msg.chord, msg.direction, msg.velocity);
        showStrum(msg);
        log(`strum ${msg.direction} ${msg.velocity.toFixed(2)} ${msg.chord || "mute"}  edge ${msg.latency_ms} ms`);
        break;
      case "telemetry":
        $("t-fps").textContent = msg.fps;
        $("t-infer").textContent = msg.infer_ms + " ms";
        $("t-e2e").textContent = msg.e2e_ms + " ms";
        $("t-temp").textContent = msg.gpu_temp != null ? msg.gpu_temp.toFixed(1) + " °C" : "-";
        $("t-clients").textContent = msg.clients;
        break;
      case "pong":
        $("t-rtt").textContent = (performance.now() - msg.t).toFixed(0) + " ms";
        break;
      case "status":
        if (msg.camera === "lost") {
          setStatus("error", "카메라 연결 끊김 — 재연결 중");
          log(`카메라 끊김 (${msg.detail})`);
        } else {
          setStatus("ok", "연결됨");
          log(`카메라 재연결 (${msg.detail})`);
        }
        break;
      case "error":
        log("서버 오류: " + msg.message);
        break;
    }
  }

  function connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    setStatus("connecting", "연결 중…");
    ws.onopen = () => { setStatus("ok", "연결됨"); log("서버 연결"); };
    ws.onmessage = e => handle(JSON.parse(e.data));
    ws.onclose = () => { stage.closed(); setStatus("error", "연결 끊김 — 재연결 중"); setTimeout(connect, 1000); };
  }

  setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", t: performance.now() }));
  }, 2000);

  // ---- 소리: 로드 즉시 켜고, 브라우저가 막으면 첫 클릭·키 입력 때 켠다 ----
  synth.onstate = state => {
    $("audio-hint").hidden = state === "running";
    if (state === "running") log("소리 켜짐");
  };
  const unlockAudio = () => { if (!synth.ready) synth.start(); };
  ["pointerdown", "keydown", "touchstart"].forEach(t => document.addEventListener(t, unlockAudio, true));

  // ---- 영상 끄면: 영상, 카메라 연주, 키보드 테스트 모두 멈춤 (무음은 createStage가 처리) ----
  function onVideo(on) {
    if (paused === !on && $("video").hidden === !on) return;
    paused = !on;
    $("video").src = paused ? "" : "/stream.mjpg";
    $("video").hidden = paused;
    $("video-off").hidden = !paused;
    log(paused ? "영상 꺼짐 — 연주 멈춤" : "영상 켜짐 — 연주 재개");
  }

  // ---- 키보드 테스트: 카메라 없이 소리 확인 ----
  document.addEventListener("keydown", e => {
    if (!synth.ready || paused || away || e.target.tagName === "SELECT" || e.target.tagName === "INPUT") return;
    if (e.key >= "0" && e.key <= "5") setChord(config.chords[e.key] || null);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const ev = { direction: e.key === "ArrowDown" ? "down" : "up", velocity: 0.7 };
      synth.strum(currentChord, ev.direction, ev.velocity);
      showStrum(ev);
    }
  });

  initSoundControls();
  initConfigControls();
  const send = m => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
  // 연주 차례·영상·소리 스위치는 서버 기준 (무음 처리는 createStage가 한다)
  const stage = createStage({ engines: [synth], send, onActive: on => { away = !on; }, onVideo });
  synth.start();
  connect();
})();
