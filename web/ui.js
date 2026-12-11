// 공용 화면 보조: 슬라이더 트랙을 현재 값만큼 강조색으로 채운다 (theme.css의 --fill).
// 페이지 스크립트가 value를 코드로 바꿔도 따라가도록 주기적으로 다시 맞춘다.
(() => {
  const sync = el => {
    const min = Number(el.min || 0), max = Number(el.max || 100);
    const pct = max > min ? ((Number(el.value) - min) / (max - min)) * 100 : 0;
    el.style.setProperty("--fill", pct.toFixed(1) + "%");
  };
  const syncAll = () => document.querySelectorAll('input[type="range"]').forEach(sync);
  document.addEventListener("input", e => { if (e.target.type === "range") sync(e.target); });
  window.addEventListener("load", syncAll);
  setInterval(syncAll, 400);
})();

// 연주 화면 관리 (서버가 기준). 브라우저·기기·탭이 몇 개 붙어 있어도:
//  - 연주는 한 화면만: 보고 있는 화면이 서버에 claim하면 그 화면이 owner가 되고, 나머지는 쉰다(무음).
//    서버도 스트로크·손 위치를 owner에게만 보낸다.
//  - 영상·소리 스위치(#video-toggle, #sound-toggle)는 서버 값 하나를 모든 화면이 같이 쓴다.
//    소리 끔: 무음.  영상 끔: 영상 + 카메라·키보드·마우스 연주 전부 멈춤 + 무음. 서버도 연주 이벤트를 보내지 않는다.
// engines: setMuted(bool, reason)가 있는 소리 엔진 배열, send(msg): 서버로 보내기,
// onActive(on): 연주 차례가 오고 갈 때, onVideo(on): 영상 켜기/끄기.
// 반환한 handle(msg)를 서버 메시지마다, closed()를 연결이 끊길 때 불러야 한다.
window.createStage = function ({ engines, send, onActive, onVideo }) {
  const els = { video: document.getElementById("video-toggle"), sound: document.getElementById("sound-toggle") };
  const switches = { video: true, sound: true };
  let myId = null, owner = null, build = null, active = null;

  const banner = document.createElement("div");
  banner.id = "stage-away";
  banner.hidden = true;
  banner.textContent = "다른 화면에서 연주 중 · 클릭하면 여기서 연주";
  document.body.appendChild(banner);

  const visible = () => document.visibilityState === "visible";
  const refresh = () => {
    const on = myId !== null && owner === myId && visible();
    banner.hidden = on || myId === null;
    if (on === active) return;
    active = on;
    engines.forEach(s => s.setMuted(!on, "stage"));
    onActive(on);
  };
  const claim = () => {
    if (myId !== null && owner !== myId && visible()) send({ type: "claim" });
  };
  const applySwitches = s => {
    const videoChanged = s.video !== switches.video;
    switches.video = s.video;
    switches.sound = s.sound;
    els.video.checked = s.video;
    els.sound.checked = s.sound;
    engines.forEach(e => { e.setMuted(!s.sound, "user"); e.setMuted(!s.video, "video"); });
    if (videoChanged) onVideo(s.video);
  };

  Object.values(els).forEach(el => el.addEventListener("change", () => {
    const next = { video: els.video.checked, sound: els.sound.checked };
    applySwitches(next);  // 이 화면은 바로 반영, 다른 화면은 서버 방송으로
    send(Object.assign({ type: "switches" }, next));
  }));
  document.addEventListener("visibilitychange", () => { refresh(); claim(); });
  window.addEventListener("focus", claim);
  document.addEventListener("pointerdown", claim, true);
  refresh();  // 연결 전에는 쉰다

  return {
    handle(msg) {
      if (msg.type === "hello") {
        if (build !== null && msg.build !== build) { location.reload(); return; }  // 서버가 새로 떴다 → 새 코드로
        build = msg.build;
        myId = msg.id;
        owner = msg.owner;
        if (msg.switches) applySwitches(msg.switches);
        refresh();
        claim();  // 접속하면 보고 있는 화면이 연주를 가져간다
      } else if (msg.type === "stage") {
        owner = msg.owner;
        refresh();
        if (owner === null) claim();
      } else if (msg.type === "switches") {
        applySwitches(msg);
      }
    },
    closed() {
      myId = owner = null;
      refresh();
    },
  };
};