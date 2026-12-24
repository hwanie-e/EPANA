'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const fs = require('node:fs'), path = require('node:path');
const IO = require('../io.js'), Analysis = require('../analysis.js');
const {harness, archiveEntries, syntheticRecording, save, asFile} = require('./app-harness.cjs');
const apis = ['B', 'saveCurrentRecord', 'switchRecording', 'importFiles', 'exportAnalysisBundle'];
const fixtureCache = new Map();
function batchHarness() { const h = harness({recording:false, expose:apis}); for (const key of apis) assert.ok(h.app[key], `Missing API ${key}`); return h; }
function txtFile(name, options = {}) {
  const key = JSON.stringify(options);
  if (!fixtureCache.has(key)) {
    const rec = syntheticRecording(options), rows = new Array(rec.voltage.length);
    for (let i = 0; i < rows.length; i++) {
      let voltage = rec.voltage[i];
      if (options.weakEJP && i * rec.dt >= 63) voltage = -67.06 + (voltage + 67.06) * .4;
      rows[i] = `${i * rec.dt}\t${voltage + (options.offset || 0)}`;
    }
    fixtureCache.set(key, rows.join('\n'));
  }
  return {name, text:async () => fixtureCache.get(key)};
}
const malformed = () => ({name:'읽기 실패.txt', text:async () => 'not a recording'});
const bytes = content => Buffer.isBuffer(content) ? content : Buffer.from(content);
const hash = values => crypto.createHash('sha256').update(Buffer.from(values.buffer, values.byteOffset, values.byteLength)).digest('hex');
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, ''); const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') { if (quoted && text[i+1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (ch === ',' && !quoted) { row.push(cell); cell = ''; }
    else if (ch === '\n' && !quoted) { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows;
}
function parseABF(content) { const b = bytes(content); return IO.parseABF(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
function assertMiniCSV(content, events) {
  const rows = parseCSV(bytes(content).toString('utf8')), header = rows.shift();
  assert.equal(header.length, 2); assert.match(header[0], /^Time\s*\(ms\)$/); assert.match(header[1], /^Amplitude\s*\(mV\)$/);
  const expected = Array.from(events).filter(e => e.accepted !== false).sort((a, b) => a.time - b.time);
  assert.equal(rows.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.equal(rows[i].length, 2);
    assert.ok(Math.abs(Number(rows[i][0]) - expected[i].time * 1000) < 1e-8);
    assert.ok(Math.abs(Number(rows[i][1]) - expected[i].amplitude) < 1e-10);
  }
  return rows;
}
function stateDigest(h) {
  h.app.saveCurrentRecord();
  return JSON.stringify({active:h.app.B.currentId, records:Array.from(h.app.B.records, r => ({
    id:r.id, name:r.name, stage:r.stage, error:r.error, draft:r.draft,
    raw:r.state.recording ? hash(r.state.recording.voltage) : null,
    settings:r.state.settings, ejp:r.state.ejp?.events, mini:r.state.mini?.events,
    undo:r.state.undo, audit:r.state.audit, dirty:r.state.dirty, unsaved:r.state.unsaved,
    reference:r.state.reference, referenceName:r.state.referenceName,
    selectedId:r.state.selectedId, viewStart:r.state.viewStart, viewWidth:r.state.viewWidth
  }))});
}
function findBySuffix(entries, suffix) { return [...entries].filter(([name]) => name.endsWith(suffix)); }
function csvRecords(content) {
  const rows = parseCSV(bytes(content).toString('utf8')), header = rows.shift();
  return rows.map(values => Object.fromEntries(header.map((key, i) => [key, values[i]])));
}

test('results offer only all-sample and selected-sample ZIP downloads while review controls remain available', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const buttons = [...html.matchAll(/<button\b[^>]*\bid="((?:export-|batch-)[^"]+)"[^>]*>([^<]*)<\/button>/g)];
  assert.deepEqual(buttons.map(match => [match[1], match[2]]), [
    ['batch-analysis-files', '전체 샘플 분석 파일 (ZIP)'],
    ['export-analysis-files', '선택 샘플 분석 파일 (ZIP)']
  ]);
  assert.match(html, /<button\b[^>]*\bid="save-session"/);
  assert.match(html, /<input\b[^>]*\bid="session-file"/);
  const appSource = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
  for (const id of ['batch-abf', 'batch-summary', 'export-summary', 'export-events', 'export-abf', 'export-ejp-abf', 'export-mini-csv']) {
    assert.equal(html.includes(`id="${id}"`), false, `Removed export control ${id}`);
    assert.equal(appSource.includes(`'${id}'`), false, `Stale app reference to ${id}`);
  }
});

test('both entry points place results above the trace and export actions first in the settings sidebar', () => {
  for (const file of ['index.html', 'EPANA.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)[1];
    const [files, workspace, settings] = main.split(/<section class="workspace">|<aside class="sidebar settings-sidebar"/);
    assert.match(files, /EPANA[\s\S]+id="recording-file"/);
    const waveform = workspace.indexOf('id="waveform"');
    assert.ok(waveform > 0);
    for (const id of ['metric-ejp', 'metric-mini', 'metric-frequency', 'metric-quantal']) {
      assert.ok(workspace.slice(0, waveform).includes('id="' + id + '"'), id);
    }
    assert.deepEqual([...settings.matchAll(/<h2>([^<]+)<\/h2>/g)].map(m => m[1]),
      ['분석 파일 묶음', '검토 저장', 'EJP 설정', 'mEJP 설정']);
    const exports = settings.split('</section>')[0];
    for (const id of ['batch-analysis-files', 'export-analysis-files']) {
      assert.ok(exports.includes('id="' + id + '"'), id);
      assert.equal(main.split('id="' + id + '"').length, 2);
    }
  }
});

test('default trigger is 5 mV and detects an 8 mV EJP that the old 13.91 mV setting misses', async () => {
  assert.equal(Analysis.EJP_DEFAULTS.trigger, 5);
  const h = batchHarness(); await h.app.importFiles([txtFile('small-EJP.txt', {weakEJP:true})]);
  assert.equal(h.app.S.settings.ejp.trigger, 5); assert.equal(h.app.S.ejp.events.length, 3);
  h.element('ejp-trigger').value = '13.91'; h.app.analyze(); assert.equal(h.app.S.ejp.events.length, 0);
});

test('mEJP CSV exports only accepted events, sorted in milliseconds, with reviewed amplitudes and no extra columns', async () => {
  const h = batchHarness(), {app, element} = h; await app.importFiles([txtFile('한글 샘플.txt')]);
  const first = app.S.mini.events[0], edited = app.S.mini.events[1];
  app.toggleEvent(first.id, false); app.S.selectedId = edited.id;
  element('baseline-value').value = edited.baseline + .05; app.applyBaseline();
  app.S.mini.events.reverse();
  const before = stateDigest(h); await app.exportAnalysisBundle(false);
  const entries = archiveEntries(h.downloads.at(-1));
  const rows = assertMiniCSV(entries.get('한글 샘플/한글 샘플_mEJP.csv'), app.S.mini.events);
  assert.equal(rows.length, 2); assert.equal(stateDigest(h), before);
});

test('zero accepted mEJPs produce a valid header-only CSV', async () => {
  const h = batchHarness(); await h.app.importFiles([txtFile('no-accepted-mini.txt')]);
  for (const e of h.app.S.mini.events) h.app.toggleEvent(e.id, false);
  await h.app.exportAnalysisBundle(false);
  const entries = archiveEntries(h.downloads.at(-1));
  assert.equal(assertMiniCSV(entries.get('no-accepted-mini/no-accepted-mini_mEJP.csv'), h.app.S.mini.events).length, 0);
  const row = csvRecords(entries.get('manifest.csv')).find(row => row.Output === 'mEJP time/amplitude');
  assert.equal(row.Status, 'saved'); assert.equal(row.Count, '0');
});

test('bundled EJP ABF contains only accepted events in time order, with filtered and zero-aligned voltage', async () => {
  const h = batchHarness(), {app} = h; await app.importFiles([txtFile('EJP 검토.txt')]);
  app.S.mode = 'ejp'; app.toggleEvent(app.S.ejp.events[1].id, false); app.S.ejp.events.reverse();
  const expected = Array.from(app.S.ejp.events).filter(e => e.accepted !== false).sort((a, b) => a.time - b.time);
  const before = stateDigest(h); await app.exportAnalysisBundle(false);
  const entries = archiveEntries(h.downloads.at(-1));
  const restored = parseABF(entries.get('EJP 검토/EJP 검토_EJP_Events.abf'));
  assert.equal(restored.isContinuous, false); assert.equal(restored.sweeps.length, 2);
  const requiredLength = Math.max(...expected.map(e => e.traceEndIndex - e.traceStartIndex));
  let differenceFromRaw = 0;
  for (let i = 0; i < expected.length; i++) {
    const sweep = restored.sweeps[i], start = expected[i].traceStartIndex;
    assert.equal(sweep.length, requiredLength); assert.equal(sweep[0], 0);
    for (let j = 0; j < sweep.length; j++) {
      const filtered = app.S.ejp.filtered[start + j] - app.S.ejp.filtered[start];
      assert.ok(Math.abs(sweep[j] - filtered) <= restored.quantizationStep / 2 + 1e-9);
      differenceFromRaw = Math.max(differenceFromRaw, Math.abs(sweep[j] - (app.S.recording.voltage[start + j] - app.S.recording.voltage[start])));
    }
  }
  assert.ok(differenceFromRaw > restored.quantizationStep * 2, 'Output should use the applied EJP filter, not raw voltage');
  assert.equal(stateDigest(h), before);
});

test('bundle omits empty EJP ABF and mapping while reporting zero accepted events and preserving other outputs', async () => {
  const h = batchHarness(); await h.app.importFiles([txtFile('채택 EJP 없음.txt')]);
  h.app.S.mode = 'ejp'; for (const event of h.app.S.ejp.events) h.app.toggleEvent(event.id, false);
  const before = stateDigest(h);
  await h.app.exportAnalysisBundle(false);
  const entries = archiveEntries(h.downloads.at(-1));
  assert.equal(findBySuffix(entries, '_EJP_Events.abf').length, 0);
  assert.equal(findBySuffix(entries, '_EJP_mapping.json').length, 0);
  assert.ok(entries.has('채택 EJP 없음/채택 EJP 없음.abf'));
  assert.ok(entries.has('채택 EJP 없음/채택 EJP 없음_mEJP.csv'));
  assert.ok(entries.has('채택 EJP 없음/채택 EJP 없음_analysis_info.json'));
  const row = csvRecords(entries.get('manifest.csv')).find(row => row.Output === 'EJP events ABF');
  assert.equal(row.Status, 'unavailable'); assert.equal(row.Count, '0'); assert.equal(row.File, ''); assert.ok(row.Details);
  assert.equal(stateDigest(h), before);
});

test('a selected-record bundle exports raw ABF, reviewed mEJP CSV and only the selected recording', async () => {
  const h = batchHarness(), {app, element} = h;
  await app.importFiles([txtFile('선택 A.txt'), txtFile('선택 B.txt', {offset:12})]);
  app.toggleEvent(app.S.mini.events[0].id, false);
  element('ejp-baseline').value = '-66.4'; element('mini-start').value = 'unfinished draft';
  const before = stateDigest(h); await app.exportAnalysisBundle(false);
  const entries = archiveEntries(h.downloads.at(-1)), raw = findBySuffix(entries, '/선택 A.abf'), mini = findBySuffix(entries, '/선택 A_mEJP.csv');
  assert.deepEqual([...entries.keys()].sort(), [
    '선택 A/선택 A.abf', '선택 A/선택 A_EJP_Events.abf', '선택 A/선택 A_mEJP.csv',
    '선택 A/선택 A_EJP_mapping.json', '선택 A/선택 A_analysis_info.json', 'manifest.csv', 'README.txt'
  ].sort());
  assert.equal(raw.length, 1); assert.equal(mini.length, 1);
  assert.equal(findBySuffix(entries, '_EJP_Events.abf').length, 1);
  assert.equal([...entries.keys()].some(name => name.includes('선택 B')), false);
  const restored = parseABF(raw[0][1]); assert.equal(restored.isContinuous, true);
  let maxError = 0;
  for (let i = 0; i < restored.voltage.length; i++) maxError = Math.max(maxError, Math.abs(restored.voltage[i] - app.S.recording.voltage[i]));
  assert.ok(maxError <= restored.quantizationStep / 2 + 1e-9);
  assertMiniCSV(mini[0][1], app.S.mini.events); assert.equal(stateDigest(h), before);
});

test('all-record bundle keeps separate duplicate Korean names and uses each inactive reviewed result', async () => {
  const h = batchHarness(), {app} = h;
  // Keep both recordings eligible so this checks duplicate Event ABF names.
  await app.importFiles([txtFile('동일 이름.txt'), txtFile('동일 이름.txt', {offset:17})]);
  app.toggleEvent(app.S.mini.events[0].id, false); app.switchRecording(app.B.records[1].id);
  app.toggleEvent(app.S.mini.events[1].id, false); app.toggleEvent(app.S.mini.events[2].id, false);
  const before = stateDigest(h); await app.exportAnalysisBundle(true);
  const entries = archiveEntries(h.downloads.at(-1)), minis = findBySuffix(entries, '_mEJP.csv');
  assert.deepEqual(minis.map(([name]) => name), ['mEJP CSV/동일 이름_mEJP.csv', 'mEJP CSV/동일 이름 (2)_mEJP.csv']);
  assert.equal(findBySuffix(entries, '_EJP_Events.abf').length, 2);
  const manifest = csvRecords(entries.get('manifest.csv'));
  for (const row of manifest.filter(row => row.Status === 'saved')) assert.ok(entries.has(row.File), `Manifest path ${row.File}`);
  for (let i = 0; i < 2; i++) {
    const stem = i ? '동일 이름 (2)' : '동일 이름';
    assertMiniCSV(minis[i][1], app.B.records[i].state.mini.events);
    for (const name of [`원본 ABF/${stem}.abf`, `EJP Event ABF/${stem}_EJP_Events.abf`, `mEJP CSV/${stem}_mEJP.csv`, `JSON/${stem}_EJP_mapping.json`, `JSON/${stem}_analysis_info.json`]) {
      assert.ok(entries.has(name), `Consistent duplicate-name stem: ${name}`);
    }
    const info = JSON.parse(entries.get(`JSON/${stem}_analysis_info.json`).toString('utf8'));
    assert.equal(info.summary.miniCount, app.B.records[i].state.mini.events.filter(e => e.accepted !== false).length);
  }
  assert.equal(entries.size, 13);
  const summary = csvRecords(entries.get('전체 기록 요약.csv'));
  assert.deepEqual(summary.map(row => row.Recording), ['동일 이름.txt', '동일 이름.txt']);
  assert.deepEqual(summary.map(row => Number(row['mEJP count'])), [2, 1]);
  for (const folder of ['원본 ABF', 'EJP Event ABF', 'mEJP CSV', 'JSON']) assert.ok(entries.get('README.txt').toString('utf8').includes(folder));
  assert.equal(stateDigest(h), before);
});

test('a recording above the EJP baseline limit retains every mini and all raw samples in a batch', async () => {
  const h = batchHarness(), {app} = h;
  await app.importFiles([txtFile('대조.txt'),txtFile('높은 전압.txt',{offset:18})]);
  const high = app.B.records[1].state;
  assert.equal(high.ejp.events.length,0);
  assert.equal(high.autoEJP.length,0);
  assert.ok(!high.ejp.warnings.some(w=>/−50|자동 기각/.test(w)));
  assert.equal(high.mini.events.filter(e=>e.accepted).length,3);
  await app.exportAnalysisBundle(true);
  const entries = archiveEntries(h.downloads.at(-1));
  assert.equal(findBySuffix(entries,'_EJP_Events.abf').length,1);
  assert.ok(entries.has('EJP Event ABF/대조_EJP_Events.abf'));
  assert.equal(parseABF(entries.get('원본 ABF/높은 전압.abf')).voltage.length,high.recording.voltage.length);
  assertMiniCSV(entries.get('mEJP CSV/높은 전압_mEJP.csv'),high.mini.events);
  const info = JSON.parse(entries.get('JSON/높은 전압_analysis_info.json'));
  assert.equal(info.summary.ejpCount,0);
  assert.equal(info.summary.ejp,null);
  assert.equal(info.summary.quantalContent,null);
  assert.equal(info.summary.miniCount,3);
  assert.deepEqual(csvRecords(entries.get('전체 기록 요약.csv')).map(row=>row['EJP count']),['3','0']);
});

test('partial bundle failures preserve good raw and mini outputs and record every failed component', async () => {
  const h = batchHarness(), {app} = h;
  await app.importFiles([txtFile('정상.txt'), txtFile('EJP 없음.txt', {ejpTimes:[]}), txtFile('분석 실패.txt', {duration:62, ejpTimes:[]}), malformed()]);
  assert.equal(app.B.records[1].state.ejp.events.length, 0); assert.equal(app.B.records[2].stage, 'analysis-failed');
  app.switchRecording(app.B.records[3].id);
  const before = stateDigest(h); await app.exportAnalysisBundle(true);
  const entries = archiveEntries(h.downloads.at(-1));
  assert.equal(findBySuffix(entries, '_EJP_Events.abf').length, 1);
  assert.equal(findBySuffix(entries, '_mEJP.csv').length, 2);
  assert.equal([...entries.keys()].filter(name => name.endsWith('.abf') && !name.endsWith('_EJP_Events.abf')).length, 3);
  assert.ok(entries.has('manifest.csv')); assert.ok(entries.has('README.txt')); assert.ok(entries.has('전체 기록 요약.csv'));
  assert.equal(findBySuffix(entries, '_analysis_info.json').length, 2);
  assert.equal(findBySuffix(entries, '_EJP_mapping.json').length, 1);
  const manifest = csvRecords(entries.get('manifest.csv'));
  assert.deepEqual(manifest.map(row => row.Status), [
    'saved', 'saved', 'saved', 'saved', 'unavailable', 'saved',
    'saved', 'unavailable', 'unavailable', 'unavailable', 'unavailable', 'unavailable'
  ]);
  for (const name of ['정상.txt', 'EJP 없음.txt', '분석 실패.txt', '읽기 실패.txt']) assert.equal(manifest.filter(row => row.Recording === name).length, 3, `Missing input report: ${name}`);
  for (const row of manifest) {
    if (row.Status === 'saved') assert.ok(entries.has(row.File));
    else { assert.equal(row.File, ''); assert.ok(row.Details); }
  }
  const summary = csvRecords(entries.get('전체 기록 요약.csv'));
  assert.deepEqual(summary.map(row => row.Status), ['ready', 'ready', 'analysis-failed', 'parse-failed']);
  for (const row of summary.slice(2)) { assert.equal(row['mEJP (mV)'], ''); assert.ok(row.Error); }
  assert.equal(stateDigest(h), before);
});

test('restoring v1.0 and v1.2 sessions preserves their saved trigger instead of applying the new default', async () => {
  for (const version of ['1.0.0', '1.2.0']) {
    const h = harness(), {app, element} = h;
    element('ejp-detection-mode').value = '0';
    element('ejp-trigger').value = '13.91'; if (version === '1.0.0') element('mini-detector').value = '1';
    app.analyze(); const session = save(h); session.engineVersion = version; delete session.settings.ejp.detectionMode;
    if (version === '1.0.0') for (const key of ['detectorVersion','minRiseCoherence','minRiseSNR','minRiseContrast']) delete session.settings.mini[key];
    element('ejp-trigger').value = '5'; app.analyze(); await app.loadSession(asFile(session));
    assert.equal(element('ejp-trigger').value, '13.91'); assert.equal(app.S.settings.ejp.trigger, 13.91);
    app.analyze(); assert.equal(app.S.settings.ejp.trigger, 13.91);
  }
});
