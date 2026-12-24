'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const IO = require('../io.js');
const {harness, archiveEntries, syntheticRecording} = require('./app-harness.cjs');

const apis = ['B', 'saveCurrentRecord', 'switchRecording', 'importFiles', 'exportAnalysisBundle', 'estimateCurrentBaseline'];
const fixtures = new Map();
function batchHarness() {
  const h = harness({recording:false, expose:apis});
  for (const name of apis) assert.ok(h.app[name], `Missing app API: ${name}`);
  return h;
}
function txtFile(name, options = {}) {
  const key = JSON.stringify(options);
  if (!fixtures.has(key)) {
    const r = syntheticRecording(options), offset = options.offset || 0, start = options.timeOffset || 0;
    const rows = new Array(r.voltage.length);
    for (let i = 0; i < rows.length; i++) rows[i] = `${start + i * r.dt}\t${r.voltage[i] + offset}`;
    fixtures.set(key, rows.join('\n'));
  }
  return {name, text:async () => fixtures.get(key)};
}
function invalidFile(name = '읽기 실패.txt') { return {name, text:async () => 'not recording data'}; }
function hashVoltage(recording) {
  if (!recording) return null;
  const values = recording.voltage;
  return crypto.createHash('sha256').update(Buffer.from(values.buffer, values.byteOffset, values.byteLength)).digest('hex');
}
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '');
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (ch === ',' && !quoted) { row.push(cell); cell = ''; }
    else if (ch === '\n' && !quoted) { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  const header = rows.shift();
  return rows.map(values => Object.fromEntries(header.map((key, i) => [key, values[i]])));
}
function readABF(bytes, name) {
  // parseABF accepts ArrayBuffer; do not accidentally expose Buffer's pooled backing bytes.
  return IO.parseABF(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), {name});
}
function assertRawRoundTrip(bytes, source, name) {
  const restored = readABF(bytes, name);
  assert.equal(restored.voltage.length, source.voltage.length);
  assert.equal(restored.sampleRate, source.sampleRate);
  assert.equal(restored.units, 'mV');
  assert.equal(restored.isContinuous, true);
  let maxError = 0;
  for (let i = 0; i < source.voltage.length; i++) maxError = Math.max(maxError, Math.abs(restored.voltage[i] - source.voltage[i]));
  assert.ok(maxError <= restored.quantizationStep / 2 + 1e-9, `ABF must contain raw voltage, error=${maxError}`);
}
function reviewedState(h) {
  h.app.saveCurrentRecord();
  return JSON.stringify({
    active:h.app.B.currentId,
    records:Array.from(h.app.B.records, entry => ({
      id:entry.id, name:entry.name, stage:entry.stage, error:entry.error, draft:entry.draft,
      raw:hashVoltage(entry.state.recording),
      state:Object.fromEntries(['settings', 'baselineEstimate', 'baselineOrigin', 'selectedId', 'selectedReference',
        'reference', 'referenceName', 'viewStart', 'viewWidth', 'mode', 'dirty', 'unsaved', 'undo', 'audit',
        'autoEJP', 'autoMini'].map(key => [key, entry.state[key]])),
      ejp:entry.state.ejp?.events, mini:entry.state.mini?.events
    }))
  });
}

test('all-recording analysis bundle includes inactive and analysis-failed raw recordings, and reports parse failures', async () => {
  const h = batchHarness(), {app} = h;
  await app.importFiles([txtFile('첫 샘플.txt'), invalidFile(), txtFile('짧은 샘플.txt', {duration:62, ejpTimes:[]}), txtFile('다른 샘플.txt', {offset:20})]);
  const [first, bad, short, last] = app.B.records;
  assert.equal(short.stage, 'analysis-failed');
  assert.ok(short.state.recording);
  app.switchRecording(bad.id); app.updateButtons();
  assert.equal(h.element('export-analysis-files').disabled, true);
  assert.equal(h.element('batch-analysis-files').disabled, false, 'Batch export is usable even if selected file is unreadable');
  const before = reviewedState(h);
  await app.exportAnalysisBundle(true);
  assert.equal(h.downloads.length, 1);
  const entries = archiveEntries(h.downloads[0]), manifest = parseCSV(entries.get('manifest.csv').toString('utf8'));
  const raw = manifest.filter(row => row.Output === 'Raw ABF');
  assert.deepEqual(raw.map(row => row.Recording), ['첫 샘플.txt', '읽기 실패.txt', '짧은 샘플.txt', '다른 샘플.txt']);
  assert.deepEqual(raw.map(row => row.Status), ['saved', 'unavailable', 'saved', 'saved']);
  assert.ok(raw[1].Details); assert.equal(raw[1].File, '');
  for (const [entry, row] of [[first, raw[0]], [short, raw[2]], [last, raw[3]]]) {
    assert.equal(row.File, `원본 ABF/${entry.name.replace(/\.txt$/, '')}.abf`);
    assert.ok(entries.has(row.File));
    assertRawRoundTrip(entries.get(row.File), entry.state.recording, row.File);
  }
  const summary = parseCSV(entries.get('전체 기록 요약.csv').toString('utf8'));
  assert.deepEqual(summary.map(row => row.Recording), raw.map(row => row.Recording));
  assert.deepEqual(summary.map(row => row.Status), ['ready', 'parse-failed', 'analysis-failed', 'ready']);
  for (const row of summary.slice(1, 3)) { assert.equal(row['EJP (mV)'], ''); assert.ok(row.Error); }
  for (const row of manifest.filter(row => row.Recording === short.name && row.Output !== 'Raw ABF')) {
    assert.equal(row.Status, 'unavailable'); assert.ok(row.Details);
  }
  assert.match(entries.get('README.txt').toString('utf8'), /원본 ABF/);
  assert.equal(reviewedState(h), before);
});

