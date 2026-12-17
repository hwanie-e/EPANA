'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Analysis = require('../analysis.js');
const {harness, syntheticRecording, save, asFile, clone, archiveEntries} = require('./app-harness.cjs');

test('EJP mode controls apply on reanalysis and adaptive mode disables the fixed baseline controls', () => {
  const h = harness({expose:['renderBaselineNote']});
  const {app, element} = h;
  assert.equal(app.S.settings.ejp.detectionMode, 1);
  app.updateButtons();
  assert.equal(element('ejp-baseline').disabled, true);
  assert.equal(element('auto-ejp-baseline').disabled, true);
  element('ejp-detection-mode').value = '0';
  app.updateButtons();
  assert.equal(element('ejp-baseline').disabled, false);
  assert.equal(element('auto-ejp-baseline').disabled, false);
  assert.equal(app.S.settings.ejp.detectionMode, 1);
  const mini = clone(app.S.mini.events);
  app.analyze();
  assert.equal(app.S.settings.ejp.detectionMode, 0);
  assert.equal(app.S.ejp.baselineTrace, null);
  element('ejp-detection-mode').value = '1';
  app.analyze();
  assert.equal(app.S.settings.ejp.detectionMode, 1);
  assert.equal(app.S.ejp.baselineTrace.length, app.S.recording.voltage.length);
  assert.deepEqual(clone(app.S.mini.events), mini);
  app.S.busy = true;
  app.updateButtons();
  assert.equal(element('ejp-detection-mode').disabled, true);
  assert.equal(element('ejp-baseline').disabled, true);
  assert.equal(element('auto-ejp-baseline').disabled, true);
});

test('old EPANA sessions retain fixed detection, local amplitudes and reviewed events through reload', async () => {
  const h = harness();
  const {app, element} = h;
  element('ejp-detection-mode').value = '0';
  app.analyze();
  app.S.mode = 'ejp';
  app.S.selectedId = app.S.ejp.events[0].id;
  element('baseline-value').value = app.S.ejp.events[0].baseline + .1;
  app.applyBaseline();
  const old = save(h);
  old.engineVersion = 'epana-1.0.0';
  delete old.settings.ejp.detectionMode;
  element('ejp-detection-mode').value = '1';
  app.analyze();
  await app.loadSession(asFile(old));
  assert.equal(app.S.settings.ejp.detectionMode, 0);
  assert.equal(app.S.settings.ejp.amplitudeMode, 1);
  assert.equal(element('ejp-detection-mode').value, '0');
  assert.deepEqual(clone(app.S.ejp.events), old.events.ejp);
  assert.deepEqual(clone(app.S.mini.events), old.events.mini);
  const migrated = save(h);
  assert.equal(migrated.engineVersion, Analysis.VERSION);
  assert.equal(migrated.settings.ejp.detectionMode, 0);
  await app.loadSession(asFile(migrated));
  assert.deepEqual(clone(app.S.ejp.events), old.events.ejp);
  app.analyze();
  assert.equal(app.S.settings.ejp.detectionMode, 0);
  element('ejp-detection-mode').value = '1';
  app.analyze();
  assert.equal(app.S.settings.ejp.detectionMode, 1);
});

test('adaptive sessions preserve tracked detection baselines and reject missing or invalid modes transactionally', async () => {
  const h = harness();
  const {app, element} = h;
  const session = save(h);
  assert.equal(session.engineVersion, 'epana-1.1.0');
  assert.equal(session.settings.ejp.detectionMode, 1);
  for (const event of session.events.ejp) {
    assert.ok(Number.isFinite(event.detectionBaseline));
  }
  await app.loadSession(asFile(session));
  assert.deepEqual(clone(app.S.ejp.events), session.events.ejp);
  const events = app.S.ejp.events;
  const settings = app.S.settings;
  const baselineOrigin = app.S.baselineOrigin;
  element('ejp-detection-mode').value = '0';
  element('ejp-baseline').value = '-65.12';
  for (const value of [undefined, null, 2, '1']) {
    const broken = clone(session);
    if (value === undefined) delete broken.settings.ejp.detectionMode;
    else broken.settings.ejp.detectionMode = value;
    await assert.rejects(() => app.loadSession(asFile(broken)));
    assert.equal(app.S.ejp.events, events);
    assert.equal(app.S.settings, settings);
    assert.equal(app.S.baselineOrigin, baselineOrigin);
    assert.equal(element('ejp-detection-mode').value, '0');
    assert.equal(element('ejp-baseline').value, '-65.12');
  }
});

test('fixed mode remains per file while new imports start in adaptive mode', async () => {
  const h = harness({recording:false, expose:['B','importFiles','switchRecording']});
  const {app, element} = h;
  const recording = syntheticRecording();
  const text = Array.from(recording.voltage, (voltage, i) => `${i * recording.dt}\t${voltage}`).join('\n');
  await app.importFiles([{name:'first.txt', text:async () => text}]);
  const first = app.B.currentId;
  element('ejp-detection-mode').value = '0';
  app.analyze();
  await app.importFiles([{name:'second.txt', text:async () => text}]);
  assert.equal(app.B.currentId, first);
  assert.equal(app.S.settings.ejp.detectionMode, 0);
  app.switchRecording(app.B.records[1].id);
  assert.equal(app.S.settings.ejp.detectionMode, 1);
  assert.equal(element('ejp-detection-mode').value, '1');
  app.switchRecording(first);
  assert.equal(app.S.settings.ejp.detectionMode, 0);
  assert.equal(element('ejp-detection-mode').value, '0');
});

test('bundle summary retains its columns and leaves the scalar detection baseline blank in adaptive mode', async () => {
  const h = harness({recording:false,expose:['importFiles']});
  const {app, element} = h;
  const recording=syntheticRecording();
  await app.importFiles([{name:recording.name,text:async()=>Array.from(recording.voltage,(voltage,i)=>`${i*recording.dt}\t${voltage}`).join('\n')}]);
  await app.exportAnalysisBundle(true);
  const adaptive = archiveEntries(h.downloads.at(-1)).get('전체 기록 요약.csv').toString('utf8').replace(/^\uFEFF/, '').split('\r\n');
  assert.equal(adaptive[0].split(',')[10], 'EJP detection baseline (mV)');
  assert.equal(adaptive[1].split(',')[10], '');
  element('ejp-detection-mode').value = '0';
  app.analyze();
  await app.exportAnalysisBundle(true);
  const fixed = archiveEntries(h.downloads.at(-1)).get('전체 기록 요약.csv').toString('utf8').replace(/^\uFEFF/, '').split('\r\n');
  assert.equal(fixed[0], adaptive[0]);
  assert.equal(Number(fixed[1].split(',')[10]), app.S.settings.ejp.baseline);
});
