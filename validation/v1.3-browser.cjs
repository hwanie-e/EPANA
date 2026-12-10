'use strict';
// Isolated headless Edge validation of the distributable HTML and its real downloads.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{execFileSync}=require('node:child_process');
const runtime=process.env.EPHYS_RUNTIME||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1205-1369-0_26.1205.1369.0_x64__3k8sg7r9htsxt/dependencies';
const {chromium}=require(path.join(runtime,'node/node_modules/playwright'));
const IO=require('../io.js'),A=require('../analysis.js');
const root=path.resolve(__dirname,'../..'),html=path.resolve(__dirname,'../Ephys-Review.html'),out=path.join(root,'tmp/v13-browser');
fs.mkdirSync(out,{recursive:true});
const readJSON=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const valueDigest=a=>digest(Buffer.from(a.buffer,a.byteOffset,a.byteLength));
const config=readJSON(path.join(root,'analysis-2026-12-07-0min/analysis-config.json'));
const inputs=config.records.map(r=>({...r,file:path.join(root,'comparison-2026-12-07-0min/inputs',path.basename(r.sourcePath))}));
const report={status:'running',startedAt:new Date().toISOString(),html:{path:html,sha256:digest(fs.readFileSync(html))},
  checks:[],records:[],downloads:[],screenshots:[],pageErrors:[],consoleErrors:[],unexpectedNetwork:[],dialogs:[]};
