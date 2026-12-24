'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zip = require('../zip.js');
const {harness, syntheticRecording, clone, save, asFile} = require('./app-harness.cjs');
function review(options={}) {
  return harness({recording:false, expose:['B','importFiles','switchRecording','loadWorkspace','saveWorkspace','localDate'],...options});
}
function source(name,options={}) {
  const r = syntheticRecording(options);
  const txt = Array.from(r.voltage,(v,i)=>`${i*r.dt}\t${v}`).join('\r\n');
  return new File(['\ufeff',txt,'\r\n'],name);
}
function check(h,i,checked=true) {
  const input = h.element('recording-list').children[i].children[1].children[0];
  input.checked = checked;
  input.handlers.change();
}

test('whole review ZIP round trip preserves duplicate TXT names, originals, separate edits, completion, draft, view and undo', async () => {
  const h = review();
  const {app,element} = h;
  const inputs = [source('동일.txt'),source('동일.txt',{miniAmplitude:.18})];
  await app.importFiles(inputs);
  const first = app.S.mini.events[0];
  const baseline = first.baseline;
  app.applyBaseline(baseline+.025);
  app.toggleEvent(first.id,false);
  check(h,0);
  assert.equal(element('review-completed-count').textContent,'1 / 2');
  app.switchRecording(app.B.records[1].id);
  assert.equal(app.S.mini.events.length,0);
  app.addMini(5);
  assert.equal(h.confirms.length,0);
  assert.ok(app.S.mini.events[0].amplitude<.25 && app.S.mini.events[0].accepted);
  app.S.viewStart=3.23; app.S.viewWidth=.24; app.S.voltageOffsets.mini=-1;
  element('mini-amplitude').value='.8';
  element('event-filter').value='accepted';
  const expected = clone(app.S.mini.events);
  await app.saveWorkspace();
  const result = h.downloads.at(-1);
  assert.equal(result.name,`EPANA-review-all_${app.localDate()}.zip`);
  assert.equal(app.S.unsaved,false);
  assert.ok(app.B.records.every(r=>!r.state.unsaved));
  const contents = await zip.openBlob(result.content);
  const originals=contents.names.filter(n=>n.endsWith('.txt'));
  assert.equal(originals.length,2);
  for (const [i,name] of originals.entries())
    assert.deepEqual(await (await contents.read(name)).arrayBuffer(),await inputs[i].arrayBuffer());

  const next=review(), b=next.app;
  await b.loadWorkspace(result.content);
  assert.equal(next.confirms.length,0);
  assert.deepEqual(Array.from(b.B.records,r=>r.name),['동일.txt','동일.txt']);
  assert.equal(b.B.currentId,b.B.records[1].id);
  assert.equal(b.S.reviewComplete,false);
  assert.equal(b.S.selectedId,expected[0].id);
  assert.equal(b.S.voltageOffsets.mini,-1);
  assert.equal(b.S.viewWidth,.24);
  assert.equal(b.S.viewStart,3.23);
  assert.equal(next.element('mini-amplitude').value,'.8');
  assert.equal(next.element('event-filter').value,'accepted');
  assert.equal(b.S.settings.mini.minAmplitude,.25);
  assert.deepEqual(clone(b.S.mini.events),expected);
  b.undo();
  assert.equal(b.S.mini.events.length,0);
  assert.equal(b.S.unsaved,true);
  b.switchRecording(b.B.records[0].id);
  assert.equal(b.S.reviewComplete,true);
  assert.equal(b.S.mini.events[0].baseline,baseline+.025);
  assert.equal(b.S.mini.events[0].accepted,false);
  assert.equal(b.S.audit.length,2);
  b.undo(); assert.equal(b.S.mini.events[0].accepted,true);
  b.undo(); assert.equal(b.S.mini.events[0].baseline,baseline);
  assert.equal(b.S.audit.length,0);
  await b.saveWorkspace();
  const reopened=review();
  await reopened.app.loadWorkspace(next.downloads.at(-1).content);
  assert.equal(reopened.app.S.mini.events[0].baseline,baseline);
  assert.equal(reopened.app.S.reviewComplete,true);
});

