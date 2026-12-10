'use strict';
// Real headless Edge validation: original recordings, rendered review controls and actual downloads.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{execFileSync}=require('node:child_process');
const runtime=process.env.EPHYS_RUNTIME||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1205-1369-0_26.1205.1369.0_x64__3k8sg7r9htsxt/dependencies';
const {chromium}=require(path.join(runtime,'node/node_modules/playwright'));
const IO=require('../io.js'),A=require('../analysis.js'),root=path.resolve(__dirname,'../..');
const out=path.join(root,'tmp/epana-browser'),html=path.resolve(__dirname,'../EPANA.html');fs.mkdirSync(out,{recursive:true});
const readJSON=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const voltageHash=v=>hash(Buffer.from(v.buffer,v.byteOffset,v.byteLength));
const config=readJSON(path.join(root,'analysis-2026-12-07-0min/analysis-config.json'));
const inputs=config.records.map(r=>({...r,file:r.originalPath}));
const oldFolder=path.join(root,'tmp/v13-browser');
const oldSessions=inputs.map(r=>readJSON(path.join(oldFolder,fs.readdirSync(oldFolder).find(n=>n.startsWith(r.id+'__')&&n.endsWith('_review.json')))));
const oldSessionPaths=inputs.map(r=>path.join(oldFolder,fs.readdirSync(oldFolder).find(n=>n.startsWith(r.id+'__')&&n.endsWith('_review.json'))));
const report={status:'running',startedAt:new Date().toISOString(),html:{path:html,sha256:hash(fs.readFileSync(html))},
  inputs:inputs.map(r=>({id:r.id,path:r.file,sha256:hash(fs.readFileSync(r.file))})),checks:[],records:[],downloads:[],screenshots:[],pageErrors:[],consoleErrors:[],network:[],dialogs:[]};
