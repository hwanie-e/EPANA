'use strict';
// Historical v1.0 validation against the supplied example, explicitly using legacy mini detection.
// Current defaults are evaluated separately by v1.2-mini-validate.cjs.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const IO=require('../io.js'),A=require('../analysis.js');
globalThis.EphysIO=IO;require('./example-data.js');
const ex=globalThis.EphysExample,r=ex.recording;
const independent=JSON.parse(fs.readFileSync(path.join(__dirname,'independent-reference.json'),'utf8').replace(/^\uFEFF/,''));
const ejp=A.analyzeEJP(r,{...ex.settings.ejp,amplitudeMode:0}),mini=A.analyzeMini(r,{...ex.settings.mini,detectorVersion:1});
const strict=ex.referenceEvents.filter(e=>e.time>=3&&e.time<63&&e.amplitude>=.25);
const compare=A.compareEvents(mini.events,strict,{toleranceMs:5});
const allCompare=A.compareEvents(mini.events,ex.referenceEvents,{toleranceMs:5});
const summary=A.summarize(ejp.events,mini.events,60);
assert.equal(ejp.events.length,30);
assert.ok(Math.abs(ejp.mean-independent.ejp_mean_mV)<1e-8,'JS EJP calculation must agree with independent NumPy calculation');
assert.equal(ex.referenceEJP.sweeps.length,30);
assert.equal(strict.length,120);
const remeasured=ex.referenceEvents.map(ref=>{
  const measured=A.measureMini(r,ref.time,{...ex.settings.mini,snapMs:0});
  return{id:ref.id,time:ref.time,manualAmplitude:ref.amplitude,measuredAmplitude:measured.amplitude,
    error:measured.amplitude-ref.amplitude,manualBaseline:ref.baseline,measuredBaseline:measured.baseline};
});
const ejpMatches=independent.ejp_waveform_matches.map((ref,i)=>({...ref,programTime:ejp.events[i].time,
  timeErrorMs:(ejp.events[i].time-ref.reference_peak_s)*1000,
  programAmplitude:ejp.events[i].amplitude,amplitudeError:ejp.events[i].amplitude-ref.recovered_peak_amp_mV}));
assert.ok(ejpMatches.every(e=>Math.abs(e.timeErrorMs)<=.500001));
assert.ok(ejpMatches.every(e=>e.maximum_shape_error_mV<.005));
const avg=x=>x.reduce((a,b)=>a+b,0)/x.length;
const brief=c=>({autoCount:c.autoCount,referenceCount:c.referenceCount,matched:c.matched.length,
  autoOnly:c.unmatchedAuto.length,referenceOnly:c.unmatchedReference.length,precision:c.precision,recall:c.recall,
  f1:c.f1,amplitudeMAE:c.mae,amplitudeBias:c.meanAmplitudeError,timeMAEms:c.meanAbsoluteTimeErrorMs,toleranceMs:c.toleranceMs});
