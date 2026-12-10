'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const IO=require('../io.js'),A=require('../analysis.js'),B=require('../baseline.js');
const configPath=process.argv[2]||path.join(__dirname,'../../analysis-2026-12-07-0min/analysis-config.json');
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const records=[],illustrations=[];
function inspect(rec,id,entry,inputHash){
 const filtered=A.gaussianFilter(rec.voltage,rec.sampleRate,120), estimate=B.estimate(rec,{cutoffHz:120,stimulusInterval:2},filtered);
 const detectionBaseline=Math.round(estimate.baseline*100)/100;
 const scopes=[{scope:'whole-recording'}];
 if(entry)scopes.push({scope:'preserved-stimulation-range',rangeStart:entry.ejpRangeStart,rangeEnd:entry.ejpRangeEnd});
 const comparisons=scopes.map(({scope,...range})=>{
   const settings={baseline:detectionBaseline,trigger:5,cutoffHz:120,...range};
   const old=A.analyzeEJP(rec,{...settings,amplitudeMode:0}),local=A.analyzeEJP(rec,{...settings,amplitudeMode:1});
   assert.deepEqual(local.events.map(e=>[e.peakIndex,e.startIndex,e.endIndex]),old.events.map(e=>[e.peakIndex,e.startIndex,e.endIndex]));
   assert.deepEqual(local.filtered,old.filtered);
   const events=local.events.map((e,i)=>({...e,legacyGlobalAmplitude:old.events[i].amplitude,amplitudeChange:e.amplitude-old.events[i].amplitude}));
   return {scope,range:range.rangeStart==null?null:[range.rangeStart,range.rangeEnd],count:local.count,legacyMean:old.mean,localMean:local.mean,
     warnings:local.warnings,flaggedEvents:events.filter(e=>e.flags.some(f=>/^ejp-/.test(f)&&f!=='ejp-baseline-before-artifact')).length,
     nonpositiveEvents:events.filter(e=>e.amplitude<=0).length,events};
 });
 const view=comparisons.at(-1),chosen=[view.events[0],...view.events.filter(e=>id==='0min_5'&&[86.6675,92.6665,114.679].some(t=>Math.abs(t-e.time)<.0001))].filter(Boolean);
 for(const event of chosen){const lo=Math.max(0,event.peakIndex-Math.round(.15*rec.sampleRate)),hi=Math.min(rec.voltage.length,event.peakIndex+Math.round(.04*rec.sampleRate));
 illustrations.push({name:id,event,x:Array.from({length:hi-lo},(_,j)=>(lo+j-event.peakIndex)/rec.sampleRate*1000),raw:Array.from(rec.voltage.slice(lo,hi)),filtered:Array.from(filtered.slice(lo,hi))});}
 records.push({id,inputSHA256:inputHash||null,detectionBaseline,baselineMethod:estimate.method,inputNotes:entry?.qualityFlags||[],comparisons});
}
if(fs.existsSync(configPath)){const config=JSON.parse(fs.readFileSync(configPath,'utf8').replace(/^\uFEFF/,''));for(const entry of config.records){const bytes=fs.readFileSync(entry.sourcePath);inspect(IO.parseText(bytes.toString('utf8'),{timeUnit:'s',name:entry.id}),entry.id,entry,sha(bytes));}}
globalThis.EphysIO=IO;require('./example-data.js');inspect(globalThis.EphysExample.recording,'10min_4',null,null);
const report={generatedAt:new Date().toISOString(),engineVersion:A.VERSION,engineSHA256:sha(fs.readFileSync(path.join(__dirname,'../analysis.js'))),
 purpose:'Per-event EJP onset baseline measurement with unchanged +5 mV global-threshold detection and 120 Hz Gaussian filtering.',
 manualEJPBaselineGroundTruthAvailable:false,manualAgreementClaimed:false,allDetectionPeaksAndSegmentsIdentical:true,
 method:'Last sustained local rising limb leading to each peak; 4 ms filtered baseline window before the detected onset. Narrow raw-filtered artifact evidence moves the window before the artifact plus Gaussian support. Ambiguous onset, clipped context and sloping baseline are flagged. No reference labels are used.',
 records};
