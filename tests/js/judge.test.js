// 아케이드 판정 로직 테스트. 실행: node --test tests/js/judge.test.js
const test = require("node:test");
const assert = require("node:assert");
const { CHARTS, buildNotes, Judge, medianOffset, WINDOWS } = require("../../web/arcade/judge.js");

const note = (t, chord = "C", dir = "down") => ({ t, chord, dir, result: null, delta: null });

test("모든 차트가 시간순 노트를 만든다", () => {
  for (const chart of CHARTS) {
    const { notes, endT } = buildNotes(chart);
    assert.strictEqual(notes.length, chart.repeat * chart.progression.length * chart.pattern.length);
    for (let i = 1; i < notes.length; i++) assert.ok(notes[i].t > notes[i - 1].t, chart.id);
    assert.ok(endT > notes[notes.length - 1].t);
  }
});

test("판정 등급: perfect / good / 범위 밖", () => {
  const j = new Judge([note(1.0), note(2.0), note(3.0)]);
  assert.strictEqual(j.strum(1.05, "C", "down").result, "perfect");
  assert.strictEqual(j.strum(2.0 - 0.12, "C", "down").result, "good");
  assert.strictEqual(j.strum(2.6, "C", "down"), null); // 근처 노트 없음 → 영향 없음
  assert.deepStrictEqual(j.counts, { perfect: 1, good: 1, miss: 0, wrong: 0 });
  assert.strictEqual(j.combo, 2);
});

test("코드가 틀리면 wrong, 방향이 틀리면 한 단계 낮춤", () => {
  const j = new Judge([note(1.0, "Am", "down"), note(2.0, "C", "up")]);
  assert.strictEqual(j.strum(1.0, "C", "down").result, "wrong");
  assert.strictEqual(j.combo, 0);
  assert.strictEqual(j.strum(2.0, "C", "down").result, "good");
});

test("가장 가까운 미판정 노트에 매칭하고, 같은 노트를 두 번 맞히지 않는다", () => {
  const j = new Judge([note(1.0), note(1.2)]);
  assert.strictEqual(j.strum(1.17, "C", "down").note.t, 1.2);
  const second = j.strum(1.15, "C", "down");
  assert.strictEqual(second.note.t, 1.0); // 1.2는 이미 판정됨 → 범위 안의 남은 노트로
  assert.strictEqual(second.result, "good");
  assert.strictEqual(j.strum(1.1, "C", "down"), null);
});

test("지나간 노트는 miss, 콤보 초기화", () => {
  const j = new Judge([note(1.0), note(2.0), note(3.0)]);
  j.strum(1.0, "C", "down");
  assert.strictEqual(j.expire(2.0 + WINDOWS.good + 0.01).length, 1);
  assert.strictEqual(j.counts.miss, 1);
  assert.strictEqual(j.combo, 0);
  assert.strictEqual(j.expire(2.5).length, 0);
});

test("정확도와 랭크", () => {
  const j = new Judge([note(1), note(2), note(3), note(4)]);
  [1, 2, 3].forEach(t => j.strum(t, "C", "down"));
  j.expire(10);
  assert.strictEqual(j.accuracy, 0.75);
  assert.strictEqual(j.rank, "B");
});

test("지연 보정: 박과의 차이 중앙값, 반 박 밖은 제외", () => {
  const beats = [1, 2, 3, 4, 5];
  const r = medianOffset([1.11, 2.09, 3.12, 4.1, 7.0], beats, 1.0);
  assert.strictEqual(r.samples, 4); // 7.0은 가장 가까운 박(5)과 2초 차이 → 제외
  assert.ok(Math.abs(r.offset - 0.105) < 1e-9);
  assert.strictEqual(medianOffset([], beats, 1.0), null);
});
