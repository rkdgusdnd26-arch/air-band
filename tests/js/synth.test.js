// 에어 신스 매핑 로직 테스트. 실행: node --test tests/js/synth.test.js
const test = require("node:test");
const assert = require("node:assert");
const M = require("../../web/synth/mapping.js");

test("코드 이름 해석: 장·단·7·sus, 플랫 표기, 뮤트", () => {
  assert.deepStrictEqual(M.parseChord("C"), { root: 0, tones: [0, 4, 7] });
  assert.deepStrictEqual(M.parseChord("Am"), { root: 9, tones: [0, 3, 7] });
  assert.deepStrictEqual(M.parseChord("Bb7"), { root: 10, tones: [0, 4, 7, 10] });
  assert.deepStrictEqual(M.parseChord("F#m7").root, 6);
  assert.deepStrictEqual(M.parseChord("Dsus4").tones, [0, 5, 7]);
  assert.strictEqual(M.parseChord(null), null);
  assert.strictEqual(M.parseChord("H"), null);
});

test("음 이름", () => {
  assert.strictEqual(M.noteName(60), "C4");
  assert.strictEqual(M.noteName(57), "A3");
  assert.strictEqual(M.noteName(70), "A#4");
  assert.ok(Math.abs(M.midiToFreq(69) - 440) < 1e-9);
});

test("스케일 음 목록: A 마이너 펜타토닉 2옥타브는 A부터 A까지 11음", () => {
  const { notes, rootPc } = M.buildNotes({ mode: "scale", key: "A", scale: "penta_minor", octave: 3, octaves: 2 });
  assert.strictEqual(rootPc, 9);
  assert.strictEqual(notes[0], 57);                  // A3
  assert.strictEqual(notes[notes.length - 1], 81);   // A5
  assert.strictEqual(notes.length, 11);
  assert.deepStrictEqual(notes.slice(0, 6), [57, 60, 62, 64, 67, 69]);  // A C D E G A
  for (let i = 1; i < notes.length; i++) assert.ok(notes[i] > notes[i - 1]);
});

test("코드 따라가기: 코드 구성음만, 코드가 없으면 스케일로", () => {
  const am = M.buildNotes({ mode: "chord", chord: "Am", octave: 3, octaves: 1 });
  assert.deepStrictEqual(am.notes, [57, 60, 64, 69]);  // A C E A
  assert.strictEqual(am.rootPc, 9);
  const g7 = M.buildNotes({ mode: "chord", chord: "G7", octave: 3, octaves: 1 });
  assert.deepStrictEqual(g7.notes.map(m => m % 12), [7, 11, 2, 5, 7]);
  const fallback = M.buildNotes({ mode: "chord", chord: null, key: "C", scale: "major", octave: 4, octaves: 1 });
  assert.deepStrictEqual(fallback.notes, [60, 62, 64, 65, 67, 69, 71, 72]);
});

test("y → 높이: 연주 영역 밖은 0과 1로 자른다", () => {
  assert.strictEqual(M.yToLevel(0.9, 0.1, 0.9), 0);
  assert.strictEqual(M.yToLevel(0.1, 0.1, 0.9), 1);
  assert.strictEqual(M.yToLevel(0.5, 0.1, 0.9), 0.5);
  assert.strictEqual(M.yToLevel(0.0, 0.1, 0.9), 1);
  assert.strictEqual(M.yToLevel(1.0, 0.1, 0.9), 0);
});

test("레인 양자화: 경계에서 떨려도 음이 바뀌지 않고, 충분히 넘으면 바뀐다", () => {
  const q = new M.LaneQuantizer(0.3);
  // 레인 10개, 레인 폭 0.1. 레인 4 = 0.4~0.5
  assert.strictEqual(q.update(0.45, 10), 4);
  assert.strictEqual(q.update(0.505, 10), 4);   // 경계(0.5)를 살짝 넘음 → 유지
  assert.strictEqual(q.update(0.495, 10), 4);
  assert.strictEqual(q.update(0.525, 10), 4);   // 히스테리시스 0.03 안
  assert.strictEqual(q.update(0.54, 10), 5);    // 0.53 넘으면 다음 레인
  assert.strictEqual(q.update(0.47, 10), 4);    // 아래로도 같은 폭 (0.47 < 0.47 경계) → 4
  assert.strictEqual(q.update(1.0, 10), 9);     // 맨 위는 마지막 레인
  assert.strictEqual(q.update(0, 10), 0);
});

test("레인 양자화: 레인 수가 바뀌면 새로 계산, 0개면 null", () => {
  const q = new M.LaneQuantizer(0.3);
  assert.strictEqual(q.update(0.52, 10), 5);
  assert.strictEqual(q.update(0.52, 4), 2);
  assert.strictEqual(q.update(0.5, 0), null);
});

test("핀치 게이트: 기준 아래로 붙이면 켜지고, 기준+간격을 넘게 벌려야 꺼진다", () => {
  const p = new M.PinchGate();
  p.setThreshold(0.3, 0.15);
  assert.strictEqual(p.update(0.8), false);
  assert.strictEqual(p.update(0.32), false);
  assert.strictEqual(p.update(0.25), true);
  assert.strictEqual(p.update(0.4), true);    // 0.45 이하라 유지
  assert.strictEqual(p.update(null), true);   // 값 없음 → 유지
  assert.strictEqual(p.update(0.5), false);
});

test("스무더: 첫 값은 그대로, 이후 alpha 비율로 따라간다", () => {
  const s = new M.Smoother(0.5);
  assert.strictEqual(s.update(1), 1);
  assert.strictEqual(s.update(0), 0.5);
  s.reset();
  assert.strictEqual(s.update(0.2), 0.2);
});