const external=JSON.parse(fs.readFileSync(path.join(__dirname,'abf_external_check.json'),'utf8').replace(/^\uFEFF/,''));
const report={version:A.VERSION,date:'2026-11-30',recording:r.name,points:r.voltage.length,sampleRate:r.sampleRate,
  settings:{ejp:ejp.settings,mini:mini.settings},summary,
  ejp:{count:ejp.events.length,mean:ejp.mean,matches:ejpMatches,
    maximumShapeError:Math.max(...ejpMatches.map(e=>e.maximum_shape_error_mV)),
    amplitudeMAE:avg(ejpMatches.map(e=>Math.abs(e.amplitudeError))),
    reference:'Provided zero-aligned Events.abf; source alignment recovers DC offset. Original filtered Results Peak Amp table is unavailable. This is waveform/relative-amplitude validation, not an independent Results-table comparison.'},
  mini:{strict:brief(compare),allStored:brief(allCompare),strictReferenceMean:avg(strict.map(e=>e.amplitude)),
    strictReferenceFrequency:strict.length/60,allReferenceMean:avg(ex.referenceEvents.map(e=>e.amplitude)),allReferenceFrequency:ex.referenceEvents.length/60,
    belowThresholdReferences:ex.referenceEvents.filter(e=>e.amplitude<.25),
    matched:compare.matched,autoOnly:compare.unmatchedAuto,referenceOnly:compare.unmatchedReference,
    remeasured,remeasuredAmplitudeMAE:avg(remeasured.map(e=>Math.abs(e.error))),
    remeasuredWithin005:remeasured.filter(e=>Math.abs(e.error)<.005).length},
  abfExternal:external,warnings:[...ejp.warnings,...mini.warnings],limitations:[
    'One supplied recording was used during detector development and validation; these are in-sample results, not performance on independent animals or recording conditions.',
    'Automatic mEJP proposals require waveform review; automatic-only events are not automatically proven false, and reference-only events are not automatically proven true.',
    'MiniAnalysis baseline, area, and shape selection are approximated; overlap and manual baseline choice can differ.',
    'The current open Clampfit Results was confirmed by the user to be unfiltered and is excluded from the filtered EJP validation.',
    'The symmetric normalized Gaussian implementation is numerically close to the supplied Clampfit waveforms, not a claim of bit-identical proprietary implementation.'
  ]};
