'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Analysis=require('../analysis.js');
const {harness,syntheticRecording,save,archiveEntries}=require('./app-harness.cjs');

const batchApis=['B','saveCurrentRecord','switchRecording','importFiles','exportAnalysisBundle','moveVoltageView'];
const fixtures=new Map();
function txtFile(name,options={}) {
  const key=JSON.stringify(options);
  if(!fixtures.has(key)) {
    const rec=syntheticRecording(options),lines=new Array(rec.voltage.length);
    for(let i=0;i<lines.length;i++)lines[i]=`${i*rec.dt}\t${rec.voltage[i]}`;
    fixtures.set(key,lines.join('\n'));
  }
  return {name,text:async()=>fixtures.get(key)};
}
function batchHarness() {
  const h=harness({recording:false,expose:batchApis});
  for(const name of batchApis)assert.ok(h.app[name],`Batch API ${name} is missing.`);
  return h;
}
function parseCSV(text) {
  text=text.replace(/^\uFEFF/,'');
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++) {
    const ch=text[i];
    if(ch==='"') {if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
    else if(ch===','&&!quoted){row.push(cell);cell='';}
    else if(ch==='\n'&&!quoted){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';}
    else cell+=ch;
  }
  if(cell||row.length){row.push(cell.replace(/\r$/,''));rows.push(row);}
  return rows;
}

test('batch import continues after a malformed TXT and preserves input order',async()=>{
  const h=batchHarness(),{app}=h;
  await app.importFiles([txtFile('first.txt'),{name:'bad.txt',text:async()=>'0 -70\n0.001 invalid'},txtFile('third.txt',{miniAmplitude:1.1})]);
  const records=app.B.records;
  assert.deepEqual(Array.from(records,e=>e.name),['first.txt','bad.txt','third.txt']);
  assert.equal(records[0].stage,'ready');assert.equal(records[1].stage,'parse-failed');assert.equal(records[2].stage,'ready');
  assert.ok(records[1].error);assert.equal(records[1].state.recording,null);
  assert.equal(app.S.recording.name,'first.txt');assert.equal(app.B.currentId,records[0].id);
  assert.notEqual(records[0].state.fingerprint,records[2].state.fingerprint);
  app.switchRecording(records[1].id);app.updateButtons();
  assert.equal(app.S.recording,null);assert.equal(app.S.ejp,null);assert.equal(app.S.mini,null);
  assert.equal(h.element('save-session').disabled,true);
  assert.equal(h.element('export-analysis-files').disabled,true);
});

test('a wholly invalid batch leaves no stale results and a later valid file still loads',async()=>{
  const h=batchHarness(),{app}=h;
  await app.importFiles([{name:'broken-1.txt',text:async()=>''},{name:'broken-2.txt',text:async()=>'garbage'}]);
  assert.equal(app.B.records.length,2);assert.ok(app.B.records.every(r=>r.stage==='parse-failed'));
  assert.equal(app.S.recording,null);assert.equal(app.S.ejp,null);assert.equal(app.S.mini,null);
  app.updateButtons();assert.equal(h.element('save-session').disabled,true);
  await app.importFiles([txtFile('valid-after-errors.txt')]);
  const recovered=app.B.records[2];assert.equal(recovered.stage,'ready');
  app.switchRecording(recovered.id);assert.equal(app.S.recording.name,'valid-after-errors.txt');assert.ok(app.S.mini);
});

test('switching records isolates edits, baseline, undo, applied settings, draft inputs and references',async()=>{
  const h=batchHarness(),{app,element}=h;
  await app.importFiles([txtFile('a.txt'),txtFile('b.txt',{miniAmplitude:1.1})]);
  const [a,b]=app.B.records;
  const originalEJPBaseline=app.S.settings.ejp.baseline;
  const firstA=app.S.mini.events[0],secondA=app.S.mini.events[1];
  app.S.selectedId=firstA.id;element('baseline-value').value=firstA.baseline+.025;app.applyBaseline();
  const editedBaseline=firstA.baseline;app.toggleEvent(secondA.id,false);
  app.S.reference=[{id:101,time:firstA.time,amplitude:.7,baseline:-67.06,accepted:true}];app.S.referenceName='a.ASC';
  element('mini-start').value='unfinished draft';element('mini-end').value='64';
  app.switchRecording(b.id);
  assert.equal(app.S.recording.name,'b.txt');assert.equal(app.S.dirty,false);assert.equal(app.S.unsaved,false);
  assert.equal(app.S.undo.length,0);assert.equal(app.S.reference.length,0);
  assert.equal(element('mini-start').value,'3');
  element('ejp-baseline').value=-66.5;app.analyze();
  const secondB=app.S.mini.events[1];app.toggleEvent(secondB.id,false);
  app.S.referenceName='b.ASC';element('mini-start').value='6';element('mini-end').value='66';
  app.switchRecording(a.id);
  assert.equal(app.S.mini.events[0].baseline,editedBaseline);
  assert.equal(app.S.mini.events.find(e=>e.id===secondA.id).accepted,false);
  assert.equal(app.S.undo.length,2);assert.equal(app.S.audit.length,2);
  assert.equal(app.S.settings.ejp.baseline,originalEJPBaseline);assert.equal(app.S.settings.mini.start,3);
  assert.equal(element('mini-start').value,'unfinished draft');assert.equal(element('mini-end').value,'64');
  assert.equal(app.S.referenceName,'a.ASC');
  assert.equal(app.S.reference[0].id,101);assert.equal(app.S.unsaved,true);
  app.undo();assert.equal(app.S.mini.events.find(e=>e.id===secondA.id).accepted,true);
  app.switchRecording(b.id);
  assert.equal(app.S.settings.ejp.baseline,-66.5);assert.equal(app.S.referenceName,'b.ASC');
  assert.equal(element('mini-start').value,'6');assert.equal(element('mini-end').value,'66');
  assert.equal(app.S.mini.events.find(e=>e.id===secondB.id).accepted,false);
  assert.equal(app.S.undo.length,1);assert.equal(app.S.unsaved,true);
});

test('new batch append retains the active edited record and same-name files remain distinct',async()=>{
  const h=batchHarness(),{app}=h;
  await app.importFiles([txtFile('duplicate.txt')]);
  const originalId=app.B.currentId;app.toggleEvent(app.S.mini.events[0].id,false);
  const fingerprint=app.S.fingerprint;
  await app.importFiles([txtFile('duplicate.txt',{miniAmplitude:1.2})]);
  assert.equal(app.B.records.length,2);assert.equal(app.B.currentId,originalId);
  assert.equal(app.S.fingerprint,fingerprint);assert.equal(app.S.mini.events[0].accepted,false);
  assert.equal(app.S.unsaved,true);assert.notEqual(app.B.records[0].id,app.B.records[1].id);
  app.switchRecording(app.B.records[1].id);
  assert.notEqual(app.S.fingerprint,fingerprint);assert.equal(app.S.mini.events[0].accepted,true);
});

test('file-list buttons switch records while retaining per-file review changes', async () => {
  const h = batchHarness();
  const {app, element} = h;
  await app.importFiles([txtFile('list-a.txt'), txtFile('list-b.txt')]);
  const firstId = app.S.mini.events[0].id;
  app.toggleEvent(firstId, false);
  const list = element('recording-list');
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0].children[0].children[0].textContent, 'list-a.txt');
  list.children[1].children[0].handlers.click();
  assert.equal(app.S.recording.name, 'list-b.txt');
  assert.equal(app.S.mini.events[0].accepted, true);
  list.children[0].children[0].handlers.click();
  assert.equal(app.S.recording.name, 'list-a.txt');
  assert.equal(app.S.mini.events.find(event => event.id === firstId).accepted, false);
  app.S.busy = true;
  app.updateButtons();
  assert.ok(list.children.every(row => row.children[0].disabled && row.children[1].children[0].disabled));
});

