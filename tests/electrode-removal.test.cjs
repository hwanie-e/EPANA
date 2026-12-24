'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../analysis.js');
const IO = require('../io.js');
const {harness, syntheticRecording, save, asFile, clone, archiveEntries} = require('./app-harness.cjs');

function step({fs=2000, before=-67, after=-2, seconds=2, startTime=0}={}) {
  const voltage = new Float64Array(2*fs + Math.round(seconds*fs)).fill(before);
  voltage.fill(after, 2*fs);
  return {voltage, sampleRate:fs, startTime, dt:1/fs};
}

function withdrawalFixture() {
  const r = syntheticRecording();
  const cut = Math.round(68.3*r.sampleRate);
  r.voltage.fill(-2, cut);
  // A 100 Hz burst after withdrawal would cross the tracked line repeatedly.
  for (let i=69*r.sampleRate; i<69.4*r.sampleRate; i++) if (i%20<6) r.voltage[i]=10;
  return r;
}

test('embedded recording retains every pre-withdrawal EJP without changing any measurement', () => {
  globalThis.EphysIO = IO;
  require('../validation/example-data.js');
  const r = globalThis.EphysExample.recording;
  const original = A.analyzeEJP(r, {excludeElectrodeRemoval:0,rejectHighDetectionBaseline:0});
  const result = A.analyzeEJP(r);
  assert.ok(result.electrodeRemoval.time>182.7 && result.electrodeRemoval.time<182.85);
  assert.equal(result.count, 30);
  assert.deepEqual(result.events, original.events.filter(e=>e.time<182.7));
  assert.ok(original.events.some(e=>e.time>185.8));
});

test('withdrawal is independent of interval, trigger, time origin, rate, detection mode and search limits', () => {
  for (const fs of [500, 2000, 4000]) {
    const r = step({fs,startTime:11.25});
    r.voltage.fill(-5, fs, fs+Math.round(fs*.04)); // large transient that recovers
    const copy = r.voltage.slice();
    for (const detectionMode of [0, 1]) {
      const options = {detectionMode, baseline:-67, trigger:3, expectedCount:7, stimulusInterval:1.3};
      const result = A.analyzeEJP(r,options);
      assert.equal(result.electrodeRemoval.index,2*fs);
      assert.equal(result.electrodeRemoval.time,13.25);
      assert.equal(result.events.length,1);
      assert.ok(result.events[0].amplitude>60);
      assert.ok(!result.warnings.some(w=>w.includes('전극')));
      assert.deepEqual(result.filtered.subarray(0,2*fs), A.gaussianFilter(copy.slice(0,2*fs),fs,120));
      const earlier = A.analyzeEJP(r,{...options,rangeStart:11.75,rangeEnd:12.6});
      assert.equal(earlier.events[0].traceEndIndex,Math.round(1.35*fs));
      const later = A.analyzeEJP(r,{...options,rangeStart:13.5,rangeEnd:14});
      assert.equal(later.count,0);
      assert.ok(!later.warnings.some(w=>w.includes('전극')));
      assert.ok(!later.warnings.some(w=>w.includes('시작점이 없어')));
    }
    assert.deepEqual(r.voltage,copy);
  }
});

test('requires rapid, large and sustained depolarization with no sustained recovery', () => {
  const analyze = r=>A.analyzeEJP(r).electrodeRemoval;
  assert.equal(analyze(step({before:-50,after:-20,seconds:.5})).index,4000);
  assert.equal(analyze(step({seconds:.4995})),null);
  assert.equal(analyze(step({before:-49.9,after:-20})),null);
  assert.equal(analyze(step({after:-20.01})),null);
  const drift = step();
  for (let i=2000;i<4000;i++) drift.voltage[i]=-67+65*(i-2000)/2000;
  assert.equal(analyze(drift),null);
  const recovery = step();
  recovery.voltage.fill(-67,5500);
  recovery.voltage.fill(-39,6800,6890);
  assert.equal(analyze(recovery),null);
  assert.ok(A.analyzeEJP(recovery).events.some(e=>e.peakIndex>=6800));
  recovery.voltage.fill(-2,7000);
  assert.equal(analyze(recovery).index,7000);
  const artifact = step();
  artifact.voltage.fill(-67,6020,6080);
  assert.equal(analyze(artifact).index,4000);
  const shifted = step();
  shifted.voltage.fill(-50,5200);
  assert.equal(analyze(shifted),null);
  assert.throws(()=>A.analyzeEJP(artifact,{excludeElectrodeRemoval:2}),/electrode removal/);
});

