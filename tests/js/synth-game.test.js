// 게임 신스 모드 판정 테스트. 실행: node --test tests/js/synth-game.test.js
const test = require("node:test");
const assert = require("node:assert");
const { SYNTH_CHARTS, buildMelody, HoldJudge, HOLD } = require("../../web/arcade/judge.js");
const M = require("../../web/synth/mapping.js");

const note = (t, dur, lane) => ({ t, dur, lane, held: 0, live: false, result: null });

// t0~t1 구간을 dt 간격으로 훑으며 laneAt(t)를 입력한다
function play(judge, t0, t1, laneAt, dt = 1 / 60) {
  const out = [];
  for (let t = t0; t <= t1 + 1e-9; t += dt) out.push(...judge.update(t, laneAt(t)));
  return out;
}

test("신스 곡: 노트가 겹치지 않고, 레인이 음 개수 안에 있고, 곡 길이 안에 끝난다", () => {
  for (const c of SYNTH_CHARTS) {
    const lanes = M.buildNotes({ mode: "scale", key: c.key, scale: c.scale, octave: c.octave, octaves: c.octaves }).notes;
    const { notes, endT, barChords } = buildMelody(c);
    assert.strictEqual(barChords.length, c.bars, c.id);
    for (let i = 0; i < notes.length; i++) {
      assert.ok(notes[i].lane >= 0 && notes[i].lane < lanes.length, `${c.id} lane ${notes[i].lane}`);
      if (i) assert.ok(notes[i].t >= notes[i - 1].t + notes[i - 1].dur - 1e-9, `${c.id} 겹침 ${i}`);
    }
    const last = notes[notes.length - 1];
    assert.ok(endT > last.t + last.dur, c.id);
  }
});

test("끝까지 맞는 레인을 유지하면 perfect", () => {
  const j = new HoldJudge([note(1, 1, 2)]);
  const res = play(j, 0, 2.2, () => 2);
  assert.strictEqual(res.length, 1);
  assert.strictEqual(res[0].result, "perfect");
  assert.ok(res[0].ratio > 0.95);
  assert.strictEqual(j.score > 0, true);
});

test("절반쯤 유지하면 good, 거의 못 하면 miss", () => {
  const good = new HoldJudge([note(1, 1, 0)]);
  assert.strictEqual(play(good, 0, 2.2, t => (t < 1.6 ? 0 : null))[0].result, "good");
  const miss = new HoldJudge([note(1, 1, 0)]);
  assert.strictEqual(play(miss, 0, 2.2, t => (t < 1.2 ? 0 : 3))[0].result, "miss");
});

test("다른 레인이나 소리를 안 내면 miss, 콤보가 끊긴다", () => {
  const j = new HoldJudge([note(1, 0.5, 1), note(2, 0.5, 1)]);
  play(j, 0, 1.7, () => 1);
  assert.strictEqual(j.combo, 1);
  play(j, 1.7, 3, () => 4);
  assert.strictEqual(j.counts.miss, 1);
  assert.strictEqual(j.combo, 0);
});

test("시작 직후 여유 구간에서는 레인을 옮기는 중이어도 손해가 없다", () => {
  const dur = 0.6;
  const j = new HoldJudge([note(1, dur, 3)]);
  // 처음 0.1초는 이전 레인에 있다가 옮겨 온다
  const res = play(j, 0, 2, t => (t < 1.1 ? 2 : 3));
  assert.strictEqual(res[0].result, "perfect");
  assert.ok(HOLD.perfect < 1);
});
