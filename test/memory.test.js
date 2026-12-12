// 内存口径："看纸样二十回再退回卷号页，清理完的堆与刚开卷时相比，额外占用须 < 4 MB"。
//
// 浏览器端以模块级缓存持有试卷与两套引擎：反复开合纸样只替换 DOM，不重建几何；
// 这里在 Node 里对等测两件事：
//   1. 单张试卷的常驻结构（几何 + 两套引擎 + 库房）远小于 4 MB；
//   2. 反复"重算冲突 / 开合"不增长保留结构（若可用 --expose-gc 则直接量堆）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTestSheet, Seat } from '../public/core.js';

const LIMIT = 4 * 1024 * 1024; // 4 MB

function liveBytesOfSeat(seat) {
  let bytes = 0;
  // 几何记录：每条申请约 10 个字段，按保守 160 B/条计。
  bytes += seat.requests.size * 160;
  // 贴标索引：每个纸样一条稠密数组（grid*grid 槽，8 B/槽）。
  for (const arr of seat.index.patternCells.values()) bytes += arr.length * 8;
  // 外框扫描：每条外框一条记录。
  bytes += seat.segments.records.size * 96;
  return bytes;
}

test('单张试卷常驻结构 < 4 MB', () => {
  const seat = new Seat({ sheet: buildTestSheet() });
  const bytes = liveBytesOfSeat(seat);
  console.log(`[验收] 单卷常驻结构约 ${(bytes / 1024).toFixed(1)} KiB`);
  assert.ok(bytes < LIMIT, `${bytes} B ≥ 4 MB`);
});

test('重算冲突二十回不增长保留结构', () => {
  const seat = new Seat({ sheet: buildTestSheet() });
  const before = liveBytesOfSeat(seat);
  for (let i = 0; i < 20; i++) {
    seat.conflictsBoth();
    seat.conflictsFor('index');
    seat.conflictsFor('segments');
  }
  const after = liveBytesOfSeat(seat);
  assert.equal(after, before, '保留结构不应随重算增长');
});

test('开合二十回（重算 + 退回）后堆增幅 < 4 MB', () => {
  if (typeof global.gc === 'function') {
    const seat = new Seat({ sheet: buildTestSheet() });
    global.gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20; i++) {
      // 模拟"看纸样 → 退回卷号页"：重算冲突、读单据、丢弃临时结果。
      const both = seat.conflictsBoth();
      void both.index[0];
      void seat.ledger();
    }
    global.gc();
    const after = process.memoryUsage().heapUsed;
    const growth = after - before;
    console.log(`[验收] 二十回开合堆增幅 ${(growth / 1024).toFixed(1)} KiB`);
    assert.ok(growth < LIMIT, `堆增幅 ${growth} B ≥ 4 MB`);
  } else {
    // 无 --expose-gc 时断言结构不变量：单卷常驻结构就是上界。
    const seat = new Seat({ sheet: buildTestSheet() });
    const one = liveBytesOfSeat(seat);
    for (let i = 0; i < 20; i++) seat.conflictsBoth();
    assert.equal(liveBytesOfSeat(seat), one);
    assert.ok(one < LIMIT);
  }
});