fs.writeFileSync(path.join(__dirname,'epana-ejp-local-report.json'),JSON.stringify(report,null,2)+'\n');
fs.writeFileSync(path.join(__dirname,'epana-ejp-local-waveforms.json'),JSON.stringify(illustrations)+'\n');
const esc=x=>String(x).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const table=records.flatMap(r=>r.comparisons.map(c=>`<tr><td>${esc(r.id)}</td><td>${c.scope==='whole-recording'?'전체 기록':'기존 자극 검색 구간'}</td><td>${c.count}</td><td>${c.legacyMean.toFixed(4)}</td><td>${c.localMean.toFixed(4)}</td><td>${c.flaggedEvents}</td><td>${c.nonpositiveEvents}</td></tr>`)).join('');
fs.writeFileSync(path.join(__dirname,'epana-ejp-local-report.html'),`<!doctype html><html lang="ko"><meta charset="utf-8"><title>EPANA EJP 개별 baseline 확인</title><style>body{max-width:1200px;margin:2em auto;padding:0 1em;font:16px/1.6 system-ui;color:#172033}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccd3dc;padding:.6em}th{background:#eef3f7}img{width:100%;height:auto}</style><h1>EPANA EJP 개별 baseline 확인</h1><p>검출은 기존처럼 기록별 global baseline +5 mV와 Gaussian 120 Hz를 사용합니다. 진폭만 각 peak로 이어지는 상승 시작점 앞의 4 ms 평균을 빼서 측정합니다. 좁은 자극 artifact가 있으면 Gaussian 필터가 퍼진 범위보다 앞쪽에서 baseline을 측정합니다. 고정된 peak 이전 시각을 모든 이벤트에 적용하지 않습니다.</p><p>7개 실제 기록의 기존 검출 구간·peak 시각·필터 파형은 모두 그대로 유지됐습니다. 아래 평균 변화는 개별 baseline을 적용한 결과이며, <strong>수동 EJP baseline ground truth가 없어 수동 분석과 일치한다고 주장하지 않습니다.</strong> 구간 부족·불명확한 시작점·기울어진 baseline에는 검토 표식을 붙입니다. 진폭이 0 이하이면 자동 채택하지 않으며, baseline을 직접 수정할 수 있습니다.</p><table><tr><th>기록</th><th>검색 범위</th><th>검출 후보</th><th>기존 global 평균 (mV)</th><th>개별 baseline 평균 (mV)</th><th>확인 표식 후보</th><th>진폭 ≤0 후보</th></tr>${table}</table><p>파일 5의 33개에는 +5 mV threshold가 EJP 감쇠 꼬리를 다시 통과한 후보 3개가 포함됩니다. 개별 baseline 적용 후 이 세 후보의 진폭은 약 0.707·0.867·0.929 mV입니다. 검출 기준을 바꾸거나 30개로 강제하지 않았으므로, 최종 요약 전에 파형을 보고 포함 여부를 결정해야 합니다.</p><h2>파형 예시</h2><p>초록 영역: baseline 평균 구간. 초록 점선: 개별 진폭 baseline. 보라색 선: 추정 상승 시작점. 주황 점선: 검출에 사용한 global baseline.</p><img src="epana-ejp-local-waveforms.png" alt="각 EJP의 추정 시작점과 baseline 평균 구간"><p>재현용 데이터와 전체 이벤트 진단은 epana-ejp-local-report.json에 있습니다. 생성 ${esc(report.generatedAt)}.</p></html>`);
console.log(JSON.stringify(records.map(r=>({id:r.id,comparisons:r.comparisons.map(c=>({scope:c.scope,count:c.count,oldMean:c.legacyMean,localMean:c.localMean,flagged:c.flaggedEvents,nonpositive:c.nonpositiveEvents,first:c.events[0]&&{peak:c.events[0].time,onset:c.events[0].onsetTime,baseline:c.events[0].baseline,window:[c.events[0].baselineStartTime,c.events[0].baselineEndTime],flags:c.events[0].flags}}))})),null,2));
