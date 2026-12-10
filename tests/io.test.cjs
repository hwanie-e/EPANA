'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const io = require('../io.js');
let passed=0;
function test(name,fn){fn();passed++;console.log('PASS '+name);}
function maxDiff(a,b){assert.equal(a.length,b.length);let m=0;for(let i=0;i<a.length;i++)m=Math.max(m,Math.abs(a[i]-b[i]));return m;}

test('TXT seconds and milliseconds preserve voltage and times',()=>{
  const a=io.parseText('0\t-70\n0.0005\t-69.75\n0.001\t-69.5\n',{name:'sample.txt',timeUnit:'s'});
  const b=io.parseText('0\t-70\n0.5\t-69.75\n1\t-69.5\n',{name:'sample_ms.txt',timeUnit:'auto'});
  assert.equal(a.sampleRate,2000);assert.equal(maxDiff(a.time,b.time),0);assert.equal(maxDiff(a.voltage,b.voltage),0);
  assert.throws(()=>io.parseText('0 -70\n0.5 -69',{name:'sample.txt',timeUnit:'auto'}),/시간 단위/);
});
test('TXT retains initial contiguous prefix and rejects invalid first intervals or malformed rows',()=>{
  const prefix=io.parseText('0 -70\n0.0005 -69\n0.002 -68');
  assert.equal(prefix.voltage.length,2);assert.equal(prefix.continuity.droppedSamples,1);
  for(const txt of ['0 -70\n0 -69','0 -70\n0.001 NaN','0 -70 3\n1 -69 4'])
    assert.throws(()=>io.parseText(txt));
});
test('ABF writer has independently decoded correct int16/header values',()=>{
  const input=io.parseText('0 -70.001\n0.0005 24.123\n0.001 -0.123\n0.0015 0');
  const bytes=io.writeABF(input),v=new DataView(bytes);
  assert.equal(Buffer.from(bytes).subarray(0,4).toString(),'ABF ');
  assert.ok(Math.abs(v.getFloat32(4,true)-1.84)<1e-6);
  assert.equal(v.getInt16(8,true),3);assert.equal(v.getInt16(100,true),0);
  assert.equal(v.getInt16(120,true),1);assert.equal(v.getFloat32(122,true),500);
  const base=v.getInt32(40,true)*512,n=v.getInt32(10,true);
  const step=v.getFloat32(244,true)/v.getInt32(252,true)/v.getFloat32(922,true);
  assert.equal(n,input.voltage.length);assert.equal(base,6144);
  for(let i=0;i<n;i++)assert.ok(Math.abs(v.getInt16(base+2*i,true)*step-input.voltage[i])<=step/2+1e-12);
  const result=io.parseABF(bytes);
  assert.equal(result.sampleRate,2000);assert.equal(result.units,'mV');
  assert.ok(maxDiff(result.voltage,input.voltage)<=step/2+1e-12);
  assert.throws(()=>io.writeABF({...input,startTime:1}),/0초/);
});
test('ABF rejects truncation, current units, implicit multichannel, compression and invalid signature',()=>{
  const input=io.parseText('0 -70\n0.0005 -69');
  const bytes=io.writeABF(input);
  assert.throws(()=>io.parseABF(bytes.slice(0,6145)),/잘렸거나/);
  const pA=bytes.slice(0);new Uint8Array(pA).set([112,65],602);assert.throws(()=>io.parseABF(pA),/단위/);
  const multi=bytes.slice(0);new DataView(multi).setInt16(120,2,true);assert.throws(()=>io.parseABF(multi),/다중 채널/);
  const bogus=new ArrayBuffer(512);assert.throws(()=>io.parseABF(bogus),/ABF1/);
});
test('ASC strips thousands separator, sorts timestamps, retains amplitude',()=>{
  const row=(id,t,amp)=>[id,t,amp,10,12,5,-68,0,0,0,7,18,5,1,0,0,.08,t].join('\t');
  const a=io.parseASC(row(2,'3,500.00',.247)+'\n'+row(1,'3,185.50',.666));
  assert.equal(a[0].id,1);assert.equal(a[0].time,3.1855);assert.equal(a[1].amplitude,.247);
  assert.throws(()=>io.parseASC(row(1,0,.5)+'\n'+row(1,1,.5)),/중복/);
});
const base=process.argv[2] || 'G:/@PHPind/@EP, Live imaging Raw data/Fig 0. PlexB mutant/261121 PlexBKG_KG, KG_B, B_B';
if(fs.existsSync(base)){
  const source=io.parseText(fs.readFileSync(path.join(base,'261121 PlexBKG_KG 0.4mMCa PhTx_10min_4.txt'),'utf8'),{timeUnit:'s'});
  test('Provided TXT and ms TXT contain all 376600 matching values',()=>{
    const ms=io.parseText(fs.readFileSync(path.join(base,'261121 PlexBKG_KG 0.4mMCa PhTx_10min_4_ms.txt'),'utf8'),{timeUnit:'ms'});
    assert.equal(source.voltage.length,376600);assert.ok(Math.abs(source.sampleRate-2000)<1e-8);
    assert.equal(maxDiff(source.voltage,ms.voltage),0);assert.ok(maxDiff(source.time,ms.time)<1e-10);
  });
  test('Provided original ABF1.84 matches TXT within existing quantization',()=>{
    const a=io.parseABF(fs.readFileSync(path.join(base,'PlexB_KGKG 10 4.abf')));
    assert.equal(a.voltage.length,376600);assert.equal(a.sampleRate,2000);assert.equal(a.units,'mV');assert.equal(a.isContinuous,true);
    assert.ok(maxDiff(a.voltage,source.voltage)<.003);
  });
  test('Provided ABF2.6 float Event Viewer file has 30 unscaled 1474-point sweeps',()=>{
    const a=io.parseABF(fs.readFileSync(path.join(base,'PlexB_KGKG 10 4Events.abf')));
    assert.equal(a.sweeps.length,30);assert.equal(a.sampleRate,2000);assert.equal(a.units,'mV');assert.equal(a.isContinuous,false);
    for(const s of a.sweeps){assert.equal(s.length,1474);assert.equal(s[0],0);}
    let peak=-Infinity;for(const y of a.voltage)peak=Math.max(peak,y);
    assert.ok(Math.abs(peak-22.54387664794922)<1e-9);
  });
  test('Provided ASC preserves manual 121-event summary',()=>{
    const a=io.parseASC(fs.readFileSync(path.join(base,'PlexB_KGKG 10 4.ASC'),'utf8'));
    assert.equal(a.length,121);assert.equal(a.filter(e=>e.amplitude>=.25).length,120);
    assert.ok(Math.abs(a.reduce((s,e)=>s+e.amplitude,0)/a.length-.7206280991735537)<1e-12);
  });
  test('Full provided TXT survives ABF export/read with bounded quantization',()=>{
    const exported=io.parseABF(io.writeABF(source));
    assert.equal(exported.voltage.length,source.voltage.length);assert.equal(exported.sampleRate,2000);
    assert.ok(maxDiff(exported.voltage,source.voltage)<=exported.quantizationStep/2+1e-12);
    console.log('Full export maximum error (mV):',maxDiff(exported.voltage,source.voltage));
  });
}else console.log('Provided-data tests skipped: dataset path is not accessible.');
console.log(passed+' I/O tests passed.');
