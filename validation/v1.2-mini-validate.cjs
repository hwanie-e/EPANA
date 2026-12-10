'use strict';
// Reference labels are used here ONLY for comparison, never by analyzeMini.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const IO = require('../io.js'), A = require('../analysis.js');
const ROOT = path.resolve(__dirname, '../..');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const average = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const RULE = Object.freeze({detectorVersion: 2, minShapeScore: 0.75, minRiseCoherence: 0.35, minRiseSNR: 6, minRiseContrast: 0.4});
const SCREEN_POLICY = 'reject only when at least two of three local-rise checks fail';
const development = [1, 2, 4, 5], heldOut = [6, 7];
const phase = process.argv[2] || 'development';
const lockPath = path.join(__dirname, 'v1.2-mini-rule-lock.json');
if (!['development', 'lock', 'all'].includes(phase)) throw Error('Use development, lock, or all.');
if (phase === 'lock') {
  const dev = read(path.join(__dirname, 'v1.2-mini-development.json'));
  assert.deepEqual(dev.rule, RULE);
  if (fs.existsSync(lockPath) && read(lockPath).screenPolicy === SCREEN_POLICY) throw Error('Final rule lock already exists.');
  fs.writeFileSync(lockPath, JSON.stringify({lockedAt: new Date().toISOString(), development, reservedButPreviouslyExposed: heldOut, rule: RULE, screenPolicy: SCREEN_POLICY,
    selection: 'Development recordings 1/2/4/5 plus previously examined 10min_4 regression guardrail. Compared rejecting two failed checks versus removing the SNR gate. Two-failure rule preserved development recall above 85% and prior-example recall above 80%, without changing raw amplitude cutoff.',
    evaluationHistory: 'An initial stricter all-three-pass trial exposed 6/7 and caused 60% recall on 10min_4. It was rejected. The final rule was selected on 1/2/4/5 plus 10min_4, then 6/7 were rechecked. Consequently no final figures are unseen or independent holdout validation.',
    developmentReportSHA256: sha(fs.readFileSync(path.join(__dirname, 'v1.2-mini-development.json'))),
    amplitudePolicy: 'Raw unfiltered peak minus raw baseline, minimum 0.25 mV; unchanged. No reference labels or record identity enter the detector.'}, null, 2));
  console.log('Rule locked.'); process.exit(0);
}
if (phase === 'all') { assert.deepEqual(read(lockPath).rule, RULE); assert.equal(read(lockPath).screenPolicy, SCREEN_POLICY, 'Lock the final policy before rechecking reserved files.'); }
const brief = (result, reference) => {
  const c = A.compareEvents(result.events, reference, {toleranceMs: 5});
  return {count: c.autoCount, referenceCount: c.referenceCount, matched: c.truePositive,
    automaticOnly: c.unmatchedAuto.length, referenceOnly: c.unmatchedReference.length,
    precision: c.precision, recall: c.recall, f1: c.f1,
    meanAmplitude_mV: result.mean, frequency_Hz: result.frequency,
    matchedAmplitudeMAE_mV: c.mae, matchedAmplitudeBias_mV: c.meanAmplitudeError};
};
function aggregate(rows, key) {
  const r = {recordings: rows.length, count: 0, referenceCount: 0, matched: 0, automaticOnly: 0, referenceOnly: 0};
  for (const row of rows) for (const field of ['count', 'referenceCount', 'matched', 'automaticOnly', 'referenceOnly']) r[field] += row[key][field];
  r.precision = r.count ? r.matched / r.count : null; r.recall = r.referenceCount ? r.matched / r.referenceCount : null;
  r.f1 = r.precision + r.recall ? 2 * r.precision * r.recall / (r.precision + r.recall) : 0;
  r.meanRecordingAmplitude_mV = average(rows.map(x => x[key].meanAmplitude_mV));
  r.meanRecordingFrequency_Hz = average(rows.map(x => x[key].frequency_Hz));
  return r;
}
const rows = [];
for (const num of phase === 'all' ? [...development, ...heldOut] : development) {
  const resultPath = path.join(ROOT, `analysis-2026-12-07-0min/records/0min_${num}/result.json`);
  const comparisonPath = path.join(ROOT, `comparison-2026-12-07-0min/records/0min_${num}/comparison.json`);
  const old = read(resultPath), previousComparison = read(comparisonPath);
  const inputPath = path.join(ROOT, 'analysis-2026-12-07-0min/inputs', old.source.name);
  const input = fs.readFileSync(fs.existsSync(inputPath) ? inputPath : old.source.path);
  const recording = IO.parseText(input.toString('utf8'), {timeUnit: 's', name: old.source.name});
  const reference = previousComparison.manual.eligible;
  const before = A.analyzeMini(recording, {...old.settings.mini, detectorVersion: 1});
  const after = A.analyzeMini(recording, {...old.settings.mini, ...RULE});
  assert.equal(before.events.length, old.mini.events.length, 'Legacy count changed: ' + num);
  assert.deepEqual(before.events.map(e => [e.time, e.amplitude, e.baseline, e.peak]), old.mini.events.map(e => [e.time, e.amplitude, e.baseline, e.peak]), 'Legacy measurements changed: ' + num);
  const oldById = new Map(before.events.map(e => [e.id, e]));
  for (const event of after.events) {
    const legacy = oldById.get(event.id);
    assert.ok(legacy, 'V2 must only screen existing candidates, not manufacture events.');
    assert.equal(event.amplitude, legacy.amplitude); assert.equal(event.baseline, legacy.baseline); assert.equal(event.peak, legacy.peak);
  }
  const rejected = after.candidates.filter(e => oldById.has(e.id) && e.rejectionReasons.length);
  const reasons = {};
  for (const event of rejected) for (const reason of event.rejectionReasons) reasons[reason] = (reasons[reason] || 0) + 1;
  rows.push({recording: '0min_' + num, split: development.includes(num) ? 'development' : 'reserved-first-pass-then-rechecked-after-exposure',
    inputName: old.source.name, inputSHA256: sha(input), referenceASC_SHA256: previousComparison.source.manualSHA256,
    frozenResultSHA256: sha(fs.readFileSync(resultPath)), frozenComparisonSHA256: sha(fs.readFileSync(comparisonPath)),
    settings: after.settings, legacyExactlyReproduced: true, sharedRawMeasurementsUnchanged: true,
    manual: {count: reference.length, meanAmplitude_mV: average(reference.map(e => e.amplitude)), frequency_Hz: reference.length / 60},
    before: brief(before, reference), after: brief(after, reference),
    newlyRejectedCount: rejected.length, newlyRejectedReasonsNotMutuallyExclusive: reasons,
    afterEvents: after.events.map(e => ({id: e.id, time: e.time, amplitude: e.amplitude, baseline: e.baseline,
      shapeScore: e.shapeScore, riseCoherence: e.riseCoherence, riseSNR: e.riseSNR, riseContrast: e.riseContrast})),
    afterReferenceOnly: A.compareEvents(after.events, reference, {toleranceMs: 5}).unmatchedReference.map(e => ({id: e.id, time: e.time, amplitude: e.amplitude}))});
}
const groups = {};
for (const [name, selected] of [['development', rows.filter(x => x.split === 'development')], ['reservedRechecked', rows.filter(x => x.split !== 'development')], ['all', rows]]) {
  if (selected.length) groups[name] = {before: aggregate(selected, 'before'), after: aggregate(selected, 'after')};
}
let priorExample = null;
if (phase === 'all') {
  globalThis.EphysIO = IO; require('./example-data.js'); const ex = globalThis.EphysExample;
  const reference = ex.referenceEvents.filter(e => e.time >= 3 && e.time < 63 && e.amplitude >= .25);
  const before = A.analyzeMini(ex.recording, {...ex.settings.mini, detectorVersion: 1});
  const after = A.analyzeMini(ex.recording, {...ex.settings.mini, ...RULE});
    priorExample = {recording: ex.recording.name, status: 'Previously examined 10min_4 example; used as a regression guardrail during final selection, not independent validation.',
    manual: {count: reference.length, meanAmplitude_mV: average(reference.map(e => e.amplitude)), frequency_Hz: reference.length / 60},
    before: brief(before, reference), after: brief(after, reference)};
}
const report = {generatedAt: new Date().toISOString(), phase, rule: RULE, screenPolicy: SCREEN_POLICY, development, reservedButPreviouslyExposed: heldOut,
  comparisonPolicy: {windowSeconds: [3, 63], endExclusive: true, minimumAmplitude_mV: .25, matchingToleranceMs: 5, matching: 'ordered one-to-one maximum-count then minimum-time-error'},
  amplitudePolicy: 'Raw, unfiltered peak minus fixed pre-peak baseline. Screening changes event selection only.',
  ruleLock: phase === 'all' ? read(lockPath) : null, groups, recordings: rows, priorExample,
  limitations: [
    'Automatic-only means unmatched to the supplied manual ASC, not a proven false positive.',
    'The four development recordings plus prior 10min_4 guided final selection. Recordings 6/7 were reserved for the first strict trial, but were already exposed before the final rule; final results are rechecks, not unseen validation. All supplied recordings were previously reviewed in this project.',
    'More conservative screening can miss small, noisy, slow, or overlapping true events. Raw amplitude is unchanged for shared events, but selection can increase the mean amplitude.',
    'The retained 15 ms local-maximum radius and shape window can merge or reject overlapping events; manual add/exclude and baseline correction remain necessary.',
    'The 0min_1 continuous-prefix copy removes a late recording gap after the analysis window; it does not change 3–63 s.',
    'All automatic results are unreviewed proposals; do not treat their frequency or quantal content as final measurements.'
  ]};