test('import accepts only TXT and reads its time column as seconds', async () => {
  const {app} = batchHarness();
  await app.importFiles([
    {name:'unsupported.abf', arrayBuffer:async () => {throw new Error('Unexpected ABF parse');}},
    txtFile('seconds_ms.TXT'),
  ]);
  const [unsupported, valid] = app.B.records;
  assert.equal(unsupported.stage, 'parse-failed');
  assert.match(unsupported.error, /초\(s\).*TXT/);
  assert.equal(valid.stage, 'ready');
  assert.equal(valid.state.recording.sampleRate, 2000);
  assert.equal(valid.state.recording.duration, 70);
  assert.equal(valid.importTimeUnit, 's');
});

test('each file retains independent mEJP and EJP vertical viewport positions', async () => {
  const {app} = batchHarness();
  await app.importFiles([txtFile('vertical-a.txt'), txtFile('vertical-b.txt')]);
  const [a, b] = app.B.records;
  app.moveVoltageView(1);
  app.S.mode = 'ejp';
  app.moveVoltageView(-1);
  app.switchRecording(b.id);
  assert.equal(app.S.voltageOffsets.mini, 0);
  assert.equal(app.S.voltageOffsets.ejp, 0);
  app.moveVoltageView(-1);
  app.switchRecording(a.id);
  assert.equal(app.S.mode, 'ejp');
  assert.equal(app.S.voltageOffsets.mini, .5);
  assert.equal(app.S.voltageOffsets.ejp, -5);
  app.switchRecording(b.id);
  assert.equal(app.S.mode, 'mini');
  assert.equal(app.S.voltageOffsets.mini, -.5);
  assert.equal(app.S.voltageOffsets.ejp, 0);
});