fs.writeFileSync(path.join(__dirname,'report.json'),JSON.stringify(report,null,2));
const cell=v=>'"'+String(v??'').replaceAll('"','""')+'"';
const csv=rows=>'\ufeff'+rows.map(row=>row.map(cell).join(',')).join('\r\n');
fs.writeFileSync(path.join(__dirname,'automatic-summary.csv'),csv([
  ['Recording','EJP (mV)','mEJP (mV)','mEJP freq (Hz)','EJP/mEJP (Quantal content)','EJP count','mEJP count','Review status'],
  [r.name,summary.ejp,summary.mejp,summary.frequency,summary.quantalContent,summary.ejpCount,summary.miniCount,'Automatic proposals; not manually reviewed']
]));
fs.writeFileSync(path.join(__dirname,'mini-comparison.csv'),csv([
  ['Status','Automatic ID','Reference ID','Automatic time (s)','Reference time (s)','Automatic amplitude (mV)','Reference amplitude (mV)','Amplitude error (mV)'],
  ...compare.matched.map(m=>['Matched',m.autoId,m.referenceId,m.auto.time,m.reference.time,m.auto.amplitude,m.reference.amplitude,m.amplitudeError]),
  ...compare.unmatchedAuto.map(e=>['Automatic only',e.id,'',e.time,'',e.amplitude,'','']),
  ...compare.unmatchedReference.map(e=>['Reference only','',e.id,'',e.time,'',e.amplitude,''])
]));
const f=(v,n=4)=>Number.isFinite(v)?v.toFixed(n):'—',esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const c=report.mini.strict;
const tableRows=ejpMatches.map(e=>`<tr><td>${e.event}</td><td>${f(e.programTime)}</td><td>${f(e.programAmplitude)}</td><td>${f(e.timeErrorMs,2)}</td><td>${f(e.maximum_shape_error_mV,6)}</td></tr>`).join('');
const ampPoints=compare.matched.map(m=>`<circle cx="${50+m.reference.amplitude/2*490}" cy="${340-m.auto.amplitude/2*290}" r="3" fill="#087f88" opacity=".7"><title>참조 #${m.referenceId}: ${f(m.reference.amplitude)} / 자동 ${f(m.auto.amplitude)} mV</title></circle>`).join('');
const html=`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ephys Review 검증 보고서</title><style>body{font:16px/1.7 system-ui,"Malgun Gothic",sans-serif;color:#173249;background:#edf3f8;margin:0}main{max-width:1000px;margin:30px auto;padding:35px;background:white;border-radius:16px}h1{font-size:30px}h2{margin-top:32px;font-size:21px}table{width:100%;border-collapse:collapse;margin:20px 0}td,th{text-align:left;padding:10px;border-bottom:1px solid #dce5ed}th{background:#eef5f7}strong{color:#087f88}.note{background:#fff4db;border-left:4px solid #b58326;padding:18px}.cards{display:flex;gap:15px;flex-wrap:wrap}.cards div{flex:1;background:#edf6f6;padding:18px;border-radius:10px;min-width:160px}.cards b{font-size:27px;display:block}a{color:#087f88}svg{max-width:100%;height:auto}small{color:#5f7180}details{margin:20px 0} @media(max-width:600px){main{margin:0;padding:18px}table{font-size:13px}}</style><main>
<small>2026-11-30 · Ephys Review ${A.VERSION} · 제공한 기록 1개 검증</small><h1>자동 분석과 수동 결과 비교</h1><p>${esc(r.name)} · ${r.voltage.length.toLocaleString()} points · ${r.sampleRate} Hz · 188.3초</p>
<p class="note"><b>자동 mEJP 결과는 검토 전 후보입니다.</b> 이 기록은 개발 중에도 확인했으므로 아래 수치를 다른 recording의 성능으로 일반화할 수 없습니다. 파형을 보면서 추가·제외한 뒤 최종 결과를 저장하세요.</p>
<div class="cards"><div>EJP 검출<b>30 / 30</b>저장된 이벤트 파형과 대응</div><div>mEJP 수동 참조 검출률<b>${f(c.recall*100,1)}%</b>${c.matched} / ${c.referenceCount}개</div><div>자동 후보 중 참조 일치율<b>${f(c.precision*100,1)}%</b>${c.matched} / ${c.autoCount}개</div></div>
<h2>검토 전 자동 결과</h2><table><thead><tr><th>EJP (mV)</th><th>mEJP (mV)</th><th>mEJP freq (Hz)</th><th>Quantal content</th></tr></thead><tbody><tr><td>${f(summary.ejp)}</td><td>${f(summary.mejp)}</td><td>${f(summary.frequency)}</td><td>${f(summary.quantalContent)}</td></tr></tbody></table>
<h2>mEJP: 3–63초, 필터 전 신호</h2><p>최소 진폭 ≥0.25 mV를 적용한 수동 ASC ${strict.length}개와 시간 ±5 ms 이내에서 일대일로 대응시켰습니다. 수동 참조는 검출기에 입력하지 않았습니다.</p>
<table><tr><th>집계</th><th>개수</th><th>평균 진폭 (mV)</th><th>빈도 (Hz)</th></tr><tr><td>자동 후보 · 검토 전</td><td>${summary.miniCount}</td><td>${f(summary.mejp)}</td><td>${f(summary.frequency)}</td></tr><tr><td>수동 ASC · ≥0.25 mV</td><td>120</td><td>${f(report.mini.strictReferenceMean)}</td><td>2.0000</td></tr><tr><td>수동 ASC · 저장된 전체</td><td>121</td><td>${f(report.mini.allReferenceMean)}</td><td>2.0167</td></tr></table>
<p><strong>${c.matched}개 일치 · 자동에만 ${c.autoOnly}개 · 참조에만 ${c.referenceOnly}개.</strong> 일치 이벤트의 진폭 평균 절대오차는 ${f(c.amplitudeMAE,5)} mV입니다. ‘자동에만’은 곧바로 오검출이라는 뜻이 아니므로 실제 파형을 확인해야 합니다. ASC의 #72(0.247 mV)는 엄격한 최소 진폭 기준 비교에서 제외했습니다.</p>
<svg viewBox="0 0 590 390" role="img" aria-label="대응된 mEJP의 수동 진폭과 자동 진폭 비교"><rect x="50" y="50" width="490" height="290" fill="#f7fafc"/><path d="M50 340 L540 50" stroke="#a7b6c5" stroke-dasharray="5 5"/><path d="M50 50V340H540" fill="none" stroke="#678"/>${ampPoints}<text x="210" y="380" fill="#345">수동 참조 진폭 (mV), 0–2</text><text x="15" y="240" transform="rotate(-90 15 240)" fill="#345">자동 진폭 (mV), 0–2</text></svg>
<p>같은 수동 peak 위치에서 진폭만 다시 측정했을 때 ${report.mini.remeasuredWithin005}/121개가 0.005 mV 이내였습니다. baseline은 기본적으로 peak 25 ms 전부터 4 ms 평균입니다. 겹친 이벤트 등에서는 수동 baseline 선택과 차이가 날 수 있어 프로그램에서 수정할 수 있습니다.</p>
<details><summary>참조에만 있는 이벤트: 검토할 위치</summary><p>${compare.unmatchedReference.map(e=>`#${e.id}: ${f(e.time)}초 (${f(e.amplitude,3)} mV)`).join('<br>')}</p></details>
<h2>EJP: Gaussian 120 Hz 후 측정</h2><p>전체 기록에서 완료된 threshold 통과 30개를 검출했습니다. Baseline −67.06 mV, trigger +13.91 mV를 사용했습니다. 기록 끝의 미완료 threshold 통과는 경고하고 제외했습니다.</p>
<p>제공된 Events.abf 30개는 첫 점이 0으로 정렬되어 있으므로, 원본의 필터 파형과 위치·상수 offset을 맞춰 비교했습니다. 각 이벤트 첫 250 ms의 최대 파형 차이는 <strong>${f(report.ejp.maximumShapeError,6)} mV</strong>입니다. 프로그램 계산은 독립 NumPy 구현과 일치했습니다.</p>
<p class="note">필터 후 원래 Clampfit Results 표가 제공되지는 않았습니다. 따라서 EJP 검증은 <b>검출된 이벤트 위치와 저장된 파형의 재현</b>에 대한 것이며, 원래 Results Peak Amp 평균과의 직접 비교라고 주장하지 않습니다. 현재 앱에 열려 있던 Results는 사용자가 필터 전 결과라고 확인하여 비교 기준에서 제외했습니다.</p>
<details><summary>EJP 30개 파형 대응 상세</summary><table><tr><th>번호</th><th>Peak 시각(s)</th><th>프로그램 진폭(mV)</th><th>시각 차이(ms)</th><th>최대 파형 차이(mV)</th></tr>${tableRows}</table></details>
<h2>TXT → ABF 검증</h2><p>원본 TXT를 ABF 1.8.4.0 정수 형식으로 저장한 뒤 독립 pyABF 2.3.8 reader로 다시 읽었습니다. 376,600개 측정점, 2 kHz, mV, 188.3초가 보존됐으며 최대 전압 차이는 <strong>0.00195175 mV</strong>로 정수화 반 간격 이내입니다. 원본 파일은 변경하지 않았습니다.</p>
<h2>재현과 파일</h2><p><a href="../index.html">분석 프로그램 열기</a> · <a href="automatic-summary.csv">자동 결과 CSV</a> · <a href="mini-comparison.csv">이벤트별 비교 CSV</a> · <a href="report.json">전체 검증 수치</a></p><p><small>설정·계산법: 분석 프로그램의 상세 설정과 README를 참조하세요. NumPy 독립 검증 및 외부 ABF reader 결과도 이 폴더에 보관했습니다.</small></p></main></html>`;
fs.writeFileSync(path.join(__dirname,'report.html'),html);
console.log(JSON.stringify({summary,mini:brief(compare),ejp:{count:ejp.events.length,maximumShapeError:report.ejp.maximumShapeError},referenceRemeasure:report.mini.remeasuredWithin005},null,2));
