'use strict';
// State-layer regression tests for the real app.js functions. The VM replaces
// rendering/download side effects only; it is not a browser or a DOM emulator.
const test = require('node:test');
const assert = require('node:assert/strict');
const IO = require('../io.js');
const Analysis = require('../analysis.js');
const {harness,save,asFile,clone}=require('./app-harness.cjs');

test('session save/restore preserves manual baseline, exclusion, full settings and raw fingerprint', async () => {
  const h = harness(), {app, element} = h;
  assert.ok(app.S.mini.events.length >= 3);
  const first = app.S.mini.events[0];
  app.S.selectedId = first.id;
  element('baseline-value').value = first.baseline + .025;
  app.applyBaseline();
  const baseline = first.baseline, area = first.area;
  app.toggleEvent(app.S.mini.events[1].id, false);
  const session = save(h);
  assert.equal(session.engineVersion, Analysis.VERSION);
  assert.equal(session.settings.mini.shapeBeforeMs, Analysis.MINI_DEFAULTS.shapeBeforeMs);
  assert.equal(session.recording.fingerprint, app.S.fingerprint);
  // A valid saved session must recover even when current unsaved form inputs are invalid.
  element('mini-end').value = '99999';
  await app.loadSession(asFile(session));
  assert.equal(app.S.mini.events[0].baseline, baseline);
  assert.equal(app.S.mini.events[0].area, area);
  assert.equal(app.S.mini.events[0].baselineOverridden, true);
  assert.equal(app.S.mini.events[1].accepted, false);
  assert.equal(app.S.unsaved, false);
  assert.equal(app.S.dirty, true);
  assert.equal(app.S.audit.length, 2);
});

test('invalid engine/source identity or event index cannot replace the current review', async () => {
  const h = harness(), {app} = h, session = save(h);
  const events = app.S.mini.events, settings = app.S.settings;
  for (const corrupt of [
    s=>{s.engineVersion='different-version';},
    s=>{s.recording.fingerprint='different-recording';},
    s=>{s.events.mini[0].peakIndex=-1;},
    s=>{s.events.mini[0].peak+=1;}
  ]) {
    const broken = clone(session); corrupt(broken);
    await assert.rejects(()=>app.loadSession(asFile(broken)));
    assert.equal(app.S.mini.events, events);
    assert.equal(app.S.settings, settings);
  }
});

test('failed analysis during session restore is transactional and restores draft inputs', async () => {
  const h = harness(), {app, element} = h, session = save(h);
  element('mini-start').value = '4'; element('mini-end').value = '64';
  const events = app.S.mini.events, settings = app.S.settings;
  session.settings.ejp.cutoffHz = 2000;
  await assert.rejects(()=>app.loadSession(asFile(session)));
  assert.equal(app.S.mini.events, events); assert.equal(app.S.settings, settings);
  assert.equal(element('mini-start').value, '4'); assert.equal(element('mini-end').value, '64');
});

test('malformed reference entries cannot partially commit a session', async () => {
  const h = harness(), {app} = h, session = save(h);
  const events = app.S.mini.events, settings = app.S.settings, audit = app.S.audit;
  session.reference.events = [null];
  await assert.rejects(()=>app.loadSession(asFile(session)));
  assert.equal(app.S.mini.events, events); assert.equal(app.S.settings, settings);
  assert.equal(app.S.audit, audit);
});

test('edit then save then undo marks the new state as unsaved', () => {
  const h = harness(), {app} = h;
  const id = app.S.mini.events[0].id;
  app.toggleEvent(id, false);
  save(h); assert.equal(app.S.unsaved, false);
  app.undo();
  assert.equal(app.S.mini.events.find(e=>e.id===id).accepted, true);
  assert.equal(app.S.unsaved, true);
});

test('manual additions enforce the 60-second window and positive amplitude', () => {
  const {app} = harness(), before = app.S.mini.events.length;
  assert.throws(()=>app.addMini(2.999)); assert.throws(()=>app.addMini(63));
  assert.throws(()=>app.addMini(20), /양의 진폭/);
  assert.equal(app.S.mini.events.length, before);
});

test('summary and event exports reflect reviewed state in the requested metric order', () => {
  const h = harness(), {app} = h;
  app.toggleEvent(app.S.mini.events[0].id, false);
  const expected = Analysis.summarize(app.S.ejp.events, app.S.mini.events, 60);
  app.exportSummary();
  const output = h.downloads.at(-1);
  assert.match(output.name, /_summary\.csv$/);
  const lines = output.content.replace(/^\uFEFF/, '').split('\r\n');
  assert.ok(lines[0].startsWith('Recording,EJP (mV),mEJP (mV),mEJP freq (Hz),EJP/mEJP (Quantal content),'));
  const values = lines[1].split(',');
  assert.equal(Number(values[1]), expected.ejp); assert.equal(Number(values[2]), expected.mejp);
  assert.equal(Number(values[3]), expected.frequency); assert.equal(Number(values[4]), expected.quantalContent);
  app.exportEvents();
  const events = h.downloads.at(-1).content.replace(/^\uFEFF/, '').split('\r\n').slice(1).map(row=>row.split(','));
  const excluded = events.find(row=>row[2]===String(app.S.mini.events[0].id));
  assert.equal(excluded[7], 'false');
});

test('ABF export click handler exports raw voltage independently of analysis readiness', () => {
  const h = harness({analyze:false}), {app, element} = h;
  app.updateButtons();
  assert.equal(element('export-abf').disabled, false);
  assert.equal(element('run-analysis').disabled, false);
  assert.equal(element('export-summary').disabled, true);
  element('export-abf').handlers.click();
  const output = h.downloads.at(-1), abf = IO.parseABF(output.content);
  assert.match(output.name, /\.abf$/); assert.equal(abf.voltage.length, app.S.recording.voltage.length);
  assert.equal(abf.sampleRate, app.S.recording.sampleRate);
  let error = 0;
  for (let i=0;i<abf.voltage.length;i++)error=Math.max(error,Math.abs(abf.voltage[i]-app.S.recording.voltage[i]));
  assert.ok(error <= abf.quantizationStep/2 + 1e-12);
});