test('review checkbox is independent of edits, survives single JSON restore and can be set without switching files',async()=>{
  const h=review(),{app}=h;
  await app.importFiles([source('a.txt'),source('b.txt')]);
  check(h,1);
  assert.equal(app.S.recording.name,'a.txt');
  assert.equal(app.S.unsaved,false);
  assert.equal(app.B.records[1].state.unsaved,true);
  app.switchRecording(app.B.records[1].id);
  assert.equal(app.S.dirty,false);
  const s=save(h);
  assert.equal(s.reviewComplete,true);
  check(h,1,false);
  await app.loadSession(asFile(s));
  assert.equal(app.S.reviewComplete,true);
  app.analyze();
  assert.equal(app.S.reviewComplete,false);
});

test('failed files and a valid EJP review keep their positions across a workspace round trip', async()=>{
  const h=review(),{app}=h;
  await app.importFiles([new File(['bad input'],'broken.txt'),source('valid.txt'),source('short.txt',{duration:55})]);
  assert.deepEqual(Array.from(app.B.records,r=>r.stage),['parse-failed','ready','analysis-failed']);
  app.S.mode='ejp';
  app.S.selectedId=app.S.ejp.events[2].id;
  app.S.viewStart=64.5;
  app.S.voltageOffsets.ejp=5;
  app.applyBaseline(-69);
  await app.saveWorkspace();
  const {app:restored}=review();
  await restored.loadWorkspace(h.downloads.at(-1).content);
  assert.deepEqual(Array.from(restored.B.records,r=>r.stage),['parse-failed','ready','analysis-failed']);
  assert.equal(restored.S.mode,'ejp');
  assert.equal(restored.S.selectedId,app.S.selectedId);
  assert.equal(restored.S.ejp.events[2].baseline,-69);
  assert.equal(restored.S.voltageOffsets.ejp,5);
  restored.undo();
  assert.notEqual(restored.S.ejp.events[2].baseline,-69);
  assert.equal(await restored.B.records[0].source.text(),'bad input');
  assert.equal(restored.B.records[2].state.recording.voltage.length,55*2000);
});

test('wrong ZIP, cancellation and an invalid second review never replace the open batch',async()=>{
  const h=review(),{app}=h;
  await app.importFiles([source('a.txt'),source('b.txt')]);
  await app.saveWorkspace();
  const valid=h.downloads.at(-1).content;
  const readonly=review({confirm:false});
  await readonly.app.importFiles([source('c.txt')]);
  await readonly.app.loadWorkspace(valid);
  assert.equal(readonly.app.B.records.length,1);
  assert.equal(readonly.app.S.recording.name,'c.txt');
  const archive=await zip.openBlob(valid);
  const entries=await Promise.all(archive.names.map(async name=>({name,data:await archive.read(name)})));
  const last=entries.find(x=>x.name==='reviews/0002.json');
  const state=JSON.parse(await last.data.text());
  state.session.recording.fingerprint='wrong';
  last.data=JSON.stringify(state);
  const damaged=await zip.packBlob(entries);
  app.toggleEvent(app.S.mini.events[0].id,false);
  const records=app.B.records;
  const live=app.S.mini;
  await assert.rejects(app.loadWorkspace(damaged),/b.txt.*원본/);
  await assert.rejects(app.loadWorkspace(await zip.packBlob([{name:'manifest.csv', data:'analysis'}])),/분석 파일 ZIP/);
  assert.equal(app.B.records,records);
  assert.equal(app.S.mini,live);
  assert.equal(live.events[0].accepted,false);
  assert.equal(app.S.unsaved,true);
});

test('both analysis download names end in the local calendar date',async()=>{
  const h=review(),{app}=h;
  assert.equal(app.localDate(new Date(2026,0,3,0,1)),'2026-01-03');
  await app.importFiles([source('original.txt')]);
  for(const all of [false,true]){
    await app.exportAnalysisBundle(all);
    const base=all?'EPANA-analysis-all':'original_analysis';
    assert.equal(h.downloads.at(-1).name,base+'_'+app.localDate()+'.zip');
  }
});
