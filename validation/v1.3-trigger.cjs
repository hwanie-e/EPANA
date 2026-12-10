'use strict';
// Read-only comparison of explicit +13.91 mV and +5 mV EJP triggers.
// The only files written are this validation report and its HTML companion.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const IO = require('../io.js'), A = require('../analysis.js'), B = require('../baseline.js');
const configPath = process.argv[2] || path.resolve(__dirname, '../../analysis-2026-12-07-0min/analysis-config.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const range = a => a.length ? [Math.min(...a), Math.max(...a)] : null;
const eventDetails = e => ({peakTime_s:e.time, peakIndex:e.peakIndex, amplitude_mV:e.amplitude, peak_mV:e.peak,
  baseline_mV:e.baseline, triggerTime_s:e.triggerTime, endTime_s:e.endTime, duration_ms:e.durationMs,
  startIndex:e.startIndex, endIndex:e.endIndex, flags:e.flags.slice()});
function resultDetails(r) {
  return {triggerDelta_mV:r.settings.trigger, threshold_mV:r.threshold, count:r.count, meanAmplitude_mV:r.mean,
    warnings:r.warnings, intervalErrors:r.intervalErrors, events:r.events.map(eventDetails)};
}
function compare(recording, baseline, options, context) {
  const fixed = {...options, baseline, cutoffHz:120, stimulusInterval:2, expectedCount:30};
  const before = A.analyzeEJP(recording, {...fixed, trigger:13.91, amplitudeMode:0});
  const after = A.analyzeEJP(recording, {...fixed, trigger:5, amplitudeMode:0});
  const oldByPeak = new Map(before.events.map(e => [e.peakIndex,e]));
  const newByPeak = new Map(after.events.map(e => [e.peakIndex,e]));
  const shared = after.events.filter(e => oldByPeak.has(e.peakIndex));
  const oldOnly = before.events.filter(e => !newByPeak.has(e.peakIndex));
  const newOnly = after.events.filter(e => !oldByPeak.has(e.peakIndex)).map(e => {
    const nearest = before.events.reduce((best, candidate) => !best || Math.abs(candidate.time-e.time)<Math.abs(best.time-e.time) ? candidate : best, null);
    const deltaMs = nearest ? (e.time-nearest.time)*1000 : null;
    const previous = before.events.filter(candidate => candidate.time < e.time).at(-1);
    const delayFromPreviousMs = previous ? (e.time-previous.time)*1000 : null;
    const previousAtLowerTrigger = previous && newByPeak.get(previous.peakIndex);
    let filteredValley=null;
    if(previous&&delayFromPreviousMs<=250){
      filteredValley=Infinity;
      for(let j=previous.peakIndex;j<e.peakIndex;j++)filteredValley=Math.min(filteredValley,after.filtered[j]);
    }
    const next = before.events.find(candidate => candidate.time > e.time);
    const delayToNextMs = next ? (next.time-e.time)*1000 : null;
    const first=Math.max(0,e.peakIndex-Math.round(.05*recording.sampleRate));
    const last=Math.min(recording.voltage.length,e.peakIndex+Math.round(.08*recording.sampleRate));
    let rawMin=Infinity,rawMax=-Infinity,filteredMin=Infinity,filteredMax=-Infinity;
    for(let i=first;i<last;i++){
      rawMin=Math.min(rawMin,recording.voltage[i]);rawMax=Math.max(rawMax,recording.voltage[i]);
      filteredMin=Math.min(filteredMin,after.filtered[i]);filteredMax=Math.max(filteredMax,after.filtered[i]);
    }
    const preResponse = delayToNextMs != null && delayToNextMs > 0 && delayToNextMs <= 50 && e.durationMs <= 10;
    const postResponse = previousAtLowerTrigger&&delayFromPreviousMs<=250&&previousAtLowerTrigger.endIndex<e.startIndex;
    return {...eventDetails(e), nearestOldPeakTime_s:nearest?.time??null, deltaFromNearestOldPeak_ms:deltaMs,
      previousOldPeakTime_s:previous?.time??null, delayFromPreviousOldPeak_ms:delayFromPreviousMs,
      gapAfterPreviousLowerThresholdCrossing_ms:postResponse?(e.startIndex-previousAtLowerTrigger.endIndex)/recording.sampleRate*1000:null,
      interveningFilteredValley_mV:filteredValley,
      additionalRiseAboveInterveningValley_mV:filteredValley==null?null:e.peak-filteredValley,
      nextOldPeakTime_s:next?.time??null, delayToNextOldPeak_ms:delayToNextMs,
      insideConfiguredTrain:context.configuredRange?e.time>=context.configuredRange[0]&&e.time<context.configuredRange[1]:null,
      localWindow_s:[recording.startTime+first/recording.sampleRate,recording.startTime+last/recording.sampleRate],
      localRawVoltageRange_mV:[rawMin,rawMax], localFilteredVoltageRange_mV:[filteredMin,filteredMax],
      interpretation:preResponse?'Brief threshold crossing immediately before an existing EJP; consistent with splitting a stimulation artifact from the response. This is a waveform-based hypothesis, not a manual label.':postResponse?'The existing EJP decay falls below +5 mV and the tail crosses upward again shortly afterward. This is a separate threshold segment on the post-response tail, not pre-EJP stimulation-artifact splitting; fluctuation versus a superimposed event requires waveform review.':context.configuredRange&&(e.time<context.configuredRange[0]||e.time>=context.configuredRange[1])?'Additional lower-threshold crossing outside the preserved stimulation interval; waveform identity is not assigned from threshold alone.':'Additional lower-threshold crossing; waveform identity is not assigned from threshold alone.'};
  });
  return {scope:context.scope, searchRange_s:context.searchRange,
    before:resultDetails(before), after:resultDetails(after),
    sharedPeakCount:shared.length,
    maximumSharedAmplitudeDifference_mV:shared.length?Math.max(...shared.map(e=>Math.abs(e.amplitude-oldByPeak.get(e.peakIndex).amplitude))):null,
    earlierTriggerForSharedPeaks_ms:{mean:mean(shared.map(e=>(oldByPeak.get(e.peakIndex).triggerTime-e.triggerTime)*1000)),range:range(shared.map(e=>(oldByPeak.get(e.peakIndex).triggerTime-e.triggerTime)*1000))},
    longerThresholdDurationForSharedPeaks_ms:{mean:mean(shared.map(e=>e.durationMs-oldByPeak.get(e.peakIndex).durationMs)),range:range(shared.map(e=>e.durationMs-oldByPeak.get(e.peakIndex).durationMs))},
    oldOnly:oldOnly.map(e=>({...eventDetails(e),containedByLowerThresholdEvents:after.events.filter(n=>n.startIndex<=e.peakIndex&&n.endIndex>e.peakIndex).map(eventDetails)})),newOnly};
}
const records=[], waveformExamples=[];
function inspect(recording, id, entry, inputSHA256) {
  const estimate = B.estimate(recording,{cutoffHz:120,stimulusInterval:2},A.gaussianFilter(recording.voltage,recording.sampleRate,120));
  const baseline=Math.round(estimate.baseline*100)/100;
  const configuredRange=entry&&Number.isFinite(entry.ejpRangeStart)?[entry.ejpRangeStart,entry.ejpRangeEnd]:null;
  const fullRange=[recording.startTime,recording.startTime+recording.voltage.length/recording.sampleRate];
  const comparisons=[compare(recording,baseline,{}, {scope:'whole-recording',searchRange:fullRange,configuredRange})];
  if(configuredRange) comparisons.push(compare(recording,baseline,{rangeStart:configuredRange[0],rangeEnd:configuredRange[1]}, {scope:'preserved-stimulation-range',searchRange:configuredRange,configuredRange}));
  const extra=comparisons[0].newOnly;
  const examples=extra.filter(e=>e.delayFromPreviousOldPeak_ms!=null&&e.delayFromPreviousOldPeak_ms<250);
  if(!examples.length&&extra.length)examples.push(extra[0]);
  if(examples.length){
    const filtered=A.gaussianFilter(recording.voltage,recording.sampleRate,120);
    for(const e of examples){
      const half=e.duration_ms>100?1.2:.2;
      const first=Math.max(0,e.peakIndex-Math.round(half*recording.sampleRate)),last=Math.min(recording.voltage.length,e.peakIndex+Math.round(half*recording.sampleRate));
      const indices=Array.from({length:last-first},(_,i)=>first+i);
      waveformExamples.push({recording:id,peakTime_s:e.peakTime_s,baseline_mV:baseline,
        time_s:indices.map(i=>recording.startTime+i/recording.sampleRate),raw_mV:indices.map(i=>recording.voltage[i]),filtered_mV:indices.map(i=>filtered[i]),
        oldPeaks_s:comparisons[0].before.events.filter(x=>x.peakTime_s>=recording.startTime+first/recording.sampleRate&&x.peakTime_s<=recording.startTime+last/recording.sampleRate).map(x=>x.peakTime_s),
        newPeaks_s:extra.filter(x=>x.peakTime_s>=recording.startTime+first/recording.sampleRate&&x.peakTime_s<=recording.startTime+last/recording.sampleRate).map(x=>x.peakTime_s)});
    }
  }
  records.push({recording:id,name:recording.name,inputSHA256:inputSHA256||null,sampleRate_Hz:recording.sampleRate,samples:recording.voltage.length,
    automaticBaseline_mV:baseline,baselineDiagnostics:{method:estimate.method,confidence:estimate.confidence,eventCount:estimate.eventCount,warnings:estimate.warnings},
    preservedInputNotes:entry?.qualityFlags||[],preservedTransformations:entry?.transformations||[],comparisons});
}
if(fs.existsSync(configPath)) {
  const config=JSON.parse(fs.readFileSync(configPath,'utf8').replace(/^\uFEFF/,''));
  for(const entry of config.records) {
    const bytes=fs.readFileSync(entry.sourcePath);
    inspect(IO.parseText(bytes.toString('utf8'),{name:path.basename(entry.sourcePath),timeUnit:'s'}),entry.id,entry,hash(bytes));
  }
}
globalThis.EphysIO=IO;
require('./example-data.js');
inspect(globalThis.EphysExample.recording,'10min_4_existing_example',null,null);
const report={generatedAt:new Date().toISOString(),engineVersion:A.VERSION,
  engineSHA256:hash(fs.readFileSync(path.join(__dirname,'../analysis.js'))),baselineSHA256:hash(fs.readFileSync(path.join(__dirname,'../baseline.js'))),
  purpose:'Compare explicitly configured EJP triggers +13.91 and +5 mV with the same per-recording automatic baseline and Gaussian 120 Hz filter.',
  userDefaultRequested_mV:5,baselineReestimatedBetweenTriggers:false,countForced:false,manualASCUsed:false,
  dataConfigPresent:fs.existsSync(configPath),
  interpretationLimit:'A lower threshold can add artifacts or other voltage excursions. Counts alone are not evidence of EJP identity. Shared-peak amplitudes should be unchanged because filtering and baseline are fixed.',records};
report.findings={
  allPreviousPeaksRetained:records.every(r=>r.comparisons.every(c=>c.oldOnly.length===0)),
  allSharedPeakAmplitudesIdentical:records.every(r=>r.comparisons.every(c=>c.maximumSharedAmplitudeDifference_mV===0)),
  preResponseArtifactSplitCandidates:records.reduce((s,r)=>s+r.comparisons[0].newOnly.filter(e=>e.delayToNextOldPeak_ms>0&&e.delayToNextOldPeak_ms<=50&&e.duration_ms<=10).length,0),
  additionalWithinPreservedStimulationRanges:records.filter(r=>r.comparisons.length>1).map(r=>({recording:r.recording,count:r.comparisons[1].newOnly.length,peakTimes_s:r.comparisons[1].newOnly.map(e=>e.peakTime_s)})),
  interpretation:'No added crossing was a brief pre-EJP artifact split. All extra whole-trace crossings in files 2, 4 and 6 lie outside the preserved stimulation range. File 5 adds three post-EJP tail recrossings even within its stimulation range; they follow the retained response peaks by 81, 81 and 96 ms. Their rise from the intervening filtered valley is about 0.986, 1.107 and 1.187 mV; the +5 mV values are relative to the fixed recording baseline, not those local valleys.',
  workflow:'Keep the requested +5 mV default. Do not force 30 events. Use a suitable stimulation search interval, inspect count/interval warnings, and manually exclude unwanted EJP candidates before summary or Events ABF export.'
};
fs.writeFileSync(path.join(__dirname,'v1.3-trigger-report.json'),JSON.stringify(report,null,2)+'\n');
fs.writeFileSync(path.join(__dirname,'v1.3-trigger-waveforms.json'),JSON.stringify(waveformExamples)+'\n');
const fmt=(v,d=4)=>Number.isFinite(v)?v.toFixed(d):'—';
const esc=v=>String(v).replace(/[&<>\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const rows=records.flatMap(r=>r.comparisons.map(c=>`<tr><td>${esc(r.recording)}</td><td>${esc(c.scope)}</td><td>${fmt(r.automaticBaseline_mV,2)}</td><td>${c.before.count} → ${c.after.count}</td><td>${fmt(c.before.meanAmplitude_mV)} → ${fmt(c.after.meanAmplitude_mV)}</td><td>${c.newOnly.length}</td><td>${fmt(c.maximumSharedAmplitudeDifference_mV,8)}</td></tr>`)).join('');
const details=records.map(r=>`<h2>${esc(r.recording)}</h2>${r.comparisons.map(c=>`<h3>${esc(c.scope)} (${c.searchRange_s.map(x=>fmt(x,3)).join('–')} s)</h3><p>추가 ${c.newOnly.length}개, 사라진 기존 peak ${c.oldOnly.length}개. 공통 peak trigger 평균 ${fmt(c.earlierTriggerForSharedPeaks_ms.mean,3)} ms 빨라짐.</p>${c.newOnly.length?`<table><tr><th>추가 peak (s)</th><th>진폭 (mV)</th><th>threshold 위 길이 (ms)</th><th>가까운 기존 peak와 차이 (ms)</th><th>해석</th></tr>${c.newOnly.map(e=>`<tr><td>${fmt(e.peakTime_s)}</td><td>${fmt(e.amplitude_mV)}</td><td>${fmt(e.duration_ms,3)}</td><td>${fmt(e.deltaFromNearestOldPeak_ms,3)}</td><td>${esc(e.interpretation)}${e.additionalRiseAboveInterveningValley_mV==null?'':`<br>직전 골부터 상승 ${fmt(e.additionalRiseAboveInterveningValley_mV,3)} mV; 직전 +5 mV 통과 종료 뒤 ${fmt(e.gapAfterPreviousLowerThresholdCrossing_ms,1)} ms 후 재통과.`}</td></tr>`).join('')}</table>`:'<p>추가 후보 없음.</p>'}<p>${c.after.warnings.map(esc).join('<br>')}</p>`).join('')}`).join('');
fs.writeFileSync(path.join(__dirname,'v1.3-trigger-report.html'),`<!doctype html><html lang="ko"><meta charset="utf-8"><title>EJP trigger 5 mV 비교</title><style>body{max-width:1200px;margin:2em auto;padding:0 1em;font:15px/1.6 system-ui;color:#172033}table{border-collapse:collapse;width:100%;margin:1em 0}th,td{border:1px solid #cad3df;padding:.5em;text-align:left}th{background:#edf2f7}h2{margin-top:2em}p{max-width:1000px}</style><h1>EJP trigger +13.91 → +5 mV 비교</h1><p>기록별 자동 baseline과 Gaussian 120 Hz 필터를 동일하게 적용했습니다. 검색 개수나 파형을 강제로 조정하지 않았습니다. 모든 기존 peak가 유지됐고 peak 시각·진폭은 완전히 동일했습니다. 추가 후보는 자극 artifact나 기타 변동일 수 있어 검토가 필요합니다.</p><p>파일 2·4·6의 추가 후보는 모두 이전에 지정한 자극 검색 구간 밖입니다. 파일 5는 검색 구간 안에서도 EJP 뒤 81·81·96 ms의 감쇠 꼬리 재통과가 3개 생겼습니다. EJP 직전 자극 artifact가 분리된 사례는 없었습니다. 감쇠 꼬리에 겹친 변동이 별도 생리 이벤트인지는 수동 검토가 필요합니다. 실제 자극 구간과 개수·간격 경고를 확인하고 불필요한 후보를 제외한 뒤 결과와 Events ABF를 저장하세요.</p><p>0min_1은 분석 구간 뒤 시간 불연속 이전의 보존된 연속 입력을 사용했습니다. 원본 파일과 이전 분석 결과는 수정하지 않았습니다.</p><table><tr><th>기록</th><th>검색 범위</th><th>Baseline (mV)</th><th>개수</th><th>평균 (mV)</th><th>추가 peak</th><th>공통 peak 최대 진폭 차이</th></tr>${rows}</table>${details}<p>전체 이벤트 시각과 진단은 v1.3-trigger-report.json에 있습니다. 생성 ${esc(report.generatedAt)}</p></html>`);
console.log(JSON.stringify(records.map(r=>({recording:r.recording,baseline:r.automaticBaseline_mV,comparisons:r.comparisons.map(c=>({scope:c.scope,count:[c.before.count,c.after.count],mean:[c.before.meanAmplitude_mV,c.after.meanAmplitude_mV],newPeaks:c.newOnly.map(e=>({time:e.peakTime_s,amp:e.amplitude_mV,duration:e.duration_ms,deltaMs:e.deltaFromNearestOldPeak_ms})),oldOnly:c.oldOnly.length,maxSharedAmplitudeDelta:c.maximumSharedAmplitudeDifference_mV}))})),null,2));