const check=(name,details={})=>{report.checks.push({name,passed:true,...details});console.log('PASS '+name);};
function csv(text){
  text=text.replace(/^\uFEFF/,'');const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
    else if(c===','&&!quoted){row.push(cell);cell='';}else if(c==='\n'&&!quoted){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';}else cell+=c;}
  if(cell||row.length){row.push(cell.replace(/\r$/,''));rows.push(row);}return rows;
}
function unzip(file){
  const b=fs.readFileSync(file),end=b.length-22;assert.equal(b.readUInt32LE(end),0x06054b50);
  const entries=new Map();let p=b.readUInt32LE(end+16);
  for(let i=0;i<b.readUInt16LE(end+10);i++){
    assert.equal(b.readUInt32LE(p),0x02014b50);assert.equal(b.readUInt16LE(p+10),0);assert.ok(b.readUInt16LE(p+8)&0x800);
    const n=b.readUInt16LE(p+28),name=b.toString('utf8',p+46,p+46+n),local=b.readUInt32LE(p+42),size=b.readUInt32LE(p+24);
    assert.equal(b.readUInt32LE(local),0x04034b50);const start=local+30+b.readUInt16LE(local+26)+b.readUInt16LE(local+28);
    assert.equal(entries.has(name),false);entries.set(name,b.subarray(start,start+size));
    p+=46+n+b.readUInt16LE(p+30)+b.readUInt16LE(p+32);
  }assert.equal(p,end);return entries;
}
function readABF(b){return IO.parseABF(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength));}
function validateMini(b,events){
  const rows=csv(b.toString('utf8'));assert.deepEqual(rows.shift(),['Time (ms)','Amplitude (mV)']);
  const wanted=events.filter(e=>e.accepted!==false).sort((a,b)=>a.time-b.time);assert.equal(rows.length,wanted.length);
  for(let i=0;i<rows.length;i++){assert.equal(rows[i].length,2);assert.ok(Math.abs(Number(rows[i][0])-wanted[i].time*1000)<1e-8);assert.ok(Math.abs(Number(rows[i][1])-wanted[i].amplitude)<1e-10);}
  return rows.length;
}
function validateBundle(file,sessions){
  const entries=unzip(file);assert.ok(entries.has('README.txt'));const manifest=csv(entries.get('manifest.csv').toString('utf8'));
  const header=manifest.shift(),status=header.indexOf('Status');assert.equal(manifest.length,sessions.length*3);assert.ok(manifest.every(r=>r[status]==='saved'));
  const outputs=[];
  for(const session of sessions){
    const stem=session.recording.name.replace(/\.[^.]+$/,''),prefix=stem+'/'+stem;
    const input=inputs.find(r=>path.basename(r.file)===session.recording.name);assert.ok(input);
    const source=IO.parseText(fs.readFileSync(input.file,'utf8'),{name:session.recording.name,timeUnit:'s'});
    const rawName=prefix+'.abf',raw=readABF(entries.get(rawName));assert.equal(raw.isContinuous,true);assert.equal(raw.voltage.length,source.voltage.length);
    let rawError=0;for(let j=0;j<raw.voltage.length;j++)rawError=Math.max(rawError,Math.abs(raw.voltage[j]-source.voltage[j]));
    assert.ok(rawError<=raw.quantizationStep/2+1e-9);
    const eventName=prefix+'_EJP_Events.abf',event=readABF(entries.get(eventName)),mapping=JSON.parse(entries.get(prefix+'_EJP_mapping.json').toString('utf8'));
    const accepted=session.events.ejp.filter(e=>e.accepted!==false).sort((a,b)=>a.time-b.time);
    assert.equal(event.isContinuous,false);assert.equal(event.sweeps.length,accepted.length);assert.equal(mapping.sweeps.length,accepted.length);
    const filtered=A.gaussianFilter(source.voltage,source.sampleRate,session.settings.ejp.cutoffHz);let eventError=0;
    for(let k=0;k<accepted.length;k++){
      const map=mapping.sweeps[k],wanted=accepted[k],sweep=event.sweeps[k];
      assert.equal(String(map.id),String(wanted.id));assert.equal(map.peakIndex,wanted.peakIndex);assert.equal(map.amplitude_mV,wanted.amplitude);
      assert.equal(map.baseline_mV,wanted.baseline);assert.equal(map.paddingSamples,0);assert.ok(map.sourceStartIndex<=wanted.traceStartIndex);
      assert.ok(map.sourceEndIndex>=wanted.traceEndIndex);assert.equal(sweep.length,map.sourceEndIndex-map.sourceStartIndex);assert.equal(sweep[0],0);
      assert.equal(map.zeroOffset_mV,filtered[map.sourceStartIndex]);
      for(let j=0;j<sweep.length;j++)eventError=Math.max(eventError,Math.abs(sweep[j]-(filtered[map.sourceStartIndex+j]-map.zeroOffset_mV)));
    }
    assert.ok(eventError<=event.quantizationStep/2+1e-9);
    const miniCount=validateMini(entries.get(prefix+'_mEJP.csv'),session.events.mini);
    const info=JSON.parse(entries.get(prefix+'_analysis_info.json').toString('utf8'));assert.equal(info.settings.ejp.trigger,session.settings.ejp.trigger);assert.equal(info.summary.miniCount,miniCount);
    outputs.push({recording:session.recording.name,miniCount,ejpCount:accepted.length,rawMaximumError_mV:rawError,eventMaximumError_mV:eventError,
      raw:{name:rawName,sampleRate:raw.sampleRate,sweeps:1,points:raw.voltage.length,voltageSHA256:valueDigest(raw.voltage)},
      events:{name:eventName,sampleRate:event.sampleRate,sweeps:event.sweeps.length,points:event.voltage.length,voltageSHA256:valueDigest(event.voltage)}});
  }
  assert.equal(entries.size,sessions.length*5+2);return {path:file,sha256:digest(fs.readFileSync(file)),entries:entries.size,outputs};
}
async function main(){
  const browser=await chromium.launch({channel:'msedge',headless:true});report.browserVersion=browser.version();
  const context=await browser.newContext({acceptDownloads:true,viewport:{width:1560,height:1080},deviceScaleFactor:1,serviceWorkers:'block'}),page=await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('console',m=>{if(m.type()==='error')report.consoleErrors.push(m.text());});
  page.on('dialog',async d=>{report.dialogs.push({type:d.type(),message:d.message()});await d.accept();});
  await page.route(/^https?:/,r=>{report.unexpectedNetwork.push(r.request().url());return r.abort();});
  const idle=async()=>{await page.waitForFunction(()=>!document.querySelector('#status').classList.contains('busy')&&!document.querySelector('#recording-select').disabled);assert.equal(await page.locator('#error').isVisible(),false,await page.locator('#error').textContent());};
  async function download(id,label){const pending=page.waitForEvent('download');await page.locator('#'+id).click();const d=await pending,file=path.join(out,label+'__'+d.suggestedFilename());await d.saveAs(file);report.downloads.push({button:id,path:file,bytes:fs.statSync(file).size});return file;}
  async function session(label){return readJSON(await download('save-session',label));}
  async function snapshot(){return page.evaluate(()=>({inputs:Object.fromEntries(['recording-select','ejp-baseline','ejp-trigger','mini-detector','ejp-start','ejp-end'].map(id=>[id,document.getElementById(id).value])),
    text:Object.fromEntries(['metric-ejp','metric-mini','metric-frequency','metric-quantal','metric-ejp-count','metric-mini-count','review-badge','selected-time'].map(id=>[id,document.getElementById(id).textContent])),accepted:[...document.querySelectorAll('#event-rows input')].map(n=>n.checked)}));}
  async function screenshot(name){const file=path.join(out,name);await page.screenshot({path:file,fullPage:true});report.screenshots.push(file);}
  try{
    await page.goto(pathToFileURL(html).href);assert.match(await page.locator('.brand').innerText(),/v1\.3/);assert.equal(await page.locator('#ejp-trigger').inputValue(),'5');
    await page.locator('#load-example').click();await idle();assert.equal(await page.locator('#ejp-trigger').inputValue(),'5');
    const example=await session('example');assert.equal(example.settings.ejp.trigger,5);assert.equal(example.engineVersion,'1.3.0');check('new page and bundled example both apply trigger 5 mV');
    await page.reload();await page.locator('#recording-file').setInputFiles(inputs.map(r=>r.file));
    await page.waitForFunction(()=>document.querySelector('#recording-select').options.length===6);await idle();
    assert.match(await page.locator('#batch-progress').innerText(),/분석 완료 6개/);
    const options=await page.locator('#recording-select option').evaluateAll(nodes=>nodes.map(n=>({value:n.value,label:n.textContent})));
    const sessions=[];
    for(let i=0;i<inputs.length;i++){
      await page.locator('#recording-select').selectOption(options[i].value);assert.equal(await page.locator('#ejp-trigger').inputValue(),'5');
      assert.equal(Number(await page.locator('#ejp-baseline').inputValue()),inputs[i].baseline);
      const s=await session(inputs[i].id);sessions.push(s);report.records.push({id:inputs[i].id,trigger:s.settings.ejp.trigger,baseline:s.settings.ejp.baseline,ejpCount:s.events.ejp.length,miniCount:s.events.mini.length});
    }
    assert.deepEqual(report.records.map(r=>r.ejpCount),[30,37,37,33,31,30]);check('six actual files use trigger 5 with per-file baselines and retain genuine candidate counts',{records:report.records});
    await page.locator('#recording-select').selectOption(options[0].value);
    await page.locator('#tab-ejp').click();await page.locator('#event-rows tr[data-event-id]').first().click();await page.locator('#toggle-selected').click();
    assert.equal(await page.locator('#event-rows input').first().isChecked(),false);
    await page.locator('#tab-mini').click();await page.locator('#event-rows tr[data-event-id]').first().click();await page.locator('#toggle-selected').click();
    await page.locator('#event-rows tr[data-event-id]').nth(1).click();const baseline=Number(await page.locator('#baseline-value').inputValue());
    await page.locator('#baseline-value').fill(String(baseline+.02));await page.locator('#apply-baseline').click();
    sessions[0]=await session('reviewed-0min-1');
    assert.equal(sessions[0].events.ejp.filter(e=>e.accepted===false).length,1);assert.equal(sessions[0].events.mini.filter(e=>e.accepted===false).length,1);
    check('rendered UI excludes one EJP and one mEJP and retains a manually corrected mEJP baseline');
    const miniFile=await download('export-mini-csv','direct');assert.equal(validateMini(fs.readFileSync(miniFile),sessions[0].events.mini),170);
    const eventFile=await download('export-ejp-abf','direct'),directEvents=readABF(fs.readFileSync(eventFile));assert.equal(directEvents.sweeps.length,29);assert.equal(directEvents.isContinuous,false);
    check('direct mEJP CSV and EJP event ABF buttons download only accepted events',{mEJP:170,EJP:29});
    await page.locator('#event-rows tr[data-event-id]').nth(2).click();await page.locator('#toggle-selected').click();
    const before=await snapshot();
    // Undo restores the exact session reference and leaves an unsaved manual-review state to protect during export.
    await page.locator('#undo').click();const reviewedBefore=await snapshot();assert.notDeepEqual(before.accepted,reviewedBefore.accepted);
    const selectedFile=await download('export-analysis-files','selected');await idle();assert.deepEqual(await snapshot(),reviewedBefore);
    report.selectedBundle=validateBundle(selectedFile,[sessions[0]]);check('selected bundle contains one reviewed recording with all three outputs and supporting mappings');
    const allFile=await download('batch-analysis-files','all');await idle();assert.deepEqual(await snapshot(),reviewedBefore);
    report.allBundle=validateBundle(allFile,sessions);check('all-record bundle contains six folders, 18 primary outputs, exact reviewed data and real source waveform samples');
    const expectedFile=path.join(out,'independent-expected.json');fs.writeFileSync(expectedFile,JSON.stringify(report.allBundle));
    const pyCode=[
      'import sys,json,zipfile,hashlib,pathlib,numpy as np',
      'sys.path.insert(0,sys.argv[1])',
      'import pyabf',
      'expected=json.load(open(sys.argv[2],encoding="utf-8"))',
      'root=pathlib.Path(sys.argv[3]); root.mkdir(exist_ok=True)',
      'checks=[]',
      'with zipfile.ZipFile(expected["path"]) as z:',
      ' assert z.testzip() is None',
      ' assert len(z.infolist())==32',
      ' for rec in expected["outputs"]:',
      '  for kind in ["raw","events"]:',
      '   spec=rec[kind]; file=root/(str(len(checks))+".abf"); file.write_bytes(z.read(spec["name"]))',
      '   a=pyabf.ABF(str(file),cacheStimulusFiles=False)',
      '   assert a.dataRate==spec["sampleRate"] and a.sweepCount==spec["sweeps"]',
      '   assert a.channelCount==1 and a.data.shape[1]==spec["points"]',
      '   actual=hashlib.sha256(a.data[0].astype("<f8").tobytes()).hexdigest()',
      '   assert actual==spec["voltageSHA256"]',
      '   checks.append({"file":spec["name"],"sweeps":a.sweepCount,"points":int(a.data.shape[1]),"voltageSHA256":actual})',
      'print(json.dumps({"status":"passed","reader":"pyABF "+pyabf.__version__,"zipCRC":"passed","ABFs":checks},ensure_ascii=False))'
    ].join('\n');
    report.independent=JSON.parse(execFileSync(path.join(runtime,'python/python.exe'),['-c',pyCode,path.join(__dirname,'vendor'),expectedFile,path.join(out,'independent-abf')],{encoding:'utf8',windowsHide:true}));
    fs.writeFileSync(path.join(out,'independent-validation.json'),JSON.stringify(report.independent,null,2)+'\n');
    check('independent Python ZIP CRC and pyABF validate all 12 raw/event ABFs and every decoded sample');
    await page.locator('.other-exports > summary').click();const rawOnly=await download('batch-abf','legacy-raw-only');await idle();
    const rawEntries=unzip(rawOnly);assert.equal([...rawEntries.keys()].filter(n=>n.endsWith('.abf')).length,6);assert.equal(rawEntries.size,8);
    check('original all-raw-ABF ZIP button remains usable inside the additional outputs section');
    await page.locator('#recording-title').scrollIntoViewIfNeeded();await screenshot('reviewed-outputs-and-trigger.png');
    assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.consoleErrors,[]);assert.deepEqual(report.unexpectedNetwork,[]);
    check('standalone HTML runs offline with no page errors, console errors or remote requests');report.status='passed';
  }catch(e){report.status='failed';report.failure={message:e.message,stack:e.stack};try{await screenshot('failure.png');report.visibleError=await page.locator('#error').textContent();}catch(_){}throw e;}
  finally{report.finishedAt=new Date().toISOString();const result=JSON.stringify(report,null,2)+'\n';fs.writeFileSync(path.join(__dirname,'v1.3-browser-report.json'),result);fs.writeFileSync(path.join(out,'v1.3-browser-report.json'),result);await context.close();await browser.close();}
}
main().then(()=>console.log(JSON.stringify({status:report.status,checks:report.checks.length,report:path.join(__dirname,'v1.3-browser-report.json')}))).catch(e=>{console.error(e);process.exitCode=1;});
