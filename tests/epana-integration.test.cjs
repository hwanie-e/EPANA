'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const A=require('../analysis.js'),IO=require('../io.js');
const {harness,syntheticRecording,save,asFile,clone}=require('./app-harness.cjs');
const apis=['B','saveCurrentRecord','switchRecording','importFiles','exportAnalysisBundle','eventABFForState'];
function batch(){const h=harness({recording:false,expose:apis});for(const name of apis)assert.ok(h.app[name],`Missing ${name}`);return h;}
const fixtures=new Map();
function file(name,options={}){
  const key=JSON.stringify(options);
  if(!fixtures.has(key)){
    const r=syntheticRecording(),rows=new Array(r.voltage.length);
    for(let i=0;i<rows.length;i++){
      const t=i*r.dt,drift=options.drift&&t>=63?(t-66)*.8:0;
      const time=t+(options.gapAt!==undefined&&t>=options.gapAt ? .175 : 0);
      rows[i]=`${time}\t${r.voltage[i]+drift+(options.offset||0)}`;
    }
    fixtures.set(key,rows.join('\n'));
  }
  return {name,text:async()=>fixtures.get(key)};
}
const hash=values=>crypto.createHash('sha256').update(Buffer.from(values.buffer,values.byteOffset,values.byteLength)).digest('hex');
function csv(text){
  text=text.replace(/^\uFEFF/,'');const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
    else if(c===','&&!quoted){row.push(cell);cell='';}else if(c==='\n'&&!quoted){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';}else cell+=c;}
  if(cell||row.length){row.push(cell.replace(/\r$/,''));rows.push(row);}return rows;
}
function unzip(download){
  const b=Buffer.from(download.content),end=b.length-22;assert.equal(b.readUInt32LE(end),0x06054b50);const entries=new Map();let p=b.readUInt32LE(end+16);
  for(let i=0;i<b.readUInt16LE(end+10);i++){
    assert.equal(b.readUInt32LE(p),0x02014b50);const n=b.readUInt16LE(p+28),name=b.toString('utf8',p+46,p+46+n);
    const local=b.readUInt32LE(p+42),size=b.readUInt32LE(p+24),start=local+30+b.readUInt16LE(local+26)+b.readUInt16LE(local+28);
    assert.equal(entries.has(name),false);entries.set(name,b.subarray(start,start+size));p+=46+n+b.readUInt16LE(p+30)+b.readUInt16LE(p+32);
  }assert.equal(p,end);return entries;
}
function metric(app){return A.summarize(app.S.ejp.events,app.S.mini.events,60);}
function currentEJP(app,id){return app.S.ejp.events.find(e=>e.id===id);}
function setManualEJP(h,id,baseline){h.app.S.mode='ejp';h.app.S.selectedId=id;h.element('baseline-value').value=baseline;h.app.applyBaseline();}

test('new analysis measures each EJP from its own baseline while the common baseline controls detection only',async()=>{
  const h=batch(),{app,element}=h;await app.importFiles([file('drifting.txt',{drift:true})]);
  element('ejp-detection-mode').value='0';app.analyze();
  assert.equal(A.VERSION,'epana-1.1.0');assert.equal(app.S.settings.ejp.amplitudeMode,1);assert.equal(app.S.ejp.events.length,3);
  const before=clone(app.S.ejp.events),mini=clone(app.S.mini.events);
  assert.ok(Math.abs(before[0].baseline-before[2].baseline)>2,'Three distinct local baselines follow drift');
  for(const event of before){
    assert.ok(Number.isInteger(event.baselineStartIndex)&&Number.isInteger(event.baselineEndIndex));
    assert.ok(event.baselineEndIndex>event.baselineStartIndex);assert.ok(Number.isInteger(event.onsetIndex));
    assert.ok(event.onsetIndex<event.peakIndex);assert.equal(event.amplitude,event.peak-event.baseline);
  }
  element('ejp-baseline').value=Number(element('ejp-baseline').value)+.5;app.analyze();
  assert.equal(app.S.ejp.events.length,3);
  for(let i=0;i<3;i++){
    const after=app.S.ejp.events[i];assert.equal(after.peakIndex,before[i].peakIndex);
    assert.ok(Math.abs(after.amplitude-before[i].amplitude)<.1,'Changing a detection baseline must not directly offset every amplitude');
  }
  assert.deepEqual(clone(app.S.mini.events),mini);
});

test('manual EJP baseline updates mean and quantal content, preserves peaks and mEJPs, and undo restores it',async()=>{
  const h=batch(),{app}=h;await app.importFiles([file('reviewed.txt',{drift:true})]);
  const initial=clone(app.S.ejp.events[1]),before=metric(app),mini=clone(app.S.mini.events),raw=hash(app.S.recording.voltage),filtered=hash(app.S.ejp.filtered);
  setManualEJP(h,initial.id,initial.baseline+.4);const edited=currentEJP(app,initial.id),after=metric(app);
  assert.equal(edited.baseline,initial.baseline+.4);assert.equal(edited.peak,initial.peak);assert.equal(edited.peakIndex,initial.peakIndex);
  assert.ok(Math.abs(edited.amplitude-(initial.amplitude-.4))<1e-10);assert.equal(edited.baselineOverridden,true);
  assert.ok(Math.abs(after.ejp-(before.ejp-.4/3))<1e-10);assert.equal(after.mejp,before.mejp);assert.equal(after.frequency,before.frequency);
  assert.equal(after.quantalContent,after.ejp/after.mejp);assert.equal(hash(app.S.recording.voltage),raw);assert.equal(hash(app.S.ejp.filtered),filtered);
  assert.deepEqual(clone(app.S.mini.events),mini);assert.equal(app.S.unsaved,true);
  app.undo();assert.equal(currentEJP(app,initial.id).baseline,initial.baseline);assert.equal(currentEJP(app,initial.id).amplitude,initial.amplitude);
  assert.equal(metric(app).ejp,before.ejp);
  const snapshot=clone(app.S.ejp.events),undoCount=app.S.undo.length;
  assert.throws(()=>setManualEJP(h,initial.id,initial.peak));assert.deepEqual(clone(app.S.ejp.events),snapshot);assert.equal(app.S.undo.length,undoCount);
});

test('EJP manual baseline remains isolated across recording switches and survives EPANA save/restore',async()=>{
  const h=batch(),{app}=h;await app.importFiles([file('A.txt',{drift:true}),file('B.txt',{offset:8})]);
  const [a,b]=app.B.records,event=clone(app.S.ejp.events[0]),mini=clone(app.S.mini.events);
  setManualEJP(h,event.id,event.baseline+.3);const modified=clone(currentEJP(app,event.id));
  const session=save(h);assert.equal(session.format,'epana-review-session');assert.equal(session.engineVersion,A.VERSION);
  app.switchRecording(b.id);assert.equal(app.S.ejp.events.some(e=>e.baselineOverridden),false);
  app.switchRecording(a.id);assert.deepEqual(clone(currentEJP(app,event.id)),modified);
  app.analyze();assert.notEqual(currentEJP(app,event.id).baseline,modified.baseline);
  await app.loadSession(asFile(session));assert.deepEqual(clone(currentEJP(app,event.id)),modified);
  assert.deepEqual(clone(app.S.mini.events),mini);assert.equal(app.S.settings.ejp.amplitudeMode,1);assert.equal(app.S.unsaved,false);
  assert.equal(currentEJP(app,event.id).baselineStartIndex,modified.baselineStartIndex);
  assert.equal(currentEJP(app,event.id).onsetIndex,modified.onsetIndex);
});

test('summary, quantal content, event ABF mapping and bundle info use the manually reviewed EJP baseline',async()=>{
  const h=batch(),{app}=h;await app.importFiles([file('mapping.txt',{drift:true})]);
  const event=clone(app.S.ejp.events[0]),beforeABF=app.eventABFForState(app.S);
  setManualEJP(h,event.id,event.baseline+.6);const expected=metric(app);
  app.exportSummary();const [header,values]=csv(h.downloads.at(-1).content);
  assert.equal(Number(values[header.indexOf('EJP (mV)')]),expected.ejp);
  assert.equal(Number(values[header.indexOf('EJP/mEJP (Quantal content)')]),expected.quantalContent);
  await app.exportAnalysisBundle(false);const entries=unzip(h.downloads.at(-1));
  const mapping=JSON.parse([...entries].find(([n])=>n.endsWith('_EJP_mapping.json'))[1].toString('utf8'));
  const info=JSON.parse([...entries].find(([n])=>n.endsWith('_analysis_info.json'))[1].toString('utf8'));
  const mapped=mapping.sweeps.find(e=>e.id===event.id);assert.equal(mapped.baseline_mV,event.baseline+.6);
  assert.equal(mapped.amplitude_mV,currentEJP(app,event.id).amplitude);
  assert.ok(Math.abs(mapped.peakInSweep_mV-mapped.baselineInSweep_mV-mapped.amplitude_mV)<1e-10);
  assert.equal(info.summary.ejp,expected.ejp);assert.equal(info.summary.quantalContent,expected.quantalContent);
  assert.equal(info.settings.ejp.amplitudeMode,1);
  const afterABF=app.eventABFForState(app.S);
  assert.equal(hash(IO.parseABF(beforeABF.buffer).voltage),hash(IO.parseABF(afterABF.buffer).voltage),'Baseline editing changes the measurement, not exported filtered samples');
});

test('historical Ephys sessions keep global-baseline amplitudes until explicit reanalysis chooses local EJP baselines',async()=>{
  for(const version of ['1.0.0','1.2.0','1.3.0']){
    const h=batch(),{app,element}=h;await app.importFiles([file('legacy.txt',{drift:true})]);
    element('ejp-detection-mode').value='0';element('ejp-trigger').value=13.91;if(version==='1.0.0')element('mini-detector').value=1;app.analyze();
    const fixed=A.analyzeEJP(app.S.recording,{...app.S.settings.ejp,detectionMode:0,amplitudeMode:0});
    app.S.ejp=fixed;app.S.settings.ejp={...fixed.settings};app.S.autoEJP=clone(fixed.events);
    const legacy=save(h);legacy.format='ephys-review-session';legacy.engineVersion=version;delete legacy.settings.ejp.amplitudeMode;delete legacy.settings.ejp.detectionMode;
    const localFields=['detectionBaseline','baselineMethod','onsetIndex','onsetTime','baselineStartIndex','baselineEndIndex','baselineStartTime','baselineEndTime','baselineNoise','baselineSlope'];
    for(const events of [legacy.events.ejp,legacy.automatic.ejp])for(const e of events)for(const key of localFields)delete e[key];
    if(version==='1.0.0')for(const key of ['detectorVersion','minRiseCoherence','minRiseSNR','minRiseContrast'])delete legacy.settings.mini[key];
    const oldAmplitudes=legacy.events.ejp.map(e=>e.amplitude),oldMini=clone(legacy.events.mini);
    await app.loadSession(asFile(legacy));assert.equal(app.S.settings.ejp.amplitudeMode,0);assert.equal(app.S.settings.ejp.detectionMode,0);assert.equal(app.S.settings.ejp.trigger,13.91);
    assert.deepEqual(Array.from(app.S.ejp.events,e=>e.amplitude),oldAmplitudes);assert.deepEqual(clone(app.S.mini.events),oldMini);
    app.analyze();assert.equal(app.S.settings.ejp.amplitudeMode,1);assert.equal(app.S.settings.ejp.trigger,13.91);
    assert.equal(app.S.ejp.events.length,oldAmplitudes.length);
    assert.ok(app.S.ejp.events.some((e,i)=>Math.abs(e.amplitude-oldAmplitudes[i])>.2));
    assert.deepEqual(clone(app.S.mini.events),oldMini);
  }
});

test('first-discontinuity prefix is explicit in loaded data, saved session and analysis bundle',async()=>{
  const h=batch(),{app}=h;await app.importFiles([file('원본 간격.txt',{gapAt:69})]);
  assert.equal(app.S.recording.name,'원본 간격.txt');assert.equal(app.S.recording.voltage.length,138000);
  assert.equal(app.S.recording.continuity.truncated,true);assert.equal(app.S.recording.continuity.originalSamples,140000);
  assert.equal(app.S.recording.continuity.keptSamples,138000);assert.equal(app.S.recording.continuity.droppedSamples,2000);
  assert.ok(app.S.recording.warnings.length);assert.equal(app.S.mini.events.length,3);
  const session=save(h);assert.equal(session.recording.continuity.truncated,true);assert.equal(session.recording.continuity.keptSamples,138000);
  await app.exportAnalysisBundle(false);const entries=unzip(h.downloads.at(-1));
  const rawEntry=[...entries].find(([name])=>name.endsWith('.abf')&&!name.endsWith('_EJP_Events.abf'));
  assert.ok(rawEntry);assert.equal(IO.parseABF(rawEntry[1]).voltage.length,138000);
  const mapping=JSON.parse([...entries].find(([n])=>n.endsWith('_EJP_mapping.json'))[1].toString('utf8'));
  assert.equal(mapping.sourceContinuity.truncated,true);assert.equal(mapping.sourceContinuity.keptSamples,138000);
  const manifest=entries.get('manifest.csv').toString('utf8');
  assert.match(manifest,/prefix|연속|앞부분/i,'Manifest identifies partial source output');
});
