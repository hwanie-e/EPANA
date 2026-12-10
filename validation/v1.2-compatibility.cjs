'use strict';
// Validate untouched actual v1.0 sessions through the current app, not a recreated schema.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const IO=require('../io.js'),{harness,asFile,clone}=require('../tests/app-harness.cjs');
const root=path.resolve(__dirname,'../..'),base=path.join(root,'comparison-2026-12-07-0min');
(async()=>{
  const rows=[];
  for(const sample of [1,2,4,5,6,7]){
    const session=JSON.parse(fs.readFileSync(path.join(base,'review-sessions',`0min_${sample}_with_reference_review.json`),'utf8'));
    const recording=IO.parseText(fs.readFileSync(path.join(base,'inputs',session.recording.name),'utf8'),{name:session.recording.name,timeUnit:'s'});
    const h=harness({recording:false});h.app.installRecording(recording);
    await h.app.loadSession(asFile(session));
    assert.deepEqual(clone(h.app.S.ejp.events),session.events.ejp);
    assert.deepEqual(clone(h.app.S.mini.events),session.events.mini);
    assert.equal(h.app.S.settings.mini.detectorVersion,1);
    assert.equal(h.app.S.settings.ejp.baseline,session.settings.ejp.baseline);
    assert.equal(h.app.S.settings.ejp.rangeStart,session.settings.ejp.rangeStart);
    assert.equal(h.app.S.settings.ejp.rangeEnd,session.settings.ejp.rangeEnd);
    assert.equal(h.app.S.reference.length,session.reference.events.length);
    // EPANA's UI reanalysis intentionally switches to local amplitudes. Reproduce
    // the historical engine mode explicitly for this historical compatibility check.
    const engine=require('../analysis.js');
    const oldMini=engine.analyzeMini(h.app.S.recording,h.app.S.settings.mini);
    const oldEJP=engine.analyzeEJP(h.app.S.recording,{...h.app.S.settings.ejp,amplitudeMode:0});
    assert.deepEqual(Array.from(oldMini.events,e=>[e.time,e.amplitude]),session.automatic.mini.map(e=>[e.time,e.amplitude]));
    assert.deepEqual(Array.from(oldEJP.events,e=>[e.time,e.amplitude]),session.automatic.ejp.map(e=>[e.time,e.amplitude]));
    rows.push({sample,miniCount:h.app.S.mini.events.length,ejpCount:h.app.S.ejp.events.length,baseline:h.app.S.settings.ejp.baseline,savedEventsPreserved:true,legacyReanalysisIdentical:true});
  }
  const report={date:'2026-12-07',engineVersion:require('../analysis.js').VERSION,passed:true,records:rows};
  fs.writeFileSync(path.join(__dirname,'v1.2-compatibility-report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
})().catch(err=>{console.error(err);process.exitCode=1;});
