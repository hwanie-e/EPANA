'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const io=require('../io.js');
const analysis=require('../analysis.js');
let passed=0;
function test(name,fn){fn();passed++;console.log('PASS '+name);}
function fixture(){
  const n=200,dt=.001,startTime=7;
  const voltage=Float64Array.from({length:n},(_,i)=>-70+Math.sin(i));
  const filtered=Float64Array.from({length:n},(_,i)=>-67+Math.sin(i/8)*2+i/100);
  const recording={name:'test.txt',voltage,dt,sampleRate:1000,startTime,time:Float64Array.from({length:n},(_,i)=>startTime+i*dt),units:'mV',isContinuous:true};
  const event=(id,lo,hi,trigger,peak,stop,accepted=true)=>({id,traceStartIndex:lo,traceEndIndex:hi,startIndex:trigger,peakIndex:peak,endIndex:stop,accepted,baseline:-67,amplitude:filtered[peak]+67,amplitudeSource:'filtered'});
  return {recording,filtered,events:[event('late',180,200,185,190,195),event('excluded',70,95,75,80,85,false),event('first',10,50,20,25,30),event('middle',80,110,85,90,95)]};
}
function validateSweepData(result,filtered){
  const read=io.parseABF(result.buffer);
  assert.equal(read.isContinuous,false);assert.equal(read.sweeps.length,result.sweeps.length);
  const bound=result.metadata.maximumQuantizationError_mV+1e-12;
  result.sweeps.forEach((s,k)=>{
    assert.equal(read.sweeps[k][0],0);
    assert.equal(read.sweeps[k].length,s.validSamples);
    assert.equal(s.paddingSamples,0);
    for(let j=0;j<s.validSamples;j++) assert.ok(Math.abs(read.sweeps[k][j]-(filtered[s.sourceStartIndex+j]-s.zeroOffset_mV))<=bound);
    assert.ok(Math.abs(s.peakInSweep_mV-s.baselineInSweep_mV-s.amplitude_mV)<1e-12);
    assert.ok(Math.abs(read.sweeps[k][s.peakIndex-s.sourceStartIndex]-s.baselineInSweep_mV-s.amplitude_mV)<=bound);
  });
  return read;
}
function withoutCreationTime(buffer){
  const bytes=Buffer.from(new Uint8Array(buffer));
  // ABF creation date, second and millisecond fields vary between exports.
  bytes.fill(0,20,28);bytes.fill(0,366,368);
  return bytes;
}
test('Accepted EJP sweeps sort chronologically and preserve filtered samples plus baseline mapping',()=>{
  const {recording,filtered,events}=fixture();
  const rawBefore=recording.voltage.slice(),filteredBefore=filtered.slice(),eventsBefore=JSON.stringify(events);
  const result=io.writeEventABF(recording,filtered,events);
  const read=validateSweepData(result,filtered);
  assert.equal(read.sampleRate,1000);assert.equal(read.units,'mV');
  assert.deepEqual(result.sweeps.map(s=>s.id),['first','middle','late']);
  assert.equal(result.metadata.excludedCount,1);assert.equal(result.metadata.samplesPerSweep,40);
  assert.deepEqual(recording.voltage,rawBefore);assert.deepEqual(filtered,filteredBefore);assert.equal(JSON.stringify(events),eventsBefore);
});
test('Fixed sweeps extend with actual data and shift left at end without cropping required windows',()=>{
  const {recording,filtered,events}=fixture();
  const result=io.writeEventABF(recording,filtered,events);
  assert.deepEqual(result.sweeps.map(s=>[s.sourceStartIndex,s.sourceEndIndex,s.extensionBeforeSamples,s.extensionAfterSamples]),[[10,50,0,0],[80,120,0,10],[160,200,20,0]]);
  for(const s of result.sweeps){assert.ok(s.sourceStartIndex<=s.requiredStartIndex);assert.ok(s.sourceEndIndex>=s.requiredEndIndex);}
  const v=new DataView(result.buffer),sync=v.getInt32(92,true)*512;
  assert.equal(v.getInt16(8,true),2);assert.equal(v.getInt32(16,true),3);assert.equal(v.getInt32(138,true),40);
  assert.equal(v.getInt32(96,true),3);assert.equal(v.getFloat32(130,true),0);
  result.sweeps.forEach((s,i)=>{assert.equal(v.getInt32(sync+8*i,true),s.sourceStartIndex);assert.equal(v.getInt32(sync+8*i+4,true),40);assert.equal(s.sourceStartTime_s,7+s.sourceStartIndex*.001);});
});
test('An exclusive source boundary keeps equal-length extensions before electrode removal',()=>{
  const {recording,filtered,events}=fixture(),limit=110;
  const selected=[events[2],events[3]],before=filtered.slice(),eventSnapshot=JSON.stringify(selected);
  const unrestricted=io.writeEventABF(recording,filtered,selected);
  assert.equal(unrestricted.sweeps[1].sourceEndIndex,120,'The original extension would reach beyond removal.');
  const result=io.writeEventABF(recording,filtered,selected,{endExclusiveIndex:limit});
  validateSweepData(result,filtered);
  assert.deepEqual(result.sweeps.map(s=>[s.sourceStartIndex,s.sourceEndIndex,s.extensionBeforeSamples,s.extensionAfterSamples]),[[10,50,0,0],[70,110,10,0]]);
  for(const sweep of result.sweeps){
    assert.ok(sweep.sourceStartIndex>=0&&sweep.sourceEndIndex<=limit);
    assert.ok(sweep.sourceStartIndex<=sweep.requiredStartIndex&&sweep.sourceEndIndex>=sweep.requiredEndIndex);
  }
  const header=new DataView(result.buffer),sync=header.getInt32(92,true)*512;
  result.sweeps.forEach((s,i)=>{
    assert.equal(header.getInt32(sync+8*i,true),s.sourceStartIndex);
    assert.equal(header.getInt32(sync+8*i+4,true),s.validSamples);
    assert.ok(s.sourceStartIndex+s.validSamples<=limit);
  });
  assert.equal(result.metadata.sourceSamples,recording.voltage.length);
  assert.equal(result.metadata.endExclusiveIndex,limit);
  assert.equal(result.metadata.endTimeExclusive_s,recording.startTime+limit*recording.dt);
  const changedTail=filtered.slice();changedTail.fill(900,limit);
  const unaffected=io.writeEventABF(recording,changedTail,selected,{endExclusiveIndex:limit});
  assert.deepEqual(withoutCreationTime(unaffected.buffer),withoutCreationTime(result.buffer),'Excluded tail cannot affect exported samples or quantization.');
  assert.deepEqual(filtered,before);assert.equal(JSON.stringify(selected),eventSnapshot);
});
test('Source boundary validation rejects invalid limits or requested windows crossing it',()=>{
  const {recording,filtered,events}=fixture(),event=events[2];
  for(const limit of [null,0,-1,1.5,201,NaN,Infinity,'110',true]) {
    assert.throws(()=>io.writeEventABF(recording,filtered,[event],{endExclusiveIndex:limit}),/출력 끝 경계/);
  }
  assert.throws(()=>io.writeEventABF(recording,filtered,[event],{endExclusiveIndex:49}),/출력 끝 경계/);
  const exact=io.writeEventABF(recording,filtered,[{...event,traceStartIndex:0}],{endExclusiveIndex:50});
  validateSweepData(exact,filtered);
  assert.equal(exact.sweeps[0].sourceStartIndex,0);assert.equal(exact.sweeps[0].sourceEndIndex,50);
  const onlyAccepted=io.writeEventABF(recording,filtered,[event,{...events[0],accepted:false}],{endExclusiveIndex:50});
  assert.equal(onlyAccepted.metadata.excludedCount,1,'Excluded events after the boundary do not block export.');
});
test('Omitting the optional source boundary preserves original output and a full-length limit preserves samples',()=>{
  const {recording,filtered,events}=fixture();
  const original=io.writeEventABF(recording,filtered,events);
  const omitted=io.writeEventABF(recording,filtered,events,{endExclusiveIndex:undefined});
  const full=io.writeEventABF(recording,filtered,events,{endExclusiveIndex:recording.voltage.length});
  assert.deepEqual(omitted.metadata,original.metadata);assert.deepEqual(omitted.sweeps,original.sweeps);
  assert.deepEqual(withoutCreationTime(omitted.buffer),withoutCreationTime(original.buffer));
  assert.deepEqual(withoutCreationTime(full.buffer),withoutCreationTime(original.buffer));
  assert.deepEqual(full.sweeps,original.sweeps);
  assert.equal(Object.hasOwn(original.metadata,'endExclusiveIndex'),false);
});
test('Single sweep and start-boundary windows remain episodic real data',()=>{
  const {recording,filtered,events}=fixture();
  const e={...events[2],traceStartIndex:0};
  const result=io.writeEventABF(recording,filtered,[e]);
  const read=validateSweepData(result,filtered);
  assert.equal(read.sweeps.length,1);assert.equal(result.sweeps[0].sourceStartIndex,0);
  assert.equal(new DataView(result.buffer).getInt32(142,true),20);
});
test('Empty or excluded-only results explicitly reject event ABF output',()=>{
  const {recording,filtered,events}=fixture();
  assert.throws(()=>io.writeEventABF(recording,filtered,[]),/포함된 EJP/);
  assert.throws(()=>io.writeEventABF(recording,filtered,events.map(e=>({...e,accepted:false}))),/포함된 EJP/);
});
test('Invalid windows, stale/raw measurements, nonfinite samples and malformed provenance reject',()=>{
  const {recording,filtered,events}=fixture(),e=events[2];
  for(const patch of [{traceStartIndex:-1},{traceEndIndex:201},{peakIndex:50},{endIndex:25},{startIndex:51},{amplitude:e.amplitude+1},{amplitudeSource:'raw'},{accepted:undefined},{id:null}]) assert.throws(()=>io.writeEventABF(recording,filtered,[{...e,...patch}]));
  assert.throws(()=>io.writeEventABF(recording,filtered,[e,{...e}]));
  assert.throws(()=>io.writeEventABF(recording,filtered.slice(1),[e]));
  const invalid=filtered.slice();invalid[199]=NaN;assert.throws(()=>io.writeEventABF(recording,invalid,[e]));
  assert.throws(()=>io.writeEventABF({...recording,sampleRate:2000},filtered,[e]));
  assert.throws(()=>io.writeEventABF({...recording,units:'pA'},filtered,[e]));
  assert.throws(()=>io.writeEventABF({...recording,isContinuous:false},filtered,[e]));
  const time=recording.time.slice();time[150]=Infinity;assert.throws(()=>io.writeEventABF({...recording,time},filtered,[e]));
});
test('Raw continuous ABF export remains unfiltered and unchanged after event export',()=>{
  const {recording,filtered,events}=fixture();
  const raw={...recording,startTime:0,time:Float64Array.from({length:200},(_,i)=>i*.001)};
  const before=io.parseABF(io.writeABF(raw));
  io.writeEventABF(recording,filtered,events);
  io.writeEventABF(recording,filtered,events.filter(e=>e.traceEndIndex<=110),{endExclusiveIndex:110});
  const after=io.parseABF(io.writeABF(raw));
  assert.equal(after.isContinuous,true);assert.deepEqual(after.voltage,before.voltage);
  for(let i=0;i<200;i++) assert.ok(Math.abs(after.voltage[i]-raw.voltage[i])<=after.quantizationStep/2+1e-12);
});
const sourceFolder='G:/@PHPind/@EP, Live imaging Raw data/Fig 0. PlexB mutant/261121 PlexBKG_KG, KG_B, B_B';
if(fs.existsSync(sourceFolder)) test('Provided recording exports 30 Gaussian-filtered real-data event sweeps with recoverable Peak Amp',()=>{
  const recording=io.parseText(fs.readFileSync(path.join(sourceFolder,'261121 PlexBKG_KG 0.4mMCa PhTx_10min_4.txt'),'utf8'),{name:'PlexB_KGKG_10_4.txt',timeUnit:'s'});
  const ejp=analysis.analyzeEJP(recording,{trigger:5});
  assert.equal(ejp.events.length,30);
  const result=io.writeEventABF(recording,ejp.filtered,ejp.events,{cutoffHz:ejp.settings.cutoffHz});
  validateSweepData(result,ejp.filtered);
  assert.equal(result.metadata.filter.cutoffHz,120);assert.equal(result.metadata.sampleRate_Hz,2000);
  assert.equal(result.sweeps[0].amplitude_mV,ejp.events[0].amplitude);
  const reference=io.parseABF(fs.readFileSync(path.join(sourceFolder,'PlexB_KGKG 10 4Events.abf')));
  assert.equal(reference.sweeps.length,30);assert.equal(reference.sweeps[0].length,1474);
  for(const sweep of reference.sweeps) assert.equal(sweep[0],0);
});
console.log(passed+' event ABF tests passed.');
