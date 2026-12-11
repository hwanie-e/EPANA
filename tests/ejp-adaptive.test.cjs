'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const A=require('../analysis.js');

const responseTimes=[1.3,4.7,9.1,14.5,19.25,25.75,28.2];
function fixture({fs=1000,offset=0,startTime=0,responses=responseTimes,miniTimes=[5.3,6.7,8.5]}={}) {
  const duration=30,voltage=Float64Array.from({length:duration*fs},(_,i)=>
    -70+offset+7*Math.sin(2*Math.PI*i/fs/duration)+.01*Math.sin(i*1.73));
  for(const [times,amplitude,width] of [[responses,8,.012],[miniTimes,1,.006]])for(const time of times){
    for(let i=Math.max(0,Math.floor((time-.1)*fs));i<Math.min(voltage.length,Math.ceil((time+.1)*fs));i++)
      voltage[i]+=amplitude*Math.exp(-.5*((i/fs-time)/width)**2);
  }
  return {voltage,sampleRate:fs,dt:1/fs,startTime,duration,isContinuous:true};
}
function matches(result,times,recording) {
  assert.equal(result.count,times.length);
  for(let i=0;i<times.length;i++)assert.ok(Math.abs(result.events[i].time-recording.startTime-times[i])<=2/recording.sampleRate,
    `Unexpected peak ${result.events[i].time}, expected ${recording.startTime+times[i]}`);
}

test('adaptive detection follows rising and falling baselines without a stimulus schedule',()=>{
  const rec=fixture(),copy=rec.voltage.slice();
  const fixed=A.analyzeEJP(rec,{baseline:-70,detectionMode:0});
  const adaptive=A.analyzeEJP(rec,{baseline:-70});
  assert.equal(adaptive.settings.detectionMode,1);
  matches(adaptive,responseTimes,rec);
  assert.ok(responseTimes.some(t=>!fixed.events.some(e=>Math.abs(e.time-t)<.01)),
    'The fixed line must miss a known response in this drift fixture');
  assert.ok(adaptive.events.every(e=>e.accepted));
  assert.equal(adaptive.threshold,null);
  assert.equal(adaptive.baselineTrace.length,rec.voltage.length);
  assert.deepEqual(rec.voltage,copy);
  assert.deepEqual(adaptive.filtered,fixed.filtered);
  for(const e of adaptive.events){
    assert.equal(e.detectionBaseline,adaptive.baselineTrace[e.peakIndex]);
    assert.ok(e.peak-e.detectionBaseline>5);
    const previous=fixed.events.find(p=>p.peakIndex===e.peakIndex);
    if(previous){assert.equal(e.amplitude,previous.amplitude);assert.equal(e.baseline,previous.baseline);assert.equal(e.onsetIndex,previous.onsetIndex);}
  }
  assert.ok(adaptive.intervalErrors.length,'Irregularly timed responses are retained, not gated by the default 2-second interval');
});

test('slow baseline drift and small spontaneous peaks alone do not become EJP candidates',()=>{
  const rec=fixture({responses:[],miniTimes:[4,6,7,8,11,17,23]});
  assert.equal(A.analyzeEJP(rec).count,0);
  assert.ok(A.analyzeEJP(rec,{baseline:-70,detectionMode:0}).count>0);
});

test('tracking is stable across sampling rates, voltage offsets and source time origins',()=>{
  for(const fs of [500,2000,4000]){
    const rec=fixture({fs}),shifted=fixture({fs,offset:123.4,startTime:17.25});
    const a=A.analyzeEJP(rec),b=A.analyzeEJP(shifted);
    matches(a,responseTimes,rec);matches(b,responseTimes,shifted);
    for(let i=0;i<a.events.length;i++){
      assert.equal(a.events[i].peakIndex,b.events[i].peakIndex);
      assert.ok(Math.abs(a.events[i].amplitude-b.events[i].amplitude)<1e-9);
      assert.ok(Math.abs(b.events[i].detectionBaseline-a.events[i].detectionBaseline-123.4)<1e-9);
    }
  }
});

test('adaptive range boundaries exclude partial crossings while using the same baseline context',()=>{
  const rec=fixture(),full=A.analyzeEJP(rec);
  const subset=A.analyzeEJP(rec,{rangeStart:1.3,rangeEnd:9.1});
  matches(subset,[4.7],rec);
  assert.deepEqual(subset.baselineTrace,full.baselineTrace);
  assert.ok(subset.warnings.some(w=>w.includes('시작점')));
  assert.ok(subset.warnings.some(w=>w.includes('미완료')));
});

test('adaptive detection uses local baseline plus the configured delta, independently of a fixed voltage',()=>{
  const rec=fixture(),a=A.analyzeEJP(rec,{baseline:-90}),b=A.analyzeEJP(rec,{baseline:-30});
  assert.deepEqual(a.events,b.events);
  assert.equal(A.analyzeEJP(rec,{trigger:10}).count,0);
  const fixed=A.analyzeEJP(rec,{baseline:-30,detectionMode:0});
  assert.equal(fixed.count,0);assert.equal(fixed.threshold,-25);assert.equal(fixed.baselineTrace,null);
  assert.throws(()=>A.analyzeEJP(rec,{detectionMode:2}),/detection mode/);
  assert.throws(()=>A.analyzeEJP(rec,{detectionMode:NaN}),/detection mode/);
});

test('manual event baseline edits preserve the tracked detection baseline and source peak',()=>{
  const rec=fixture(),result=A.analyzeEJP(rec),event=result.events[3];
  const edited=A.measureEJP(rec,event,result.settings,{filtered:result.filtered,baselineOverride:event.baseline-.2});
  assert.equal(edited.detectionBaseline,event.detectionBaseline);
  assert.equal(edited.peakIndex,event.peakIndex);
  assert.equal(edited.baseline,event.baseline-.2);
  assert.ok(Math.abs(edited.amplitude-event.amplitude-.2)<1e-9);
});

test('rapid sustained baseline changes are reported for review rather than silently treated as reliable tracking',()=>{
  const fs=1000,voltage=Float64Array.from({length:5000},(_,i)=>(i<2023?-70:-50)+.01*i/fs);
  const result=A.analyzeEJP({voltage,sampleRate:fs,startTime:0,isContinuous:true});
  assert.ok(result.baselineTracking.rapidChanges.length>0);
  assert.ok(result.warnings.some(w=>w.includes('급격히')));
  assert.ok(Math.abs(result.baselineTrace[1000]+69.99)<1e-8);
  assert.ok(Math.abs(result.baselineTrace[4000]+49.96)<1e-8);
  assert.ok(result.events.length,'The abrupt transition remains a candidate for review');
  for(const event of result.events){
    assert.ok(event.startIndex<=event.peakIndex&&event.peakIndex<event.endIndex,
      'The return sample below a rising threshold must not become the event peak');
    assert.ok(event.peak-result.baselineTrace[event.peakIndex]>result.settings.trigger);
  }
});