test('duplicate Korean filenames produce separate ABFs without overwriting either raw recording', async () => {
  const h = batchHarness(), {app} = h;
  await app.importFiles([txtFile('한글 샘플.txt'), txtFile('한글 샘플.txt', {offset:-25})]);
  await app.exportAnalysisBundle(true);
  const entries = archiveEntries(h.downloads.at(-1)), manifest = parseCSV(entries.get('manifest.csv').toString('utf8'));
  const raw = manifest.filter(row => row.Output === 'Raw ABF');
  assert.deepEqual(raw.map(row => row.File), ['원본 ABF/한글 샘플.abf', '원본 ABF/한글 샘플 (2).abf']);
  for (let i = 0; i < 2; i++) assertRawRoundTrip(entries.get(raw[i].File), app.B.records[i].state.recording, raw[i].File);
  assert.notDeepEqual(entries.get(raw[0].File), entries.get(raw[1].File));
  assert.equal(parseCSV(entries.get('전체 기록 요약.csv').toString('utf8')).length, 2);
});

test('all failed raw ABF conversions still export reports and available analysis without changing review state', async () => {
  const h = batchHarness(), {app} = h;
  await app.importFiles([invalidFile(), txtFile('1초부터 시작.txt', {timeOffset:1})]);
  const shifted = app.B.records[1];
  assert.ok(shifted.state.recording, 'Nonzero-time TXT parses successfully');
  assert.equal(shifted.state.recording.startTime, 1);
  app.switchRecording(shifted.id);
  const before = reviewedState(h);
  await app.exportAnalysisBundle(true);
  const entries = archiveEntries(h.downloads.at(-1)), manifest = parseCSV(entries.get('manifest.csv').toString('utf8'));
  const raw = manifest.filter(row => row.Output === 'Raw ABF');
  assert.equal(raw.length, 2);
  assert.ok(raw.every(row => row.Status === 'unavailable' && row.Details && row.File === ''));
  assert.match(raw[1].Details, /0초/);
  assert.equal([...entries.keys()].some(name => name.startsWith('원본 ABF/')), false);
  assert.ok(entries.has('README.txt')); assert.ok(entries.has('전체 기록 요약.csv'));
  assert.ok(entries.has('mEJP CSV/1초부터 시작_mEJP.csv'));
  assert.ok(entries.has('JSON/1초부터 시작_analysis_info.json'));
  assert.ok(manifest.some(row => row.Recording === shifted.name && row.Output === 'mEJP time/amplitude' && row.Status === 'saved'));
  const summary = parseCSV(entries.get('전체 기록 요약.csv').toString('utf8'));
  assert.deepEqual(summary.map(row => row.Status), ['parse-failed', 'ready']);
  assert.equal(app.S.busy, false);
  assert.equal(reviewedState(h), before);
});

test('analysis bundle download preserves active and inactive manual reviews, undo, unsaved flags and draft inputs', async () => {
  const h = batchHarness(), {app, element} = h;
  await app.importFiles([txtFile('검토 A.txt'), txtFile('검토 B.txt', {offset:8})]);
  const [a, b] = app.B.records;
  assert.ok(app.S.mini.events.length);
  app.toggleEvent(app.S.mini.events[0].id, false);
  app.S.referenceName = 'A.ASC'; app.S.reference = [{id:'reference-A', time:5, amplitude:.8, baseline:-67.06, accepted:true}];
  element('ejp-baseline').value = '-66.8'; element('ejp-start').value = 'unfinished';
  app.switchRecording(b.id);
  const event = app.S.mini.events[0];
  app.S.selectedId = event.id; element('baseline-value').value = event.baseline + .05; app.applyBaseline();
  app.S.viewStart = 7; app.S.viewWidth = .7;
  element('mini-start').value = 'draft'; element('mini-end').value = '64';
  const before = reviewedState(h);
  await app.exportAnalysisBundle(true);
  const entries = archiveEntries(h.downloads.at(-1));
  assert.equal([...entries.keys()].filter(name => name.startsWith('원본 ABF/')).length, 2);
  assert.equal(parseCSV(entries.get('전체 기록 요약.csv').toString('utf8')).length, 2);
  assert.equal(reviewedState(h), before);
  assert.equal(app.B.currentId, b.id);
  app.switchRecording(a.id);
  assert.equal(app.S.unsaved, true); assert.equal(app.S.mini.events[0].accepted, false);
  assert.equal(element('ejp-start').value, 'unfinished');
  app.undo(); assert.equal(app.S.mini.events[0].accepted, true);
});

