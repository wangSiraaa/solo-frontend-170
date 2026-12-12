// 两条路都应在一秒限时内让裁样人看到本机试卷上真正冲突的编号。
//
//   * 贴标索引：建图时把每格归了哪些纸样登记下来，临裁读冲突快、挪样费；
//   * 外框扫描：只保留外框，临裁现算相交、挪样省。
// 这里对 256 张的整张试卷反复"挪一张 → 立即读冲突"，两套引擎都必须远低于 1 s。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTestSheet, Seat, oracleConflicts, sameConflictSet } from '../public/core.js';

const BUDGET_MS = 1000;

function measure(fn, rounds = 5) {
  const samples = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

test('贴标索引：挪一张到看见冲突编号的中位耗时 < 1 s', () => {
  const seat = new Seat({ sheet: buildTestSheet(), strategy: 'index' });
  const ids = seat.listRequests().map((r) => r.id);
  let k = 0;
  const ms = measure(() => {
    const id = ids[k % ids.length];
    k += 1;
    seat.moveRequest(id, 1, 1);
    const c = seat.conflictsFor('index'); // 临裁读冲突
    seat.moveRequest(id, -1, -1);
    assert.ok(Array.isArray(c));
  });
  console.log(`[验收] 贴标索引 挪样→冲突 ${ms.toFixed(2)} ms`);
  assert.ok(ms < BUDGET_MS, `贴标索引 ${ms.toFixed(2)} ms ≥ ${BUDGET_MS} ms`);
});

test('外框扫描：挪一张到看见冲突编号的中位耗时 < 1 s', () => {
  const seat = new Seat({ sheet: buildTestSheet(), strategy: 'segments' });
  const ids = seat.listRequests().map((r) => r.id);
  let k = 0;
  const ms = measure(() => {
    const id = ids[k % ids.length];
    k += 1;
    seat.moveRequest(id, 1, 1);
    const c = seat.conflictsFor('segments');
    seat.moveRequest(id, -1, -1);
    assert.ok(Array.isArray(c));
  });
  console.log(`[验收] 外框扫描 挪样→冲突 ${ms.toFixed(2)} ms`);
  assert.ok(ms < BUDGET_MS, `外框扫描 ${ms.toFixed(2)} ms ≥ ${BUDGET_MS} ms`);
});

test('两套引擎一次完整对拍 < 1 s，且能看到全部冲突编号', () => {
  const seat = new Seat({ sheet: buildTestSheet() });
  const t0 = performance.now();
  const both = seat.conflictsBoth();
  const ms = performance.now() - t0;
  assert.equal(both.agree, true);
  assert.equal(both.index.length, 24);
  console.log(`[验收] 整卷对拍 贴标 ${both.indexMs.toFixed(2)} ms + 外框 ${both.segmentsMs.toFixed(2)} ms = ${ms.toFixed(2)} ms`);
  assert.ok(ms < BUDGET_MS);
});

test('挪样后两套引擎与参考实现同时一致（含每次冲突编号可见）', () => {
  const seat = new Seat({ sheet: buildTestSheet() });
  let s = 999;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const ids = seat.listRequests().map((r) => r.id);
  for (let step = 0; step < 40; step++) {
    const id = ids[Math.floor(rnd() * ids.length)];
    seat.moveRequest(id, Math.floor(rnd() * 3) - 1, Math.floor(rnd() * 3) - 1);
    const both = seat.conflictsBoth();
    assert.equal(both.agree, true, `step ${step}`);
    assert.ok(sameConflictSet(both.index, oracleConflicts(seat.listRequests())), `step ${step} 参考对拍`);
  }
});
