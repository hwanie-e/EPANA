'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Analysis = require('../analysis.js');
const {harness, syntheticRecording, save, asFile, clone, archiveEntries} = require('./app-harness.cjs');

test('EJP rejection uses the detection baseline and keeps exactly -50 mV in both detection modes', () => {
  for (const detectionMode of [0,1]) {
    for (const baseline of [-70,-50.001,-50,-49.999,-45]) {
      const fs=4000;
      const voltage=Float64Array.from({length:2*fs},(_,i)=>baseline+25*Math.exp(-.5*((i/fs-1)/.01)**2));
      const result=Analysis.analyzeEJP({voltage,sampleRate:fs},{
        detectionMode,baseline:detectionMode===1?-80:baseline,expectedCount:1
      });
      assert.equal(result.events.length,1);
      const e=result.events[0];
      assert.ok(e.peak>-50);
      assert.ok(Math.abs(e.detectionBaseline-baseline)<1e-9);
      assert.equal(e.accepted,baseline<=-50);
      assert.equal(e.flags.includes('ejp-high-detection-baseline'),baseline>-50);
      assert.equal(result.mean,baseline<=-50?e.amplitude:null);
      const changed=Analysis.measureEJP({voltage,sampleRate:fs},e,result.settings,{
        filtered:result.filtered,baselineOverride:baseline>-50?-75:-49
      });
      assert.equal(changed.accepted,e.accepted);
      assert.equal(changed.detectionBaseline,e.detectionBaseline);
    }
  }
});

test('v1.2 reviews keep previous decisions until reanalysis, then flagged EJPs stay out of Event ABF', async () => {
  const h=harness({recording:false,expose:['eventABFForState']});
  const {app,element}=h;
  const r=syntheticRecording();
  for(let i=0;i<r.voltage.length;i++)r.voltage[i]+=20*Math.max(0,Math.min(1,i*r.dt-66.3));
  app.installRecording(r);
  app.analyze();
  const current=save(h);
  assert.deepEqual(current.events.ejp.map(e=>e.accepted),[true,true,false]);
  assert.equal(current.settings.ejp.rejectHighDetectionBaseline,1);
  assert.equal(app.S.ejp.intervalErrors.length,0);
  assert.ok(app.S.ejp.warnings.some(w=>w.includes('1개를 자동 기각')));
  const old=clone(current);
  old.engineVersion='epana-1.2.0';
  delete old.settings.ejp.rejectHighDetectionBaseline;
  const previous=Analysis.analyzeEJP(r,{...old.settings.ejp,rejectHighDetectionBaseline:0});
  old.events.ejp=clone(previous.events);
  old.automatic.ejp=clone(previous.events);
  await app.loadSession(asFile(old));
  const resaved=save(h);
  assert.equal(resaved.settings.ejp.rejectHighDetectionBaseline,0);
  await app.loadSession(asFile(resaved));
  assert.equal(app.eventABFForState(app.S).sweeps.length,3);
  app.analyze();
  assert.deepEqual(clone(app.S.ejp.events),current.events.ejp);
  assert.deepEqual(clone(app.S.mini.events),current.events.mini);
  app.S.mode='ejp';
  const last=app.S.ejp.events.at(-1);
  app.S.selectedId=last.id;
  app.updateButtons();
  assert.equal(element('toggle-selected').disabled,true);
  app.toggleEvent(last.id,true);
  app.applyBaseline(-75);
  assert.equal(last.accepted,false);
  assert.ok(last.detectionBaseline>-50);
  assert.equal(app.eventABFForState(app.S).sweeps.length,2);
  const changed=save(h);
  await app.loadSession(asFile(changed));
  assert.deepEqual(clone(app.S.ejp.events),changed.events.ejp);
  changed.events.ejp.at(-1).accepted=true;
  await assert.rejects(app.loadSession(asFile(changed)),/자동 기각/);
  assert.equal(app.S.ejp.events.at(-1).accepted,false);
});

test('v1.2.1 sessions retain manual review decisions and the detection baseline limit', async () => {
  const h = harness();
  h.app.toggleEvent(h.app.S.mini.events[0].id, false);
  const previous = save(h);
  previous.engineVersion = 'epana-1.2.1';
  h.app.analyze();
  await h.app.loadSession(asFile(previous));
  const restored = save(h);
  assert.equal(restored.engineVersion, Analysis.VERSION);
  assert.equal(restored.settings.ejp.rejectHighDetectionBaseline, 1);
  assert.deepEqual(restored.events, previous.events);
});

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
  assert.equal(session.engineVersion, 'epana-1.2.2');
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