const out = path.join(__dirname, phase === 'all' ? 'v1.2-mini-report.json' : 'v1.2-mini-development.json');
fs.writeFileSync(out, JSON.stringify(report, null, 2));
if (phase === 'all') {
  const csvCell = v => '"' + String(v == null ? '' : v).replaceAll('"', '""') + '"';
  const tableRows = [['Recording', 'Role', 'Method', 'Count', 'Reference count', 'Matched', 'Automatic only', 'Reference only', 'Precision', 'Recall', 'F1', 'Mean amplitude (mV)', 'Frequency (Hz)']];
  for (const row of [...rows, {...priorExample, split: 'regression-guardrail/development'}]) {
    tableRows.push([row.recording, row.split, 'Manual', row.manual.count, row.manual.count, '', '', '', '', '', '', row.manual.meanAmplitude_mV, row.manual.frequency_Hz]);
    for (const key of ['before', 'after']) { const r = row[key]; tableRows.push([row.recording, row.split, key, r.count, r.referenceCount, r.matched, r.automaticOnly, r.referenceOnly, r.precision, r.recall, r.f1, r.meanAmplitude_mV, r.frequency_Hz]); }
  }
  fs.writeFileSync(path.join(__dirname, 'v1.2-mini-comparison.csv'), '\ufeff' + tableRows.map(row => row.map(csvCell).join(',')).join('\r\n'));
  const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const f = (v, n = 3) => Number.isFinite(v) ? v.toFixed(n) : '—', percent = v => f(v * 100, 1) + '%';
  function comparisonTable(selected) {
    return '<div class="scroll"><table><thead><tr><th>샘플</th><th>분석</th><th>개수</th><th>참조 일치</th><th>자동에만</th><th>참조에만</th><th>일치율</th><th>검출률</th><th>평균 진폭<br>mV</th><th>빈도<br>Hz</th></tr></thead><tbody>' + selected.map(row => {
      const manual = `<tr><th rowspan="3">${esc(row.recording)}</th><td>수동 ASC</td><td>${row.manual.count}</td><td colspan="5">비교 기준</td><td>${f(row.manual.meanAmplitude_mV)}</td><td>${f(row.manual.frequency_Hz)}</td></tr>`;
      return manual + ['before', 'after'].map(key => { const r = row[key]; return `<tr class="${key}"><td>${key === 'before' ? '이전 v1' : '개선 v2'}</td><td>${r.count}</td><td>${r.matched}</td><td>${r.automaticOnly}</td><td>${r.referenceOnly}</td><td>${percent(r.precision)}</td><td>${percent(r.recall)}</td><td>${f(r.meanAmplitude_mV)}</td><td>${f(r.frequency_Hz)}</td></tr>`; }).join('');
    }).join('') + '</tbody></table></div>';
  }
  const total = groups.all, developmentGroup = groups.development, reserved = groups.reservedRechecked;
  const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>mEJP v1.2 검출 개선 검증</title><style>body{font:16px/1.65 system-ui,'Malgun Gothic',sans-serif;background:#eef3f7;color:#193448;margin:0}main{max-width:1250px;margin:30px auto;background:white;padding:32px;border-radius:14px}h1{font-size:29px}h2{font-size:22px;margin-top:34px}table{width:100%;border-collapse:collapse;font-size:14px}td,th{padding:9px;text-align:right;border-bottom:1px solid #dce6ed}th:first-child,td:nth-child(2){text-align:left}thead{background:#edf4f8}.after{background:#eff9f5}.note{padding:18px;background:#fff5df;border-left:4px solid #c99432}.scroll{overflow-x:auto}a{color:#087f88}.cards{display:flex;gap:16px;flex-wrap:wrap}.cards div{background:#edf6f6;padding:16px;flex:1;min-width:220px}.cards strong{display:block;font-size:25px}@media(max-width:600px){main{padding:15px;margin:0}}</style><main>
  <p>2026-12-07 · Ephys Review v1.2 · 자동 검출 결과, 수동 검토 전</p><h1>mEJP 과다 검출 감소와 민감도 비교</h1>
  <p>기존 모양 판정에 상승 구간의 일관성·잡음 대비 빠른 상승·진폭 대비 빠른 상승을 추가했습니다. <b>세 기준 중 두 개 이상 부족할 때만 제외</b>합니다. 최소 진폭 0.25 mV와 필터를 적용하지 않은 peak−baseline 측정은 그대로 유지합니다.</p>
  <div class="cards"><div>여섯 샘플 자동에만 존재<strong>${total.before.automaticOnly} → ${total.after.automaticOnly}개</strong>${percent(1-total.after.automaticOnly/total.before.automaticOnly)} 감소</div><div>자동 중 수동 참조 일치율<strong>${percent(total.before.precision)} → ${percent(total.after.precision)}</strong>precision</div><div>수동 참조 검출률<strong>${percent(total.before.recall)} → ${percent(total.after.recall)}</strong>recall · 일부 이벤트 추가 검토 필요</div></div>
  <p class="note"><b>수동 검토가 필요한 자동 후보입니다.</b> ‘자동에만’은 확정 오검출이 아닙니다. 과다 검출은 줄었지만 작은 이벤트·잡음이 섞인 이벤트·겹친 이벤트가 누락될 수 있습니다. 선택되는 이벤트가 달라져 평균 진폭이 올라갈 수 있으며, 같은 이벤트의 실제 진폭 계산은 바뀌지 않았습니다.</p>
  <h2>비교 조건과 개발·검증의 구분</h2><p>3–63초, 수동 ASC 진폭 ≥0.25 mV, peak 시각 ±5 ms의 일대일 대응입니다. 0min 1·2·4·5를 개발에 사용하고, 이전 10min 4는 민감도 회귀 점검에 사용했습니다. 0min 6·7은 첫 시도에 보류했다가 확인한 기록이며, 최종 기준에서는 <b>이미 확인한 자료의 재검증</b>입니다. 따라서 아래 결과를 미지 데이터나 독립 실험에 대한 성능으로 해석하지 않습니다.</p>
  <p>처음 검토한 더 엄격한 기준은 이전 10min 4의 검출률을 크게 낮춰 채택하지 않았습니다. 최종 기준은 개발 샘플과 이전 예제에서 민감도를 확인한 뒤 정했고, 6·7에서 추가 조정하지 않았습니다. 검출 코드에 수동 이벤트 위치나 샘플 이름은 입력하지 않습니다.</p>
  <h2>개발 샘플: 0min 1·2·4·5</h2><p>일치율 ${percent(developmentGroup.before.precision)} → ${percent(developmentGroup.after.precision)}, 검출률 ${percent(developmentGroup.before.recall)} → ${percent(developmentGroup.after.recall)}.</p>${comparisonTable(rows.filter(x => x.split === 'development'))}
  <h2>처음 보류했다가 재검증한 샘플: 0min 6·7</h2><p>일치율 ${percent(reserved.before.precision)} → ${percent(reserved.after.precision)}, 검출률 ${percent(reserved.before.recall)} → ${percent(reserved.after.recall)}. 최종 기준에 대한 독립 검증 세트는 아닙니다.</p>${comparisonTable(rows.filter(x => x.split !== 'development'))}
  <h2>이전 예제 회귀 점검: 10min 4</h2><p>최종 기준 선택 시 민감도 점검에 사용했습니다. 이 예제 역시 새 검증 자료가 아닙니다.</p>${comparisonTable([priorExample])}
  <h2>재현성과 한계</h2><p>기존 검출기 v1은 여섯 샘플의 저장된 이벤트 위치·peak·baseline·진폭을 모두 정확히 재현했습니다. v2에서 계속 선택된 이벤트는 이 측정값이 완전히 같습니다. 0min 1은 분석 구간 이후의 시간 공백을 제외한 연속 앞부분을 사용했으며 3–63초는 바뀌지 않았습니다. 기본 15 ms peak 범위는 가까운 이벤트를 합칠 수 있으므로 수동 추가와 baseline 수정이 필요할 수 있습니다.</p>
  <p>고정 기준: 기존 template ≥0.75, 국소 상승 일관성 ≥0.35, 4 ms 상승/국소 잡음 ≥6, 6 ms 상승/진폭 ≥0.4. 세 상승 기준 중 두 개 이상 실패할 때 자동 제외하며, 한 개만 실패하면 검토 표시를 남깁니다. 이러한 검토 표시는 수동 추가·수정 기능을 제한하지 않습니다.</p>
  <p><a href="v1.2-mini-comparison.csv">샘플별 비교 표</a> · <a href="v1.2-mini-report.json">전체 수치와 설정</a> · <a href="../index.html">분석 프로그램</a></p></main></html>`;
  fs.writeFileSync(path.join(__dirname, 'v1.2-mini-report.html'), html);
}
console.log(JSON.stringify({phase, groups, recordings: rows.map(({recording, split, manual, before, after}) => ({recording, split, manual, before, after})), priorExample}, null, 2));
