// 几何语义：整格半开矩形、同卷同面、零尺寸标记、相接不算、完全包住要报。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rectsConflict, overlapOf, isMarker, makeConflict,
  buildTestSheet, Seat, oracleConflicts, sameConflictSet,
  IndexEngine, FrameEngine,
} from '../public/core.js';

const base = { roll: '卷-X', side: '正', patternId: '卷-X-正' };
const rect = (id, x, y, w, h, extra = {}) => ({ id, x, y, w, h, ...base, ...extra });

test('沿经线相接（右边缘 = 左边缘）不算共用', () => {
  assert.equal(rectsConflict(rect('a', 0, 0, 8, 8), rect('b', 8, 0, 8, 8)), false);
});

test('沿纬线相接（下边缘 = 上边缘）不算共用', () => {
  assert.equal(rectsConflict(rect('a', 0, 0, 8, 8), rect('b', 0, 8, 8, 8)), false);
});

test('对角相接只碰一个角，不算共用', () => {
  assert.equal(rectsConflict(rect('a', 0, 0, 8, 8), rect('b', 8, 8, 8, 8)), false);
});

test('共同覆盖至少一格才算相撞', () => {
  assert.equal(rectsConflict(rect('a', 0, 0, 8, 8), rect('b', 7, 7, 8, 8)), true);
  assert.equal(overlapOf(rect('a', 0, 0, 8, 8), rect('b', 7, 7, 8, 8)).cells, 1);
});

test('不同卷同坐标不相撞', () => {
  assert.equal(rectsConflict(rect('a', 0, 0, 8, 8), rect('b', 0, 0, 8, 8, { roll: '卷-Y', patternId: '卷-Y-正' })), false);
});

test('同卷翻面同坐标允许裁样（不同面）', () => {
  assert.equal(rectsConflict(rect('a', 0, 0, 8, 8), rect('b', 0, 0, 8, 8, { side: '反', patternId: '卷-X-反' })), false);
});

test('宽或高为零只是位置标记，不占格、不参与冲突', () => {
  const markerW = rect('m', 0, 0, 0, 8);
  const markerH = rect('n', 0, 0, 8, 0);
  assert.equal(isMarker(markerW), true);
  assert.equal(isMarker(markerH), true);
  assert.equal(rectsConflict(markerW, rect('a', 0, 0, 8, 8)), false);
  assert.equal(rectsConflict(markerH, rect('a', 0, 0, 8, 8)), false);
  assert.equal(rectsConflict(markerW, markerH), false);
});

test('完全包住另一个框也要报（不能漏报）', () => {
  const outer = rect('outer', 0, 0, 20, 20);
  const inner = rect('inner', 5, 5, 3, 3);
  const c = makeConflict(outer, inner);
  assert.ok(c);
  assert.equal(c.contains, true);
  assert.equal(c.cells, 9);
});

test('冲突记录按 id 归一排序，aId 恒为较小者', () => {
  const c1 = makeConflict(rect('z', 0, 0, 8, 8), rect('a', 2, 2, 8, 8));
  const c2 = makeConflict(rect('a', 2, 2, 8, 8), rect('z', 0, 0, 8, 8));
  assert.equal(c1.key, c2.key);
  assert.equal(c1.aId, 'a');
  assert.equal(c1.bId, 'z');
});

test('整理后的试卷：256 张、16 纸样、8 卷，两套引擎与参考实现一致', () => {
  const sheet = buildTestSheet();
  assert.equal(sheet.requests.length, 256);
  assert.equal(sheet.patterns.length, 16);
  assert.equal(sheet.rolls.length, 8);
  const reqs = [...sheet.requests];
  const oracle = oracleConflicts(reqs);
  const index = IndexEngine.fromRequests(reqs).conflicts();
  const seg = FrameEngine.fromRequests(reqs).conflicts();
  assert.ok(sameConflictSet(oracle, index), 'index 与参考实现一致');
  assert.ok(sameConflictSet(oracle, seg), 'segments 与参考实现一致');
  assert.equal(oracle.length, 24);
});

test('dirty 版面每面恰 4 对冲突，clean 版面 0 对', () => {
  const sheet = buildTestSheet();
  const seat = new Seat({ sheet });
  const byPattern = new Map();
  for (const c of seat.conflictsFor('index')) {
    byPattern.set(c.patternId, (byPattern.get(c.patternId) || 0) + 1);
  }
  for (const p of sheet.patterns) {
    assert.equal(byPattern.get(p.id) || 0, p.dirty ? 4 : 0, `${p.id}`);
  }
});

test('挪一张进相邻一格后新增冲突；挪回后消失', () => {
  const seat = new Seat({ sheet: buildTestSheet() });
  const cleanId = '卷-01-反';
  const before = seat.conflictsFor('index').filter((c) => c.patternId === cleanId).length;
  assert.equal(before, 0);
  // 卷-01-反 #04 原本在 x=10 与 #03 贴边；左移一格 -> 与 #03 重叠
  seat.moveRequest(`${cleanId}-04`, -1, 0);
  const after = seat.conflictsFor('index').filter((c) => c.patternId === cleanId).length;
  assert.ok(after >= 1);
  seat.moveRequest(`${cleanId}-04`, 1, 0);
  const back = seat.conflictsFor('index').filter((c) => c.patternId === cleanId).length;
  assert.equal(back, 0);
});

test('两套引擎在随机挪样后仍逐步一致', () => {
  const seat = new Seat({ sheet: buildTestSheet() });
  let s = 12345;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const ids = seat.listRequests().map((r) => r.id);
  for (let step = 0; step < 60; step++) {
    const id = ids[Math.floor(rnd() * ids.length)];
    const dx = Math.floor(rnd() * 3) - 1;
    const dy = Math.floor(rnd() * 3) - 1;
    if (dx === 0 && dy === 0) continue;
    seat.moveRequest(id, dx, dy);
    const both = seat.conflictsBoth();
    assert.ok(both.agree, `step ${step} 两套引擎不一致`);
    assert.ok(sameConflictSet(both.index, oracleConflicts(seat.listRequests())), `step ${step} 与参考实现不一致`);
  }
});
