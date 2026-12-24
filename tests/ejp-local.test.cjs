'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const A=require('../analysis.js');
function fixture({fs=2000,baseline=-72,drift=0,riseMs=12,artifact=false,offset=0,startTime=0,onset=.4,noise=.006}={}){
 const n=Math.round(1.5*fs), voltage=new Float64Array(n), rise=riseMs/1000;
 for(let i=0;i<n;i++){
   const t=i/fs,u=t-onset;
   let response=u<0?0:u<rise?24*Math.sin(Math.PI*u/(2*rise))**2:24*Math.exp(-(u-rise)/.04);
   voltage[i]=baseline+offset+drift*t+response+noise*(Math.sin(i*1.73)+.5*Math.cos(i*.49));
 }
 if(artifact){const i=Math.round((onset-.001)*fs);voltage[i]+=18;voltage[i+1]-=15;}
 return {name:'synthetic',voltage,sampleRate:fs,dt:1/fs,startTime,isContinuous:true,units:'mV',onset,baseline,drift};
}
function main(rec,settings={}){const result=A.analyzeEJP(rec,{baseline:rec.baseline??-72,trigger:5,...settings});return {result,event:result.events.reduce((a,b)=>!a||b.peak>a.peak?b:a,null)};}
test('Local mode finds known pre-rise baseline across slow/fast rises and sampling rates',()=>{
 const distances=[];
 for(const fs of [500,1000,2000,4000])for(const riseMs of [4,12,40,90]){
   const rec=fixture({fs,riseMs,drift:.4}),{event}=main(rec);
   assert.ok(event,`event fs${fs}/rise${riseMs}`);
   const center=((event.baselineStartIndex+event.baselineEndIndex-1)/2)/fs;
   assert.ok(Math.abs(event.baseline-(rec.baseline+rec.drift*center))<.15,`baseline fs${fs}/rise${riseMs}: ${event.baseline}`);
   assert.ok(event.baselineEndIndex/fs<rec.onset+.005,`window before rise: ${event.baselineEndIndex/fs}`);
   assert.ok(event.baselineEndIndex<=event.onsetIndex);
   distances.push((event.peakIndex-event.baselineEndIndex)/fs);
 }
 assert.ok(Math.max(...distances)-Math.min(...distances)>.06,'Window follows onset rather than fixed peak offset.');
});
test('One-ms artifact and Gaussian spread stay outside the baseline averaging window',()=>{
 for(const riseMs of [4,12,40,90]){
   const rec=fixture({riseMs,artifact:true}),{event}=main(rec);
   assert.ok(Math.abs(event.baseline-rec.baseline)<.12,`rise${riseMs}: ${event.baseline}`);
   assert.ok(event.baselineEndIndex/rec.sampleRate<rec.onset-.003);
   assert.ok(event.flags.includes('ejp-baseline-before-artifact'));
 }
});
test('Changing only detection baseline leaves local amplitude and onset unchanged for a shared peak',()=>{
 const rec=fixture({riseMs:35,drift:1.2});
 const low=main(rec,{baseline:-74,detectionMode:0}),high=main(rec,{baseline:-69,detectionMode:0});
 assert.equal(low.event.peakIndex,high.event.peakIndex);
 assert.notEqual(low.event.startIndex,high.event.startIndex);
 assert.equal(low.event.baseline,high.event.baseline);assert.equal(low.event.amplitude,high.event.amplitude);
 assert.equal(low.event.onsetIndex,high.event.onsetIndex);
 assert.equal(low.event.detectionBaseline,-74);assert.equal(high.event.detectionBaseline,-69);
});
test('Large voltage offsets and nonzero source time preserve local amplitudes and relative windows',()=>{
 const a=fixture({riseMs:40,artifact:true}),b=fixture({riseMs:40,artifact:true,offset:123.4,startTime:9.25});
 const ea=main(a).event,eb=main(b,{baseline:a.baseline+123.4,rejectHighDetectionBaseline:0}).event;
 assert.ok(Math.abs(ea.amplitude-eb.amplitude)<1e-10);
 assert.ok(Math.abs(eb.baseline-ea.baseline-123.4)<1e-10);
 assert.equal(ea.onsetIndex,eb.onsetIndex);assert.equal(ea.baselineStartIndex,eb.baselineStartIndex);
 assert.ok(Math.abs(eb.onsetTime-ea.onsetTime-9.25)<1e-10);
});
test('Local measurement does not change threshold segments, peaks, filtered data or raw data',()=>{
 const rec=fixture({drift:2,artifact:true}),copy=rec.voltage.slice();
 const a=A.analyzeEJP(rec,{baseline:-74,trigger:5,amplitudeMode:0}),b=A.analyzeEJP(rec,{baseline:-74,trigger:5,amplitudeMode:1});
 assert.deepEqual(a.events.map(e=>[e.startIndex,e.peakIndex,e.endIndex,e.traceStartIndex,e.traceEndIndex]),b.events.map(e=>[e.startIndex,e.peakIndex,e.endIndex,e.traceStartIndex,e.traceEndIndex]));
 assert.deepEqual(a.filtered,b.filtered);assert.deepEqual(rec.voltage,copy);
 for(const e of a.events){assert.equal(e.baseline,-74);assert.equal(e.amplitude,e.peak+74);assert.equal(e.baselineMethod,'legacy-global');}
});
test('A second rising limb on a preceding decay uses its own local foot and flags a sloping baseline',()=>{
 const fs=2000,n=2000,y=Float64Array.from({length:n},(_,i)=>{const t=i/fs;let v=-70;if(t>=.3)v+=20*Math.exp(-(t-.3)/.05);if(t>=.38&&t<.4)v+=4*(t-.38)/.02;else if(t>=.4)v+=4*Math.exp(-(t-.4)/.025);return v;});
 const rec={voltage:y,sampleRate:fs,startTime:0,isContinuous:true};
 const filtered=A.gaussianFilter(y,fs,120),peakIndex=Math.round(.4*fs);
 const e=A.measureEJP(rec,{peakIndex,accepted:true,flags:[]},{baseline:-70},{filtered});
 assert.ok(e.onsetTime>.36&&e.onsetTime<.39,`onset ${e.onsetTime}`);
 assert.ok(e.baseline>-68,'The baseline is on the tail, not the old resting baseline.');
 assert.ok(e.amplitude>0&&e.amplitude<4);
 assert.ok(e.flags.includes('ejp-overlap-or-decay-baseline'));
});
test('Ambiguous/clipped context is flagged, nonpositive local events excluded without changing peak',()=>{
 const rec={voltage:Float64Array.from({length:20},(_,i)=>-70-i*.1),sampleRate:2000,startTime:0,isContinuous:true};
 const e=A.measureEJP(rec,{peakIndex:1,accepted:true,flags:[]},{baseline:-70},{filtered:rec.voltage});
 assert.ok(e.flags.includes('ejp-onset-ambiguous'));assert.ok(e.flags.includes('ejp-baseline-context-clipped'));
 assert.ok(e.amplitude<=0);assert.equal(e.accepted,false);assert.ok(e.flags.includes('ejp-nonpositive-local-amplitude'));assert.equal(e.peakIndex,1);
});
test('Manual override preserves detection identity and returns an independent event',()=>{
 const rec=fixture(),{result,event}=main(rec),before=JSON.stringify(event);
 const revised=A.measureEJP(rec,event,result.settings,{filtered:result.filtered,baselineOverride:-71.8});
 assert.equal(JSON.stringify(event),before);assert.equal(revised.baseline,-71.8);assert.equal(revised.amplitude,event.peak+71.8);
 assert.equal(revised.peakIndex,event.peakIndex);assert.equal(revised.startIndex,event.startIndex);
 assert.equal(revised.baselineMethod,'manual');assert.ok(revised.flags.includes('manual-baseline'));
 assert.throws(()=>A.measureEJP(rec,event,result.settings,{filtered:result.filtered,baselineOverride:event.peak}));
});
test('Invalid local measurement context fails instead of producing a missing or nonfinite baseline',()=>{
 const rec=fixture(),{result,event}=main(rec);
 assert.throws(()=>A.measureEJP(rec,{...event,peakIndex:0},result.settings,{filtered:result.filtered}),/before the peak/);
 assert.throws(()=>A.measureEJP(rec,event,{...result.settings,amplitudeMode:9},{filtered:result.filtered}),/amplitude mode/);
 const corrupt=result.filtered.slice();corrupt[event.peakIndex-3]=NaN;
 assert.throws(()=>A.measureEJP(rec,event,result.settings,{filtered:corrupt}),/finite number/);
 assert.throws(()=>A.measureEJP(rec,event,result.settings,{filtered:result.filtered.slice(1)}),/length/);
});
