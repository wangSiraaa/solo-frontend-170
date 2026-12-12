// 试卷规格：64×64 格、挂 256 张申请、16 个纸样、8 卷；坐标合法（上/左边在范围内）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTestSheet, GRID, isMarker } from '../public/core.js';

test('试卷长宽各 64 格', () => {
  assert.equal(GRID, 64);
  const sheet = buildTestSheet();
  assert.equal(sheet.grid, 64);
});

test('挂上 256 张申请，8 卷 × 2 面 × 16 张', () => {
  const sheet = buildTestSheet();
  assert.equal(sheet.requests.length, 256);
  assert.equal(sheet.rolls.length, 8);
  assert.equal(sheet.sides.length, 2);
  assert.equal(sheet.patterns.length, 16);
  for (const p of sheet.patterns) {
    const n = sheet.requests.filter((r) => r.patternId === p.id).length;
    assert.equal(n, 16, `${p.id} 应有 16 张`);
  }
});

test('每张申请的编号唯一', () => {
  const sheet = buildTestSheet();
  const ids = new Set(sheet.requests.map((r) => r.id));
  assert.equal(ids.size, 256);
});

test('矩形的上边与左边落在取样范围内，下边与右边让给相邻格', () => {
  const sheet = buildTestSheet();
  for (const r of sheet.requests) {
    assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y), `${r.id} 坐标为整格`);
    assert.ok(Number.isInteger(r.w) && Number.isInteger(r.h), `${r.id} 宽高为整格`);
    assert.ok(r.x >= 0 && r.x < GRID, `${r.id} 左边在范围内`);
    assert.ok(r.y >= 0 && r.y < GRID, `${r.id} 上边在范围内`);
    if (!isMarker(r)) {
      assert.ok(r.x + r.w <= GRID, `${r.id} 右边让出边界`);
      assert.ok(r.y + r.h <= GRID, `${r.id} 下边让出边界`);
    }
  }
});

test('clean 版面含零尺寸位置标记，dirty 版面同样保留', () => {
  const sheet = buildTestSheet();
  const markers = sheet.requests.filter(isMarker);
  assert.ok(markers.length > 0, '存在宽或高为零的位置标记');
  // 每面 2 个标记 × 16 面 = 32
  assert.equal(markers.length, 32);
});

test('确定性：两次生成的试卷逐张一致', () => {
  const a = buildTestSheet();
  const b = buildTestSheet();
  assert.deepEqual(a.requests, b.requests);
});