test('failed analysis retains a parsed recording and can be repaired without reloading other records',async()=>{
  const h=batchHarness(),{app,element}=h;
  await app.importFiles([txtFile('short.txt',{duration:62,ejpTimes:[]}),txtFile('good.txt')]);
  const [short,good]=app.B.records;
  assert.equal(short.stage,'analysis-failed');assert.ok(short.state.recording);assert.ok(short.error);
  app.switchRecording(short.id);app.updateButtons();
  assert.equal(element('run-analysis').disabled,false);assert.equal(element('export-analysis-files').disabled,false);
  element('mini-start').value='0';element('mini-end').value='60';app.analyze();app.saveCurrentRecord();
  assert.equal(short.stage,'ready');assert.ok(!short.error);assert.equal(short.state.settings.mini.start,0);
  app.switchRecording(good.id);assert.equal(app.S.settings.mini.start,3);
  assert.equal(app.S.recording.name,'good.txt');
});

test('batch CSV uses each reviewed result, includes failed rows, preserves order and does not mark sessions saved',async()=>{
  const h=batchHarness(),{app}=h;
  await app.importFiles([txtFile('a.txt'),{name:'bad.txt',text:async()=>'not a recording'},txtFile('b.txt',{miniAmplitude:1.1})]);
  const [a,bad,b]=app.B.records;
  app.switchRecording(a.id);app.toggleEvent(app.S.mini.events[0].id,false);
  const expectedA=Analysis.summarize(app.S.ejp.events,app.S.mini.events,60);
  app.switchRecording(b.id);app.toggleEvent(app.S.mini.events[1].id,false);app.toggleEvent(app.S.mini.events[2].id,false);
  const expectedB=Analysis.summarize(app.S.ejp.events,app.S.mini.events,60);
  await app.exportAnalysisBundle(true);
  const rows=parseCSV(archiveEntries(h.downloads.at(-1)).get('전체 기록 요약.csv').toString('utf8')),header=rows.shift();
  assert.deepEqual(header.slice(0,5),['Recording','EJP (mV)','mEJP (mV)','mEJP freq (Hz)','EJP/mEJP (Quantal content)']);
  assert.deepEqual(rows.map(row=>row[0]),['a.txt','bad.txt','b.txt']);
  const status=header.indexOf('Status'),error=header.indexOf('Error');
  assert.ok(status>=0&&error>=0);
  for(const [row,expected] of [[rows[0],expectedA],[rows[2],expectedB]]) {
    assert.equal(Number(row[1]),expected.ejp);assert.equal(Number(row[2]),expected.mejp);
    assert.equal(Number(row[3]),expected.frequency);assert.equal(Number(row[4]),expected.quantalContent);
    assert.equal(row[status],'ready');
  }
  assert.deepEqual(rows[1].slice(1,5),['','','','']);assert.equal(rows[1][status],'parse-failed');assert.ok(rows[1][error]);
  assert.ok(bad.error);assert.equal(app.S.unsaved,true);
  app.switchRecording(a.id);assert.equal(app.S.unsaved,true);
  save(h);assert.equal(app.S.unsaved,false);
  app.switchRecording(b.id);assert.equal(app.S.unsaved,true);
  app.switchRecording(a.id);assert.equal(app.S.unsaved,false);
});

test('beforeunload protects an unsaved inactive record and clears only after that record is saved',async()=>{
  const h=batchHarness(),{app}=h;
  await app.importFiles([txtFile('edited.txt'),txtFile('untouched.txt',{miniAmplitude:1.1})]);
  const [a,b]=app.B.records;
  app.toggleEvent(app.S.mini.events[0].id,false);app.switchRecording(b.id);
  assert.equal(app.S.unsaved,false);
  let prevented=false;
  h.windowEvents.beforeunload({preventDefault(){prevented=true;}});
  assert.equal(prevented,true);
  app.switchRecording(a.id);save(h);app.switchRecording(b.id);
  prevented=false;h.windowEvents.beforeunload({preventDefault(){prevented=true;}});
  assert.equal(prevented,false);
});
