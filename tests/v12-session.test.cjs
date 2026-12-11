'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const A=require('../analysis.js');
const {harness,save,asFile,clone}=require('./app-harness.cjs');
const newKeys=['detectorVersion','minRiseCoherence','minRiseSNR','minRiseContrast'];

test('v1.0 session preserves saved events, manual baseline and EJP range, and reruns in legacy mode',async()=>{
  const h=harness(),{app,element}=h;
  element('ejp-detection-mode').value='0';
  element('mini-detector').value=1;element('ejp-baseline').value=-66.7;
  element('ejp-start').value=63;element('ejp-end').value=69;
  app.analyze();app.toggleEvent(app.S.mini.events[1].id,false);
  const old=save(h);old.engineVersion='1.0.0';delete old.settings.ejp.detectionMode;
  for(const key of newKeys)delete old.settings.mini[key];
  const selected=clone(old.events);
  element('mini-detector').value=2;element('ejp-start').value='';element('ejp-end').value='';
  await app.loadSession(asFile(old));
  assert.deepEqual(clone({ejp:app.S.ejp.events,mini:app.S.mini.events}),selected);
  assert.equal(app.S.settings.ejp.baseline,-66.7);
  assert.equal(element('mini-detector').value,'1');
  assert.equal(element('ejp-start').value,'63');assert.equal(element('ejp-end').value,'69');
  assert.equal(app.S.baselineOrigin,'session');
  app.analyze();assert.equal(app.S.settings.mini.detectorVersion,1);
  assert.equal(app.S.settings.ejp.rangeStart,63);
  assert.equal(app.S.settings.ejp.baseline,-66.7);
  assert.deepEqual(Array.from(app.S.mini.events,e=>e.time),A.analyzeMini(app.S.recording,{...old.settings.mini,detectorVersion:1}).events.map(e=>e.time));
  element('ejp-start').value='';element('ejp-end').value='';app.analyze();
  assert.equal(app.S.settings.ejp.rangeStart,undefined);
});

test('v1.2 keeps detector diagnostics and complete settings through a save/load/rerun',async()=>{
  const h=harness(),{app,element}=h;
  app.S.settings.mini.minRiseCoherence=.3;
  app.analyze();const current=save(h);
  assert.equal(current.engineVersion,A.VERSION);
  await app.loadSession(asFile(current));
  assert.deepEqual(clone(app.S.mini.events),current.events.mini);
  assert.equal(app.S.settings.mini.minRiseCoherence,.3);
  app.analyze();assert.equal(app.S.settings.mini.minRiseCoherence,.3);
  assert.equal(element('mini-detector').value,'2');
});

test('malformed detector settings do not replace events, baseline provenance or unsaved range inputs',async()=>{
  const h=harness(),{app,element}=h,session=save(h);
  element('ejp-start').value=64;element('ejp-end').value=69;
  const events=app.S.mini.events,estimate=app.S.baselineEstimate;
  for(const corrupt of [s=>{s.settings.mini.detectorVersion=3;},s=>{delete s.settings.mini.minRiseCoherence;},s=>{s.settings.mini.minRiseSNR=-1;}]){
    const broken=clone(session);corrupt(broken);
    await assert.rejects(()=>app.loadSession(asFile(broken)));
    assert.equal(app.S.mini.events,events);assert.equal(app.S.baselineEstimate,estimate);
    assert.equal(element('ejp-start').value,'64');assert.equal(element('ejp-end').value,'69');
  }
});
