'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const IO = require('../io.js'), Analysis = require('../analysis.js');
const {harness, syntheticRecording, save, asFile} = require('./app-harness.cjs');
const apis = ['B', 'saveCurrentRecord', 'switchRecording', 'importFiles', 'exportAnalysisBundle', 'exportMiniCSV', 'exportEJPABF', 'exportBatchABF'];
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
function unzip(download) {
  assert.match(download.name, /\.zip$/i); const b = bytes(download.content), end = b.length - 22;
  assert.equal(b.readUInt32LE(end), 0x06054b50); const entries = new Map(); let p = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    assert.equal(b.readUInt32LE(p), 0x02014b50);
    const nameLength = b.readUInt16LE(p + 28), name = b.toString('utf8', p + 46, p + 46 + nameLength);
    const local = b.readUInt32LE(p + 42), size = b.readUInt32LE(p + 24);
    assert.equal(b.readUInt16LE(p + 10), 0); assert.equal(b.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    assert.equal(entries.has(name), false); entries.set(name, b.subarray(start, start + size));
    p += 46 + nameLength + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  assert.equal(p, end); return entries;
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
  const before = stateDigest(h); app.exportMiniCSV();
  assert.match(h.downloads.at(-1).name, /_mEJP\.csv$/);
  const rows = assertMiniCSV(h.downloads.at(-1).content, app.S.mini.events);
  assert.equal(rows.length, 2); assert.equal(stateDigest(h), before);
});

test('zero accepted mEJPs produce a valid header-only CSV', async () => {
  const h = batchHarness(); await h.app.importFiles([txtFile('no-accepted-mini.txt')]);
  for (const e of h.app.S.mini.events) h.app.toggleEvent(e.id, false);
  h.app.exportMiniCSV(); assert.equal(assertMiniCSV(h.downloads.at(-1).content, h.app.S.mini.events).length, 0);
});

test('direct EJP ABF contains only accepted events in time order, with filtered and zero-aligned voltage', async () => {
  const h = batchHarness(), {app} = h; await app.importFiles([txtFile('EJP 검토.txt')]);
  app.S.mode = 'ejp'; app.toggleEvent(app.S.ejp.events[1].id, false); app.S.ejp.events.reverse();
  const expected = Array.from(app.S.ejp.events).filter(e => e.accepted !== false).sort((a, b) => a.time - b.time);
  const before = stateDigest(h); app.exportEJPABF();
  assert.match(h.downloads.at(-1).name, /_EJP_Events\.abf$/);
  const restored = parseABF(h.downloads.at(-1).content);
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

test('direct EJP output reports zero accepted events rather than creating an invalid empty ABF', async () => {
  const h = batchHarness(); await h.app.importFiles([txtFile('채택 EJP 없음.txt')]);
  h.app.S.mode = 'ejp'; for (const event of h.app.S.ejp.events) h.app.toggleEvent(event.id, false);
  const count = h.downloads.length;
  assert.throws(() => h.app.exportEJPABF()); assert.equal(h.downloads.length, count);
});

test('a selected-record bundle exports raw ABF, reviewed mEJP CSV and only the selected recording', async () => {
  const h = batchHarness(), {app, element} = h;
  await app.importFiles([txtFile('선택 A.txt'), txtFile('선택 B.txt', {offset:12})]);
  app.toggleEvent(app.S.mini.events[0].id, false);
  element('ejp-baseline').value = '-66.4'; element('mini-start').value = 'unfinished draft';
  const before = stateDigest(h); await app.exportAnalysisBundle(false);
  const entries = unzip(h.downloads.at(-1)), raw = findBySuffix(entries, '/선택 A.abf'), mini = findBySuffix(entries, '/선택 A_mEJP.csv');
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
  await app.importFiles([txtFile('동일 이름.txt'), txtFile('동일 이름.txt', {offset:18})]);
  app.toggleEvent(app.S.mini.events[0].id, false); app.switchRecording(app.B.records[1].id);
  app.toggleEvent(app.S.mini.events[1].id, false); app.toggleEvent(app.S.mini.events[2].id, false);
  const before = stateDigest(h); await app.exportAnalysisBundle(true);
  const entries = unzip(h.downloads.at(-1)), minis = findBySuffix(entries, '_mEJP.csv');
  assert.equal(minis.length, 2); assert.notEqual(minis[0][0].split('/')[0], minis[1][0].split('/')[0]);
  assert.equal(findBySuffix(entries, '_EJP_Events.abf').length, 2);
  for (let i = 0; i < 2; i++) assertMiniCSV(minis[i][1], app.B.records[i].state.mini.events);
  assert.equal(stateDigest(h), before);
});

test('partial bundle failures preserve good raw and mini outputs and record every failed component', async () => {
  const h = batchHarness(), {app} = h;
  await app.importFiles([txtFile('정상.txt'), txtFile('EJP 없음.txt', {ejpTimes:[]}), txtFile('분석 실패.txt', {duration:62, ejpTimes:[]}), malformed()]);
  assert.equal(app.B.records[1].state.ejp.events.length, 0); assert.equal(app.B.records[2].stage, 'analysis-failed');
  app.switchRecording(app.B.records[3].id);
  const before = stateDigest(h); await app.exportAnalysisBundle(true);
  const entries = unzip(h.downloads.at(-1));
  assert.equal(findBySuffix(entries, '_EJP_Events.abf').length, 1);
  assert.equal(findBySuffix(entries, '_mEJP.csv').length, 2);
  assert.equal([...entries.keys()].filter(name => name.endsWith('.abf') && !name.endsWith('_EJP_Events.abf')).length, 3);
  assert.ok(entries.has('manifest.csv')); assert.ok(entries.has('README.txt'));
  const manifest = parseCSV(entries.get('manifest.csv').toString('utf8'));
  assert.ok(manifest.some(row => row.includes('unavailable')), 'Unavailable components must be visible in the manifest');
  for (const name of ['정상.txt', 'EJP 없음.txt', '분석 실패.txt', '읽기 실패.txt']) assert.ok(manifest.some(row => row.includes(name)), `Missing input report: ${name}`);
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
