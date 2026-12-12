// 库房口径：整张纸样无冲突才交出；封存的卷退回；挪样只影响新申请；已裁单据按原纸样读回。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTestSheet, Seat } from '../public/core.js';

function fresh() { return new Seat({ sheet: buildTestSheet() }); }

test('干净纸样：任一申请可交给布管员', () => {
  const seat = fresh();
  const res = seat.submit('卷-01-反-03');
  assert.equal(res.ok, true);
  assert.equal(res.document.roll, '卷-01');
  assert.equal(res.document.patternId, '卷-01-反');
});

test('脏纸样：整张任一处冲突即退回，即便所选这张本身没参与冲突', () => {
  const seat = fresh();
  // 卷-01-正 的冲突在 #1/#2、#5/#6、#9/#10、#15/#16；#03 自身不在任何冲突里
  const res = seat.submit('卷-01-正-03');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'CONFLICT');
  assert.ok(res.conflicts.length >= 1);
});

test('冲突涉及到的两张都不能交出', () => {
  const seat = fresh();
  for (const id of ['卷-01-正-01', '卷-01-正-02']) {
    assert.equal(seat.submit(id).code, 'CONFLICT');
  }
});

test('把旁边一张挪进一格后原单退回；挪回后又可交出', () => {
  const seat = fresh();
  const p = '卷-01-反';
  assert.equal(seat.submit(`${p}-03`).ok, true);
  seat.moveRequest(`${p}-04`, -1, 0); // 贴近并重叠 #03
  assert.equal(seat.submit(`${p}-03`).code, 'CONFLICT');
  seat.moveRequest(`${p}-04`, 1, 0); // 挪回原位
  assert.equal(seat.submit(`${p}-03`).ok, true);
});

test('几何位置照旧时封卷同样能退回，而另一卷正常', () => {
  const seat = fresh();
  seat.sealRoll('卷-02');
  // 卷-02-反 是脏版面 -> 若不封卷会因冲突退回；这里应优先因封卷退回
  const sealedRes = seat.submit('卷-02-反-03');
  assert.equal(sealedRes.ok, false);
  assert.equal(sealedRes.code, 'ROLL_SEALED');
  // 另一卷干净版面正常收下
  const other = seat.submit('卷-03-反-03');
  assert.equal(other.ok, true);
});

test('干净版面仅因封卷即退回（几何未变）', () => {
  const seat = fresh();
  // 卷-03-反 是干净版面：不封卷能交出
  assert.equal(new Seat({ sheet: buildTestSheet() }).submit('卷-03-反-03').ok, true);
  // 封卷后同一张、几何照旧，仅因封卷退回
  seat.sealRoll('卷-03');
  const res = seat.submit('卷-03-反-03');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'ROLL_SEALED');
  // 相邻的干净卷不受影响
  assert.equal(seat.submit('卷-01-反-03').ok, true);
});

test('封卷后解封，同一张可再交出', () => {
  const seat = fresh();
  seat.sealRoll('卷-03');
  assert.equal(seat.submit('卷-03-反-03').code, 'ROLL_SEALED');
  seat.unsealRoll('卷-03');
  assert.equal(seat.submit('卷-03-反-03').ok, true);
});

test('已裁单据按原纸样读回：之后挪样不改动快照', () => {
  const seat = fresh();
  const p = '卷-01-反';
  const res = seat.submit(`${p}-03`);
  assert.equal(res.ok, true);
  const doc = res.document;
  const before = doc.snapshot.find((s) => s.no === 3);
  const beforePos = { x: before.x, y: before.y, w: before.w, h: before.h };
  // 裁完后挪动这张
  seat.moveRequest(`${p}-03`, 5, 5);
  const still = doc.snapshot.find((s) => s.no === 3);
  assert.deepEqual({ x: still.x, y: still.y, w: still.w, h: still.h }, beforePos);
  // 快照被冻结
  assert.throws(() => { still.x = 999; }, TypeError);
});

test('后来的移动只影响新申请：新单据记录挪后的坐标', () => {
  const seat = fresh();
  const p = '卷-01-反';
  // #03 (2,28) 下移一格到 (2,29)：与右侧 #04 (10,28) 仍只在 x=10 相接，保持干净
  seat.moveRequest(`${p}-03`, 0, 1);
  assert.equal(seat.conflictsFor('index').filter((c) => c.patternId === p).length, 0);
  const live = seat.requests.get(`${p}-03`);
  const res = seat.submit(`${p}-03`);
  assert.equal(res.ok, true);
  const snap = res.document.snapshot.find((s) => s.no === 3);
  assert.equal(snap.x, live.x);
  assert.equal(snap.y, live.y);
});

test('未知申请退回 UNKNOWN_REQUEST', () => {
  const seat = fresh();
  const res = seat.submit('不存在-01');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UNKNOWN_REQUEST');
});

test('库房记录 current() 指向最近一张单据', () => {
  const seat = fresh();
  seat.submit('卷-01-反-03');
  seat.submit('卷-03-反-05');
  const cur = seat.warehouse.current();
  assert.equal(cur.requestId, '卷-03-反-05');
  assert.equal(seat.ledger().length, 2);
});

test('冻结快照按当张纸样成员（16 张）完整保存', () => {
  const seat = fresh();
  const res = seat.submit('卷-01-反-01');
  assert.equal(res.ok, true);
  assert.equal(res.document.snapshot.length, 16);
});

test('裁过后再挪样：旧单保持原样，挪样只影响新申请', () => {
  const seat = fresh();
  const p = '卷-01-反';
  const first = seat.submit(`${p}-03`);
  assert.equal(first.ok, true);
  const oldSnapX3 = first.document.snapshot.find((s) => s.no === 3).x;

  // 裁完后把 #04 挪进 #03：新申请的几何变了
  seat.moveRequest(`${p}-04`, -1, 0);
  // 旧单仍按原纸样读回
  assert.equal(first.document.snapshot.find((s) => s.no === 3).x, oldSnapX3);
  assert.equal(first.document.snapshot.find((s) => s.no === 4).x, 10);
  // 新申请因新几何而退回
  assert.equal(seat.submit(`${p}-03`).code, 'CONFLICT');

  // 挪回后新申请又能交出，并成为新单据
  seat.moveRequest(`${p}-04`, 1, 0);
  const second = seat.submit(`${p}-03`);
  assert.equal(second.ok, true);
  assert.equal(seat.ledger().length, 2);
  assert.notEqual(first.document.id, second.document.id);
});