test('each imported recording gets its own automatic baseline, and manual overrides survive switching and append', async () => {
  const h = batchHarness(), {app, element} = h;
  await app.importFiles([txtFile('탈분극.txt', {offset:12}), txtFile('과분극.txt', {offset:-30})]);
  const [a, b] = app.B.records;
  assert.ok(Math.abs(app.S.settings.ejp.baseline - (-55.06)) <= .02);
  assert.equal(app.S.ejp.events.length, 3);
  element('ejp-detection-mode').value = '0';
  element('ejp-baseline').value = '-54.5'; app.analyze();
  const manualAmplitude = app.S.ejp.events[0].amplitude;
  app.switchRecording(b.id);
  const baselineB = app.S.settings.ejp.baseline;
  assert.ok(Math.abs(baselineB - (-97.06)) <= .02);
  assert.equal(Number(element('ejp-baseline').value), baselineB);
  assert.equal(app.S.ejp.events.length, 3);
  app.switchRecording(a.id);
  assert.equal(Number(element('ejp-baseline').value), -54.5);
  app.analyze();
  assert.equal(app.S.settings.ejp.baseline, -54.5);
  assert.equal(app.S.ejp.events[0].amplitude, manualAmplitude);
  await app.importFiles([txtFile('새 샘플.txt', {offset:6})]);
  assert.equal(app.B.currentId, a.id);
  assert.equal(app.S.settings.ejp.baseline, -54.5);
  app.switchRecording(app.B.records[2].id);
  assert.ok(Math.abs(app.S.settings.ejp.baseline - (-61.06)) <= .02);
  assert.equal(app.S.ejp.events.length, 3);
  app.switchRecording(b.id); assert.equal(app.S.settings.ejp.baseline, baselineB);
});

test('estimating detection baseline stages the input and leaves local EJP amplitude unchanged after reanalysis', async () => {
  const h = batchHarness(), {app, element} = h;
  await app.importFiles([txtFile('재추정.txt'), txtFile('유지.txt', {offset:15})]);
  const [a, b] = app.B.records;
  element('ejp-detection-mode').value = '0';
  element('ejp-baseline').value = '-64.06'; app.analyze();
  const oldAmplitude = app.S.ejp.events[0].amplitude;
  app.estimateCurrentBaseline();
  const estimated = Number(element('ejp-baseline').value);
  assert.ok(Math.abs(estimated - (-67.06)) <= .02);
  assert.equal(app.S.settings.ejp.baseline, -64.06);
  assert.equal(app.S.ejp.events[0].amplitude, oldAmplitude);
  app.switchRecording(b.id);
  assert.ok(Math.abs(app.S.settings.ejp.baseline - (-52.06)) <= .02);
  app.switchRecording(a.id);
  assert.equal(Number(element('ejp-baseline').value), estimated);
  assert.equal(app.S.settings.ejp.baseline, -64.06);
  app.analyze();
  assert.equal(app.S.settings.ejp.baseline, estimated);
  assert.equal(app.S.ejp.events[0].amplitude, oldAmplitude);
  assert.equal(app.S.ejp.events[0].detectionBaseline,estimated);
});

test('EJP search ranges persist for their recording and do not leak into a newly imported recording', async () => {
  const h = batchHarness(), {app, element} = h;
  await app.importFiles([txtFile('범위 A.txt'), txtFile('범위 B.txt', {offset:10})]);
  const [a, b] = app.B.records;
  element('ejp-start').value = '65'; element('ejp-end').value = '69'; app.analyze();
  assert.equal(app.S.ejp.events.length, 2);
  assert.deepEqual(Array.from(app.S.ejp.events, e => e.time), [66, 68]);
  app.switchRecording(b.id);
  assert.equal(element('ejp-start').value, ''); assert.equal(element('ejp-end').value, '');
  assert.equal(app.S.ejp.events.length, 3);
  app.switchRecording(a.id);
  assert.equal(element('ejp-start').value, '65'); assert.equal(element('ejp-end').value, '69');
  assert.equal(app.S.settings.ejp.rangeStart, 65); assert.equal(app.S.settings.ejp.rangeEnd, 69);
  app.analyze(); assert.equal(app.S.ejp.events.length, 2);
  await app.importFiles([txtFile('범위 C.txt', {offset:-10})]);
  assert.equal(app.B.currentId, a.id);
  assert.equal(element('ejp-start').value, '65');
  app.switchRecording(app.B.records[2].id);
  assert.equal(element('ejp-start').value, ''); assert.equal(element('ejp-end').value, '');
  assert.equal(app.S.ejp.events.length, 3);
});
