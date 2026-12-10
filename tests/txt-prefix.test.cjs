'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const io=require('../io.js'),analysis=require('../analysis.js');
let passed=0;
function test(name,fn){fn();passed++;console.log('PASS '+name);}
const text=(times,scale=1)=>times.map((t,i)=>(t*scale)+'\t'+(-70+i/100)).join('\n');
test('Continuous TXT retains all exact time/voltage samples and original name',()=>{
  const t=[0,.0005,.001,.0015,.002],rec=io.parseText(text(t),{name:'original.txt'});
  assert.deepEqual(Array.from(rec.time),t);assert.deepEqual(Array.from(rec.voltage),[-70,-69.99,-69.98,-69.97,-69.96]);
  assert.equal(rec.name,'original.txt');assert.equal(rec.continuity.truncated,false);assert.equal(rec.continuity.originalSamples,5);
  assert.equal(rec.continuity.keptSamples,5);assert.equal(rec.continuity.droppedSamples,0);assert.equal(rec.continuity.firstDiscontinuity,null);assert.deepEqual(rec.warnings,[]);
});
test('First gap stops exactly before its sample; later valid segments never replace or reconnect the prefix',()=>{
  const t=[0,.0005,.001,.1,.1005,.101,.0015,.002],rec=io.parseText(text(t),{name:'original.txt'});
  assert.deepEqual(Array.from(rec.time),t.slice(0,3));assert.equal(rec.sampleRate,2000);assert.equal(rec.name,'original.txt');
  assert.equal(rec.continuity.originalSamples,8);assert.equal(rec.continuity.keptSamples,3);assert.equal(rec.continuity.droppedSamples,5);
  const d=rec.continuity.firstDiscontinuity;
  assert.equal(d.sampleIndex,3);assert.equal(d.sampleNumber,4);assert.equal(d.lineNumber,4);assert.equal(d.previousLineNumber,3);
  assert.equal(d.time_s,.1);assert.equal(d.previousTime_s,.001);assert.equal(d.interval_s,.099);assert.equal(d.expectedInterval_s,.0005);assert.equal(d.reason,'gap');
  assert.equal(d.sourceTime,.1);assert.equal(d.sourceTimeText,'0.1');assert.match(rec.warnings[0],/분석과 ABF 출력에서 제외/);
});
test('Backward, duplicate and shortened sampling intervals cut at their first occurrence',()=>{
  for(const [bad,reason] of [[.0005,'backward'],[.001,'duplicate'],[.00125,'interval-change']]){
    const rec=io.parseText(text([0,.0005,.001,bad,.4,.4005]));
    assert.equal(rec.voltage.length,3);assert.equal(rec.continuity.firstDiscontinuity.reason,reason);
  }
});
test('Seconds and milliseconds produce identical prefixes while retaining original source gap units',()=>{
  const t=[0,.0005,.001,.1,.1005],a=io.parseText(text(t)),b=io.parseText(text(t,1000),{name:'input_ms.txt',timeUnit:'auto'});
  assert.deepEqual(a.time,b.time);assert.deepEqual(a.voltage,b.voltage);assert.equal(b.sampleRate,2000);
  assert.equal(b.continuity.sourceTimeUnit,'ms');assert.equal(b.continuity.firstDiscontinuity.sourceTime,100);
  assert.equal(b.continuity.firstDiscontinuity.sourcePreviousTime,1);assert.equal(b.continuity.firstDiscontinuity.sourceInterval,99);
  assert.equal(b.continuity.firstDiscontinuity.time_s,.1);
});
test('Small floating point text rounding is accepted without interpolating retained timestamps',()=>{
  const t=[0,.0005,.001000000001,.001499999999,.002],rec=io.parseText(text(t));
  assert.equal(rec.continuity.truncated,false);assert.deepEqual(Array.from(rec.time),t);
});
test('Valid two-sample prefix is retained; duplicate/backward/ambiguous initial gap is explicitly rejected',()=>{
  const rec=io.parseText(text([0,.0005,.01]));assert.equal(rec.voltage.length,2);
  for(const t of [[0,0,.0005],[1,0,.0005],[0,1,1.0005,1.001,1.0015]]) assert.throws(()=>io.parseText(text(t)),/두 개|두 개 이상/);
  assert.throws(()=>io.parseText('0 -70'),/최소 두 개/);
});
test('All rows are validated even after the first gap; malformed/nonfinite data is never silently discarded',()=>{
  for(const last of ['not-a-time -70','.101 NaN','.101 Infinity','.101 -70 extra','.101'])
    assert.throws(()=>io.parseText('0 -70\n.0005 -69\n.001 -68\n.1 -67\n'+last),/행/);
});
test('Gap metadata identifies physical file lines including comments and blanks',()=>{
  const rec=io.parseText('# header\n0 -70\n\n.0005 -69\n# comment\n.001 -68\n.1 -67');
  assert.equal(rec.continuity.firstDiscontinuity.lineNumber,7);assert.equal(rec.continuity.firstDiscontinuity.previousLineNumber,6);
  assert.equal(rec.continuity.originalSamples,4);assert.equal(rec.continuity.keptSamples,3);
});
test('Short prefix is not expanded to fit the mEJP window and remains available for raw ABF export',()=>{
  const rec=io.parseText(text([0,.0005,.001,.1,.1005]));
  assert.throws(()=>analysis.analyzeMini(rec,{start:3,end:63}));
  const raw=io.writeABF(rec),read=io.parseABF(raw),v=new DataView(raw);
  assert.equal(read.voltage.length,3);assert.equal(v.getInt32(10,true),3);
  const header=Buffer.from(raw).subarray(310,366).toString();assert.match(header,/PREFIX ONLY: 3\/5/);
  assert.match(Buffer.from(raw).subarray(294,310).toString(),/EPANA/);
});
test('Event ABF mapping retains prefix provenance without aliasing source metadata',()=>{
  const t=Array.from({length:50},(_,i)=>i*.001).concat([1,1.001]),rec=io.parseText(text(t),{name:'original.txt'});
  const filtered=rec.voltage.slice(),event={id:'e1',traceStartIndex:10,traceEndIndex:40,startIndex:20,peakIndex:25,endIndex:30,accepted:true,baseline:-70,amplitude:filtered[25]+70,amplitudeSource:'filtered',
    baselineMethod:'local-pre-onset',detectionBaseline:-69,onsetIndex:18,baselineStartIndex:10,baselineEndIndex:16,baselineNoise:.01,baselineSlope:.002,flags:['review-test']};
  const out=io.writeEventABF(rec,filtered,[event]);
  assert.equal(out.metadata.sourceName,'original.txt');assert.deepEqual(out.metadata.sourceContinuity,rec.continuity);
  assert.notEqual(out.metadata.sourceContinuity,rec.continuity);
  const mapping=out.sweeps[0];assert.equal(mapping.baselineMethod,event.baselineMethod);
  assert.equal(mapping.detectionBaseline_mV,-69);assert.equal(mapping.onsetIndex,18);assert.ok(Math.abs(mapping.onsetTime_s-.018)<1e-12);
  assert.equal(mapping.baselineStartTime_s,.01);assert.equal(mapping.baselineEndTimeExclusive_s,.016);
  assert.equal(mapping.baselineNoise_mV,.01);assert.equal(mapping.baselineSlope_mV_per_ms,.002);
  assert.deepEqual(mapping.flags,['review-test']);assert.notEqual(mapping.flags,event.flags);
  assert.match(Buffer.from(out.buffer).subarray(310,366).toString(),/PREFIX ONLY/);
});
const folder='G:/@PHPind/@EP, Live imaging Raw data/Fig 0. PlexB mutant/261121 PlexBKG_KG, KG_B, B_B';
const name='261121 PlexBKG_KG 0.4mMCa PhTx_0min_1.txt';
const originalPath=path.join(folder,name);
const previousPath=path.join(__dirname,'../../comparison-2026-12-07-0min/inputs/261121 PlexBKG_KG 0.4mMCa PhTx_0min_1__continuous_prefix.txt');
if(fs.existsSync(originalPath)) test('Original 0 min 1 retains exactly 276350 samples and matches the previously extracted prefix',()=>{
  const rec=io.parseText(fs.readFileSync(originalPath,'utf8'),{name,timeUnit:'s'});
  assert.equal(rec.voltage.length,276350);assert.equal(rec.duration,138.175);assert.equal(rec.name,name);
  assert.equal(rec.continuity.truncated,true);assert.equal(rec.continuity.keptSamples,276350);
  assert.equal(rec.continuity.firstDiscontinuity.sampleIndex,276350);assert.equal(rec.continuity.firstDiscontinuity.previousTime_s,138.1745);
  assert.equal(rec.continuity.originalSamples,rec.continuity.keptSamples+rec.continuity.droppedSamples);
  assert.ok(rec.continuity.droppedSamples>0);
  if(fs.existsSync(previousPath)){
    const previous=io.parseText(fs.readFileSync(previousPath,'utf8'));
    assert.deepEqual(rec.voltage,previous.voltage);assert.deepEqual(rec.time,previous.time);
  }
  const raw=io.parseABF(io.writeABF(rec));assert.equal(raw.voltage.length,276350);
  console.log('Original prefix metadata: '+JSON.stringify(rec.continuity));
});
console.log(passed+' TXT prefix tests passed.');