const check=(name,data={})=>{report.checks.push({name,passed:true,...data});console.log('PASS '+name);};
const mean=values=>values.reduce((sum,v)=>sum+v,0)/values.length;
function csv(text){
  text=text.replace(/^\uFEFF/,'');const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
    else if(c===','&&!quoted){row.push(cell);cell='';}else if(c==='\n'&&!quoted){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';}else cell+=c;}
  if(cell||row.length){row.push(cell.replace(/\r$/,''));rows.push(row);}return rows;
}
function unzip(file){
  const b=fs.readFileSync(file),end=b.length-22;assert.equal(b.readUInt32LE(end),0x06054b50);let p=b.readUInt32LE(end+16);const result=new Map();
  for(let i=0;i<b.readUInt16LE(end+10);i++){
    assert.equal(b.readUInt32LE(p),0x02014b50);assert.equal(b.readUInt16LE(p+10),0);const n=b.readUInt16LE(p+28),name=b.toString('utf8',p+46,p+46+n);
    const local=b.readUInt32LE(p+42),size=b.readUInt32LE(p+24),start=local+30+b.readUInt16LE(local+26)+b.readUInt16LE(local+28);
    assert.equal(result.has(name),false);result.set(name,b.subarray(start,start+size));p+=46+n+b.readUInt16LE(p+30)+b.readUInt16LE(p+32);
  }assert.equal(p,end);return result;
}
const parseABF=b=>IO.parseABF(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength));
function validateMini(bytes,events){
  const rows=csv(bytes.toString('utf8'));assert.deepEqual(rows.shift(),['Time (ms)','Amplitude (mV)']);
  const expected=events.filter(e=>e.accepted!==false).sort((a,b)=>a.time-b.time);assert.equal(rows.length,expected.length);
  for(let i=0;i<rows.length;i++){assert.equal(rows[i].length,2);assert.ok(Math.abs(Number(rows[i][0])-expected[i].time*1000)<1e-8);assert.ok(Math.abs(Number(rows[i][1])-expected[i].amplitude)<1e-10);}return rows.length;
}
function bundleCheck(file,sessions){
  const entries=unzip(file),table=csv(entries.get('manifest.csv').toString('utf8')),header=table.shift();
  const manifest=table.map(row=>Object.fromEntries(header.map((k,i)=>[k,row[i]])));assert.equal(manifest.length,sessions.length*3);assert.ok(manifest.every(r=>r.Status==='saved'));
  const outputs=[];
  for(const session of sessions){
    const name=session.recording.name,input=inputs.find(r=>path.basename(r.file)===name),source=IO.parseText(fs.readFileSync(input.file,'utf8'),{name,timeUnit:'s'});
    const rows=manifest.filter(r=>r.Recording===name),rawName=rows.find(r=>r.Output==='Raw ABF').File,eventName=rows.find(r=>r.Output==='EJP events ABF').File;
    const miniName=rows.find(r=>r.Output==='mEJP time/amplitude').File,prefix=rawName.slice(0,-4),rawBytes=entries.get(rawName),raw=parseABF(rawBytes),event=parseABF(entries.get(eventName));
    assert.equal(raw.isContinuous,true);assert.equal(raw.voltage.length,source.voltage.length);assert.equal(event.isContinuous,false);
    let rawError=0;for(let i=0;i<raw.voltage.length;i++)rawError=Math.max(rawError,Math.abs(raw.voltage[i]-source.voltage[i]));assert.ok(rawError<=raw.quantizationStep/2+1e-9);
    const mapping=JSON.parse(entries.get(prefix+'_EJP_mapping.json').toString('utf8')),info=JSON.parse(entries.get(prefix+'_analysis_info.json').toString('utf8'));
    assert.deepEqual(mapping.sourceContinuity,source.continuity);assert.deepEqual(info.sourceContinuity,source.continuity);
    const wanted=session.events.ejp.filter(e=>e.accepted!==false).sort((a,b)=>a.time-b.time),filtered=A.gaussianFilter(source.voltage,source.sampleRate,session.settings.ejp.cutoffHz);
    assert.equal(event.sweeps.length,wanted.length);let eventError=0;
    for(let i=0;i<wanted.length;i++){
      const map=mapping.sweeps[i],e=wanted[i],sweep=event.sweeps[i];assert.equal(map.id,e.id);assert.equal(map.baseline_mV,e.baseline);assert.equal(map.amplitude_mV,e.amplitude);
      assert.equal(map.peakIndex,e.peakIndex);assert.equal(map.paddingSamples,0);assert.equal(sweep[0],0);assert.equal(map.zeroOffset_mV,filtered[map.sourceStartIndex]);
      assert.ok(Math.abs(map.peakInSweep_mV-map.baselineInSweep_mV-e.amplitude)<1e-10);
      for(let j=0;j<sweep.length;j++)eventError=Math.max(eventError,Math.abs(sweep[j]-filtered[map.sourceStartIndex+j]+map.zeroOffset_mV));
    }assert.ok(eventError<=event.quantizationStep/2+1e-9);
    const miniCount=validateMini(entries.get(miniName),session.events.mini);assert.equal(info.settings.ejp.amplitudeMode,1);assert.equal(info.summary.miniCount,miniCount);
    assert.equal(info.summary.ejp,mean(wanted.map(e=>e.amplitude)));assert.equal(info.summary.quantalContent,info.summary.ejp/info.summary.mejp);
    if(source.continuity.truncated){
      assert.match(rawName,/_prefix\//);assert.match(rawName,/_prefix\.abf$/);assert.match(rows.map(r=>r.Details).join(' '),/연속|앞부분|prefix/i);
      assert.ok(rawBytes.subarray(0,6144).toString('ascii').includes('PREFIX ONLY'));assert.equal(raw.voltage.length,276350);
    }
    outputs.push({recording:name,continuity:source.continuity,ejpCount:wanted.length,miniCount,rawMaximumError_mV:rawError,eventMaximumError_mV:eventError,
      raw:{name:rawName,sampleRate:raw.sampleRate,sweeps:1,points:raw.voltage.length,voltageSHA256:voltageHash(raw.voltage)},
      events:{name:eventName,sampleRate:event.sampleRate,sweeps:event.sweeps.length,points:event.voltage.length,voltageSHA256:voltageHash(event.voltage)}});
  }
  assert.equal(entries.size,sessions.length*5+2);return {path:file,sha256:hash(fs.readFileSync(file)),entries:entries.size,outputs};
}
async function main(){
  const browser=await chromium.launch({channel:'msedge',headless:true});report.browserVersion=browser.version();
  const context=await browser.newContext({acceptDownloads:true,viewport:{width:1560,height:1080},deviceScaleFactor:1,serviceWorkers:'block'}),page=await context.newPage();page.setDefaultTimeout(20000);
  page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('console',m=>{if(m.type()==='error')report.consoleErrors.push(m.text());});
  page.on('dialog',async d=>{report.dialogs.push({type:d.type(),message:d.message()});await d.accept();});await page.route(/^https?:/,r=>{report.network.push(r.request().url());return r.abort();});
  async function idle(){await page.waitForFunction(()=>!document.querySelector('#status').classList.contains('busy')&&!document.querySelector('#recording-select').disabled);assert.equal(await page.locator('#error').isVisible(),false,await page.locator('#error').textContent());}
  async function download(id,label){const pending=page.waitForEvent('download');await page.locator('#'+id).click();const d=await pending,file=path.join(out,label+'__'+d.suggestedFilename());await d.saveAs(file);report.downloads.push({button:id,path:file,bytes:fs.statSync(file).size});return file;}
  async function save(label){const file=await download('save-session',label);return {file,session:readJSON(file)};}
  async function screenshot(name){const file=path.join(out,name);await page.screenshot({path:file,fullPage:true});report.screenshots.push(file);}
  async function snapshot(){return page.evaluate(()=>({fields:Object.fromEntries(['recording-select','ejp-baseline','ejp-trigger','baseline-value'].map(id=>[id,document.getElementById(id).value])),
    metrics:Object.fromEntries(['metric-ejp','metric-mini','metric-frequency','metric-quantal','metric-ejp-count','metric-mini-count','review-badge','selected-time','selected-baseline'].map(id=>[id,document.getElementById(id).textContent])),accepted:[...document.querySelectorAll('#event-rows input')].map(e=>e.checked)}));}
  try{
    await page.goto(pathToFileURL(html).href);assert.match(await page.locator('.brand').innerText(),/EPANA.*v1\.0/s);assert.equal(await page.locator('#ejp-trigger').inputValue(),'5');
    await page.locator('#recording-file').setInputFiles(inputs.map(r=>r.file));await page.waitForFunction(()=>document.querySelector('#recording-select').options.length===6);await idle();
    assert.match(await page.locator('#batch-progress').innerText(),/분석 완료 6개/);assert.match(await page.locator('#file-info').innerText(),/276,350/);
    assert.match(await page.locator('#warnings').innerText(),/276,350\s*\/\s*277,050/);
    assert.match(await page.locator('#warnings').innerText(),/700개 표본은 분석과 ABF 출력에서 제외/);
    const options=await page.locator('#recording-select option').evaluateAll(nodes=>nodes.map(n=>({value:n.value,label:n.textContent}))),sessions=[];
    for(let i=0;i<inputs.length;i++){
      await page.locator('#recording-select').selectOption(options[i].value);const saved=await save(inputs[i].id),s=saved.session;sessions.push(s);
      assert.equal(s.format,'epana-review-session');assert.equal(s.engineVersion,'epana-1.0.0');assert.equal(s.settings.ejp.amplitudeMode,1);assert.equal(s.settings.ejp.trigger,5);
      assert.equal(s.recording.name,path.basename(inputs[i].file));assert.equal(s.settings.ejp.baseline,inputs[i].baseline);
      assert.deepEqual(s.events.mini,oldSessions[i].events.mini,'mEJP events remain exactly equal to the previous validated algorithm');
      assert.deepEqual(s.events.ejp.map(e=>e.peakIndex),oldSessions[i].events.ejp.map(e=>e.peakIndex),'Detection geometry remains unchanged');
      report.records.push({id:inputs[i].id,baseline:s.settings.ejp.baseline,ejpCount:s.events.ejp.length,miniCount:s.events.mini.length,
        oldEJPMean:mean(oldSessions[i].events.ejp.map(e=>e.amplitude)),newEJPMean:mean(s.events.ejp.map(e=>e.amplitude)),
        eventBaselineRange:[Math.min(...s.events.ejp.map(e=>e.baseline)),Math.max(...s.events.ejp.map(e=>e.baseline))],continuity:s.recording.continuity});
    }
    assert.equal(sessions[0].recording.points,276350);assert.equal(sessions[0].recording.continuity.truncated,true);
    assert.equal(sessions[0].recording.continuity.keptSamples,276350);assert.equal(sessions[0].recording.continuity.firstDiscontinuity.reason,'gap');
    assert.deepEqual(report.records.map(r=>r.ejpCount),[30,37,37,33,31,30]);
    check('original six TXT files import directly; original file1 visibly retains 276350 samples before its first gap');
    check('EJP detection count and all mEJP measurements remain unchanged while EJP amplitudes use individual baselines',{comparison:report.records});
    await page.locator('#recording-select').selectOption(options[0].value);await page.locator('#tab-ejp').click();await page.locator('#event-rows tr[data-event-id]').first().click();
    assert.equal(await page.locator('#baseline-editor').isVisible(),true);assert.match(await page.locator('#selected-note').innerText(),/상승 시작/);
    await page.locator('#view-width').selectOption('0.25');await page.locator('#recording-title').scrollIntoViewIfNeeded();await screenshot('EJP-local-baseline-and-onset.png');
    const automatic=sessions[0].events.ejp[0],miniBefore=sessions[0].events.mini;
    await page.locator('#baseline-value').fill(String(automatic.baseline+.2));await page.locator('#apply-baseline').click();
    const modified=await save('manual-EJP');let edited=modified.session.events.ejp.find(e=>e.id===automatic.id);
    assert.equal(edited.baseline,automatic.baseline+.2);assert.ok(Math.abs(edited.amplitude-automatic.amplitude+.2)<1e-10);assert.equal(edited.peakIndex,automatic.peakIndex);
    assert.equal(edited.baselineOverridden,true);assert.deepEqual(modified.session.events.mini,miniBefore);assert.equal(modified.session.settings.ejp.baseline,sessions[0].settings.ejp.baseline);
    await page.locator('#undo').click();const undone=await save('undo-EJP');assert.equal(undone.session.events.ejp.find(e=>e.id===automatic.id).baseline,automatic.baseline);
    await page.locator('#session-file').setInputFiles(modified.file);await idle();const restored=await save('restored-EJP');
    assert.deepEqual(restored.session.events,modified.session.events);sessions[0]=restored.session;
    check('EJP baseline editor changes only the selected amplitude; undo and EPANA session restore retain all measurements');
    await page.locator('#recording-select').selectOption(options[1].value);await page.locator('#session-file').setInputFiles(oldSessionPaths[1]);await idle();
    assert.match(await page.locator('#warnings').innerText(),/이전 세션.*공통 baseline/s);
    const legacy=await save('legacy-1.3-restored');assert.equal(legacy.session.settings.ejp.amplitudeMode,0);
    assert.deepEqual(legacy.session.events.ejp.map(e=>e.amplitude),oldSessions[1].events.ejp.map(e=>e.amplitude));assert.deepEqual(legacy.session.events.mini,oldSessions[1].events.mini);
    await page.locator('#run-analysis').click();await idle();const rerun=await save('legacy-explicit-rerun');assert.equal(rerun.session.settings.ejp.amplitudeMode,1);
    assert.deepEqual(rerun.session.events.ejp,sessions[1].events.ejp);assert.deepEqual(rerun.session.events.mini,sessions[1].events.mini);sessions[1]=rerun.session;
    check('old Ephys1.3 session preserves original amplitudes; explicit reanalysis switches to local baselines without changing mEJP');
    await page.locator('#recording-select').selectOption(options[0].value);await page.locator('#tab-ejp').click();await page.locator('#event-rows tr[data-event-id]').first().click();
    const before=await snapshot(),selectedFile=await download('export-analysis-files','selected');await idle();assert.deepEqual(await snapshot(),before);
    report.selectedBundle=bundleCheck(selectedFile,[sessions[0]]);const allFile=await download('batch-analysis-files','all');await idle();assert.deepEqual(await snapshot(),before);
    report.allBundle=bundleCheck(allFile,sessions);check('selected and six-record bundles retain edited baselines, quantal content and original filtered waveforms');
    check('truncated output is labelled _prefix in filenames, PREFIX ONLY in ABF header, and explicit in manifest/session/mapping/info');
    const expected=path.join(out,'independent-expected.json');fs.writeFileSync(expected,JSON.stringify(report.allBundle));
    const python=[
      'import sys,json,zipfile,hashlib,pathlib,numpy as np','sys.path.insert(0,sys.argv[1])','import pyabf',
      'expected=json.load(open(sys.argv[2],encoding="utf-8"))','root=pathlib.Path(sys.argv[3]);root.mkdir(exist_ok=True)','checks=[]',
      'with zipfile.ZipFile(expected["path"]) as z:',' assert z.testzip() is None',' assert len(z.infolist())==32',
      ' for rec in expected["outputs"]:','  for kind in ["raw","events"]:',
      '   spec=rec[kind];p=root/(str(len(checks))+".abf");p.write_bytes(z.read(spec["name"]))','   a=pyabf.ABF(str(p),cacheStimulusFiles=False)',
      '   assert a.dataRate==spec["sampleRate"] and a.sweepCount==spec["sweeps"]','   assert a.channelCount==1 and a.data.shape[1]==spec["points"]',
      '   h=hashlib.sha256(a.data[0].astype("<f8").tobytes()).hexdigest()','   assert h==spec["voltageSHA256"]',
      '   checks.append({"file":spec["name"],"sweeps":a.sweepCount,"points":int(a.data.shape[1]),"voltageSHA256":h})',
      'print(json.dumps({"status":"passed","reader":"pyABF "+pyabf.__version__,"zipCRC":"passed","ABFs":checks},ensure_ascii=False))'
    ].join('\n');
    report.independent=JSON.parse(execFileSync(path.join(runtime,'python/python.exe'),['-c',python,path.join(__dirname,'vendor'),expected,path.join(out,'independent-abf')],{encoding:'utf8',windowsHide:true}));
    fs.writeFileSync(path.join(out,'independent-validation.json'),JSON.stringify(report.independent,null,2)+'\n');check('independent Python ZIP and pyABF validate all twelve raw/event ABFs and every decoded sample');
    await page.locator('#recording-title').scrollIntoViewIfNeeded();await screenshot('EPANA-reviewed-baseline-and-outputs.png');
    assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.consoleErrors,[]);assert.deepEqual(report.network,[]);check('EPANA standalone HTML operates offline without runtime errors');report.status='passed';
  }catch(e){report.status='failed';report.failure={message:e.message,stack:e.stack};try{await screenshot('failure.png');report.visibleError=await page.locator('#error').textContent();}catch(_){}throw e;}
  finally{report.finishedAt=new Date().toISOString();const result=JSON.stringify(report,null,2)+'\n';fs.writeFileSync(path.join(__dirname,'epana-browser-report.json'),result);fs.writeFileSync(path.join(out,'epana-browser-report.json'),result);await context.close();await browser.close();}
}
main().then(()=>console.log(JSON.stringify({status:report.status,checks:report.checks.length,report:path.join(__dirname,'epana-browser-report.json')}))).catch(e=>{console.error(e);process.exitCode=1;});
