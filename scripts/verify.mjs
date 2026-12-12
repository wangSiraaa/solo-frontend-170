// 语义校验：独立参考实现 + 边界矩阵 + 随机对拍 + 库房口径 + 试卷规格。
// 运行：npm run verify
import { buildTestSheet, Seat, oracleConflicts, sameConflictSet } from '../public/core.js';

let pass = 0;
let fail = 0;
function ok(cond, label, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${label}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

const base = { roll: '卷-T', side: '正', patternId: '卷-T-正' };
const R = (id, x, y, w, h, extra = {}) => ({ id, x, y, w, h, ...base, ...extra });
const conflict = (a, b) => oracleConflicts([a, b]).length === 1;

// ---- 几何边界矩阵 ----
console.log('\n几何口径');
ok(!conflict(R('a', 0, 0, 8, 8), R('b', 8, 0, 8, 8)), '沿经线相接不算');
ok(!conflict(R('a', 0, 0, 8, 8), R('b', 0, 8, 8, 8)), '沿纬线相接不算');
ok(!conflict(R('a', 0, 0, 8, 8), R('b', 8, 8, 8, 8)), '对角相接不算');
ok(conflict(R('a', 0, 0, 8, 8), R('b', 7, 7, 8, 8)), '共覆盖一格算相撞');
ok(conflict(R('a', 0, 0, 20, 20), R('b', 5, 5, 3, 3)), '完全包住要报');
ok(!conflict(R('a', 0, 0, 0, 8), R('b', 0, 0, 8, 8)), '零宽只是标记');
ok(!conflict(R('a', 0, 0, 8, 0), R('b', 0, 0, 8, 8)), '零高只是标记');
ok(!conflict(R('a', 0, 0, 8, 8), R('b', 0, 0, 8, 8, { roll: '卷-U', patternId: '卷-U-正' })), '不同卷同坐标允许');
ok(!conflict(R('a', 0, 0, 8, 8), R('b', 0, 0, 8, 8, { side: '反', patternId: '卷-T-反' })), '翻面同坐标允许');

// ---- 整理后的试卷 ----
console.log('\n试卷规格');
const sheet = buildTestSheet();
ok(sheet.requests.length === 256, '共 256 张申请');
ok(sheet.patterns.length === 16, '共 16 个纸样');
ok(sheet.grid === 64, '64 × 64 格');
ok(sheet.requests.every((r) => r.x >= 0 && r.x < 64 && r.y >= 0 && r.y < 64), '上/左边落在范围内');
ok(sheet.requests.every((r) => r.x + r.w <= 64 && r.y + r.h <= 64 || (r.w === 0 || r.h === 0)), '下/右边让给相邻格');

// ---- 两套引擎 vs 参考实现 ----
console.log('\n两套引擎与参考实现');
const seat = new Seat({ sheet });
const oracle = oracleConflicts([...seat.requests.values()]);
ok(sameConflictSet(oracle, seat.conflictsFor('index')), '贴标索引与参考实现一致');
ok(sameConflictSet(oracle, seat.conflictsFor('segments')), '外框扫描与参考实现一致');
ok(oracle.length === 24, '整卷 24 对冲突编号', String(oracle.length));

// ---- 随机挪样后逐步对拍 ----
console.log('\n随机挪样后对拍');
let seed = 20261212;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const ids = [...seat.requests.keys()];
let allAgree = true;
for (let step = 0; step < 200; step++) {
  const id = ids[Math.floor(rnd() * ids.length)];
  const dx = Math.floor(rnd() * 3) - 1;
  const dy = Math.floor(rnd() * 3) - 1;
  if (dx || dy) seat.moveRequest(id, dx, dy);
  const both = seat.conflictsBoth();
  const ref = oracleConflicts([...seat.requests.values()]);
  if (!both.agree || !sameConflictSet(both.index, ref)) { allAgree = false; break; }
}
ok(allAgree, '200 步随机挪样，两套引擎始终与参考实现一致');

// ---- 越界挪样的极端对拍 ----
console.log('\n越界挪样对拍');
let outAgree = true;
for (let trial = 0; trial < 12 && outAgree; trial++) {
  const s2 = new Seat({ sheet: buildTestSheet() });
  let sd = trial * 7 + 1;
  const r2 = () => { sd = (sd * 1103515245 + 12345) & 0x7fffffff; return sd / 0x7fffffff; };
  const id2 = [...s2.requests.keys()];
  for (let i = 0; i < 200; i++) {
    const id = id2[Math.floor(r2() * id2.length)];
    const dx = Math.floor(r2() * 9) - 4;
    const dy = Math.floor(r2() * 9) - 4;
    if (dx || dy) s2.moveRequest(id, dx, dy);
    if (i % 40 === 0) {
      const both = s2.conflictsBoth();
      if (!both.agree || !sameConflictSet(both.index, oracleConflicts([...s2.requests.values()]))) {
        outAgree = false; break;
      }
    }
  }
}
ok(outAgree, '越界挪样（含移出 64×64）后两套引擎与参考实现仍一致');

// ---- 库房口径 ----
console.log('\n库房口径');
const w = new Seat({ sheet: buildTestSheet() });
ok(w.submit('卷-01-反-03').ok === true, '干净纸样可交出');
ok(w.submit('卷-01-正-03').code === 'CONFLICT', '脏纸样整张退回');
const doc = w.ledger()[0];
const snap3 = doc.snapshot.find((s) => s.no === 3);
const saved = { x: snap3.x, y: snap3.y };
w.moveRequest('卷-01-反-03', 0, 6); // 下移 6 格仍干净
ok(snap3.x === saved.x && snap3.y === saved.y, '已裁单据按原纸样读回，挪样不改它');
ok(w.submit('卷-01-反-03').ok === true, '挪后新申请记录新坐标');

const w2 = new Seat({ sheet: buildTestSheet() });
w2.sealRoll('卷-02');
ok(w2.submit('卷-02-正-03').code === 'ROLL_SEALED', '封卷退回');
ok(w2.submit('卷-03-正-03').ok === true, '另一卷正常');
w2.unsealRoll('卷-02');
ok(w2.submit('卷-02-正-03').ok === true, '解封后可再交出');

const w3 = new Seat({ sheet: buildTestSheet() });
w3.moveRequest('卷-04-反-04', -1, 0);
ok(w3.submit('卷-04-反-03').code === 'CONFLICT', '挪进一格后原单退回');
w3.moveRequest('卷-04-反-04', 1, 0);
ok(w3.submit('卷-04-反-03').ok === true, '挪回后又可交出');

console.log(`\nverify: ${pass} 通过, ${fail} 失败`);
if (fail) process.exitCode = 1;