test('a broad EJP just before withdrawal does not mask the step or disappear from the results', () => {
  const r = step();
  for (let i=0;i<4000;i++) r.voltage[i]+=50*Math.exp(-.5*((i/2000-1.85)/.05)**2);
  const result = A.analyzeEJP(r);
  assert.equal(result.electrodeRemoval.index,4000);
  assert.equal(result.count,1);
  assert.equal(result.events[0].time,1.85);
  assert.ok(result.events[0].amplitude>49);
});

test('selected ZIP and review keep original data and mEJPs while preventing leakage into the final EJP sweep', async () => {
  const h = harness({recording:false});
  const {app} = h;
  const r = withdrawalFixture();
  app.installRecording(r);
  app.analyze();
  const cut = app.S.ejp.electrodeRemoval;
  assert.equal(cut.time,68.3);
  assert.equal(app.S.ejp.count,3);
  assert.equal(app.S.ejp.events.at(-1).traceEndIndex,cut.index);
  assert.deepEqual(app.S.mini.events,A.analyzeMini(r,app.S.settings.mini).events);
  const review = save(h);
  assert.deepEqual(review.electrodeRemoval,cut);
  await app.loadSession(asFile(review));
  assert.deepEqual(clone(app.S.ejp.events),review.events.ejp);
  const corrupt = clone(review);
  corrupt.events.ejp.at(-1).traceEndIndex++;
  await assert.rejects(app.loadSession(asFile(corrupt)),/표본 위치/);
  await app.exportAnalysisBundle(false);
  const entries = archiveEntries(h.downloads.at(-1));
  const file = suffix=>[...entries].find(([name])=>name.endsWith(suffix))[1];
  const mapping = JSON.parse(file('_EJP_mapping.json'));
  const info = JSON.parse(file('_analysis_info.json'));
  assert.deepEqual(info.electrodeRemoval,cut);
  assert.deepEqual(mapping.electrodeRemoval,cut);
  assert.equal(mapping.endExclusiveIndex,cut.index);
  assert.equal(mapping.sweeps.length,3);
  assert.ok(mapping.sweeps.every(s=>s.sourceEndIndex<=cut.index));
  assert.ok(mapping.sweeps.at(-1).extensionBeforeSamples>0);
  const raw = file('/session-fixture.abf');
  const restored = IO.parseABF(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength));
  assert.equal(restored.voltage.length,r.voltage.length);
  assert.ok(Math.abs(restored.voltage.at(-1)+2)<.01);
});

test('v1.1 reviews retain their original events on load and resave, then opt in on reanalysis', async () => {
  const h = harness({recording:false});
  const {app} = h;
  app.installRecording(withdrawalFixture());
  app.analyze();
  const old = save(h);
  const original = A.analyzeEJP(app.S.recording,{...old.settings.ejp,excludeElectrodeRemoval:0,rejectHighDetectionBaseline:0});
  assert.ok(original.count>3);
  old.engineVersion='epana-1.1.0';
  delete old.electrodeRemoval;
  delete old.settings.ejp.excludeElectrodeRemoval;
  old.events.ejp=clone(original.events);
  old.automatic.ejp=clone(original.events);
  old.events.ejp.at(-1).accepted=false;
  await app.loadSession(asFile(old));
  assert.equal(app.S.settings.ejp.detectionMode,1);
  assert.equal(app.S.ejp.electrodeRemoval,null);
  const resaved = save(h);
  assert.equal(resaved.settings.ejp.excludeElectrodeRemoval,0);
  await app.loadSession(asFile(resaved));
  assert.deepEqual(clone(app.S.ejp.events),old.events.ejp);
  app.analyze();
  assert.equal(app.S.settings.ejp.excludeElectrodeRemoval,1);
  assert.equal(app.S.ejp.count,3);
  assert.deepEqual(clone(app.S.mini.events),old.events.mini);
});
