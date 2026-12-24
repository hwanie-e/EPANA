(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  function emptyState() {return {recording:null,ejp:null,mini:null,autoMini:[],autoEJP:[],reference:[],referenceName:'',mode:'mini',selectedId:null,selectedReference:null,viewStart:3,viewWidth:5,voltageOffsets:{mini:0,ejp:0},dirty:false,unsaved:false,reviewComplete:false,undo:[],audit:[],fingerprint:null,settings:null,baselineEstimate:null,baselineOrigin:'automatic'};}
  const S = {...emptyState(),busy:false};
  const B = {records:[],currentId:null,nextId:1,importing:false};
  const STATE_KEYS=Object.keys(emptyState());
  const SETTING_IDS=['ejp-detection-mode','ejp-baseline','ejp-trigger','ejp-cutoff','ejp-start','ejp-end','mini-detector','mini-start','mini-end','mini-amplitude','mini-lookback','mini-baseline-average','mini-local','mini-decay','mini-fraction','mini-area','mini-shape','mini-radius'];
  const DRAFT_IDS=[...SETTING_IDS,'event-filter','view-start','view-width','manual-time','baseline-value'];
  const fmt = (n, digits=4) => Number.isFinite(n) ? n.toFixed(digits) : '—';
  const copyEvents = items => items.map(e => ({...e,flags:Array.isArray(e.flags)?e.flags.slice():[]}));
  const accepted = events => events.filter(e => e.accepted !== false);
  const flagLabels={'brief-transient-check-artifact':'매우 짧은 파형 · artifact 확인','stimulus-interval-mismatch':'자극 간격 확인','baseline-context-clipped':'baseline 구간 부족','decay-not-reached-in-search-window':'탐색 구간에서 decay 기준에 도달하지 않음','below-area-threshold':'최소 면적 미만','rise-shape-review':'rise 모양 확인','manual-baseline':'baseline 수동 수정','shape-context-clipped':'파형 판정 구간 부족','low-rise-coherence':'상승부가 불규칙함 · 파형 확인','weak-rise-vs-noise':'주변 잡음에 비해 상승이 작음','slow-rise-review':'완만한 상승 · 파형 확인','rise-context-clipped':'상승 판정 구간 부족'};
  Object.assign(flagLabels,{'ejp-onset-ambiguous':'상승 시작 추정 불확실','ejp-onset-search-clipped':'상승 탐색 구간 경계 · 확인 필요','ejp-baseline-context-clipped':'baseline 평균 구간 부족','ejp-baseline-before-artifact':'자극 artifact 앞에서 baseline 측정','ejp-baseline-not-flat':'baseline 구간 전압이 변하는 중','ejp-overlap-or-decay-baseline':'다른 반응의 감쇠와 겹침 가능','ejp-nonpositive-local-amplitude':'개별 진폭이 양수가 아님 · baseline 수정 필요'});
  const currentEvents = () => (S.mode === 'mini' ? S.mini : S.ejp)?.events || [];
  const selectedEvent = () => currentEvents().find(e => String(e.id) === String(S.selectedId));
  const eventIndex = e => Number.isFinite(e.peakIndex) ? e.peakIndex : Number.isFinite(e.index) ? e.index : Math.round((e.time-S.recording.startTime)*S.recording.sampleRate);
  const peakValue = e => Number.isFinite(e.peak) ? e.peak : S.recording?.voltage[eventIndex(e)];
  function message(text) { $('status').textContent = text; }
  function error(err) { $('error').textContent = err?.message || String(err); $('error').hidden = false; message('설정과 파일을 확인한 뒤 다시 시도하세요.'); }
  function clearError() { $('error').hidden = true; $('error').textContent = ''; }
  function captureDraft() {return Object.fromEntries(DRAFT_IDS.map(id=>[id,$(id).type==='checkbox'?$(id).checked:$(id).value]));}
  function restoreDraft(draft) {
    if(!draft)return;
    for(const [id,value] of Object.entries(draft)){const input=$(id);if(!input)continue;if(input.type==='checkbox')input.checked=!!value;else {if(id==='view-width'&&![...input.options].some(o=>o.value===String(value))){const option=document.createElement('option');option.value=String(value);option.textContent=`${fmt(Number(value)*1000,0)} ms`;input.append(option);}input.value=String(value);}}
    updateDuration();
  }
  function activeEntry() {return B.records.find(r=>r.id===B.currentId);}
  function continuityNote(recording) {const c=recording?.continuity;return c?.truncated?`연속 앞부분만 사용: ${c.keptSamples.toLocaleString()} / ${c.originalSamples.toLocaleString()} 표본 · 이후 ${c.droppedSamples.toLocaleString()} 표본 제외`:'';}
  function saveCurrentRecord() {
    const entry=activeEntry();if(!entry)return;
    entry.state=Object.fromEntries(STATE_KEYS.map(key=>[key,S[key]]));entry.draft=captureDraft();
    if(S.recording)entry.name=S.recording.name;
  }
  function entryState(entry) {return entry.id===B.currentId?S:entry.state;}
  function recordStatus(entry) {
    const state=entryState(entry);
    if(entry.stage==='parse-failed')return '파일 읽기 실패';
    if(entry.stage==='analysis-failed')return '분석 실패 · 설정 확인';
    if(entry.stage!=='ready'||!state?.mini)return '분석 중';
    const count=accepted(state.mini.events).length;
    return `EJP ${accepted(state.ejp.events).length}/30 · mEJP ${count}개 · ${state.dirty?'수동 검토 수정':'자동 검출'}${state.unsaved?' · 미저장':''}`;
  }
  function renderRecordingList() {
    $('batch-records').hidden=!B.records.length;$('batch-record-count').textContent=`${B.records.length}개`;
    $('review-completed-count').textContent = `${B.records.filter(r => entryState(r)?.reviewComplete).length} / ${B.records.length}`;
    const list = $('recording-list');
    const scrollTop = list.scrollTop;
    const focusedId = document.activeElement?.dataset.recordId;
    list.replaceChildren();
    for (const entry of B.records) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'recording-item';
      button.dataset.recordId = entry.id;
      button.classList.toggle('active', entry.id === B.currentId);
      button.setAttribute('aria-pressed', String(entry.id === B.currentId));
      button.disabled = S.busy || B.importing;
      const name = document.createElement('span');
      name.className = 'recording-name';
      name.textContent = entry.name;
      const status = document.createElement('span');
      status.className = 'recording-status';
      status.textContent = recordStatus(entry);
      button.append(name, status);
      button.addEventListener('click', () => switchRecording(entry.id));
      const row = document.createElement('div');
      row.className = 'recording-row';
      const label = document.createElement('label');
      label.className = 'review-check';
      label.title = '검토 완료';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.setAttribute('aria-label', `${entry.name} 검토 완료`);
      check.checked = !!entryState(entry)?.reviewComplete;
      check.disabled = S.busy || B.importing || entry.stage !== 'ready';
      check.addEventListener('change', () => {
        if (S.busy || B.importing || entry.stage !== 'ready') return;
        const state = entryState(entry);
        state.reviewComplete = check.checked;
        state.unsaved = true;
        if (state === S) renderReviewBadge();
        renderRecordingList();
        list.querySelector?.(`[data-record-id="${entry.id}"] + label input`)?.focus({preventScroll:true});
      });
      label.append(check);
      row.append(button, label);
      list.append(row);
      if (entry.id === focusedId) button.focus({preventScroll:true});
    }
    list.scrollTop = scrollTop;
    const current=activeEntry();$('recording-review-status').textContent=current?recordStatus(current):'';
    const failures=B.records.filter(r=>r.error);$('batch-errors').hidden=!failures.length;$('batch-error-count').textContent=`확인이 필요한 파일 ${failures.length}개`;$('batch-error-list').replaceChildren();
    for(const entry of failures){const item=document.createElement('li');item.textContent=`${entry.name}: ${entry.error}`;$('batch-error-list').append(item);}
  }
  function showRecordingIdentity(entry) {
    $('recording-title').textContent=S.recording?.name||entry?.name||'파형을 확인하고, 분석 결과를 완성하세요.';
    $('file-info').textContent=S.recording?`${S.recording.name}\n${S.recording.voltage.length.toLocaleString()} points · ${fmt(S.recording.sampleRate,0)} Hz · ${fmt(S.recording.duration,3)}초\n${continuityNote(S.recording)}`:entry?`${entry.name}\n${entry.error||'아직 분석하지 않았습니다.'}`:'아직 기록을 불러오지 않았습니다.';
    $('file-info').style.whiteSpace='pre-line';
  }
  function switchRecording(id,options={}) {
    if((S.busy||B.importing)&&!options.internal)return false;
    const entry=B.records.find(r=>r.id===id);if(!entry)return false;
    if(options.saveCurrent!==false)saveCurrentRecord();
    B.currentId=id;Object.assign(S,entry.state||emptyState());restoreDraft(entry.draft);clearError();
    setMode(S.mode,false);
    showRecordingIdentity(entry);renderAll();restoreDraft(entry.draft);renderBaselineNote();
    if(entry.error){$('error').textContent=entry.error;$('error').hidden=false;message(S.recording?'기록은 불러왔습니다. 설정을 확인하고 다시 분석하세요.':'파일을 읽지 못했습니다. 다른 파일의 분석과 검토는 유지됩니다.');}
    else message(`${entry.name} · ${recordStatus(entry)}`);
    return true;
  }
  function newEntry(name,draft,sourceKind='file') {
    const entry={id:`record-${B.nextId++}`,name,state:emptyState(),draft:{...draft},importTimeUnit:'s',error:'',stage:'loading',sourceKind};B.records.push(entry);return entry;
  }
  function markAnalysisFailure(err) {const entry=activeEntry();if(entry){entry.stage='analysis-failed';entry.error=err?.message||String(err);saveCurrentRecord();renderRecordingList();}}
  async function importFiles(files) {
    const selected=Array.from(files||[]);if(!selected.length)return;
    saveCurrentRecord();const originalId=B.currentId;
    const draft=captureDraft(),importDraft={...draft,'ejp-detection-mode':'1','ejp-start':'','ejp-end':'','mini-detector':'2','event-filter':'all','view-width':'5','view-start':draft['mini-start'],'manual-time':'','baseline-value':''};
    const added=[];let completed=0,failed=0;
    B.importing=true;$('batch-progress').hidden=false;updateButtons();
    try {
      for(let i=0;i<selected.length;i++){
        const file=selected[i],entry=newEntry(file.name,importDraft);added.push(entry);B.currentId=entry.id;Object.assign(S,emptyState());restoreDraft(importDraft);clearError();renderRecordingList();
        const progress=`${i+1} / ${selected.length} · ${file.name} 분석 중`;$('batch-progress').textContent=progress;message(progress);
        await new Promise(resolve=>setTimeout(resolve,20));
        let phase='parse';
        try {
          if (!/\.txt$/i.test(file.name)) throw new Error('초(s) 단위의 원본 TXT 파일을 선택하세요.');
          // Snapshot the original bytes, including a possible BOM or discarded discontinuous suffix.
          entry.source = new Blob([file.arrayBuffer ? await file.arrayBuffer() : await file.text()]);
          const recording=EphysIO.parseText(await entry.source.text(),{name:file.name,timeUnit:'s'});
          installRecording(recording);phase='analysis';analyze();entry.stage='ready';entry.error='';completed++;
        }catch(err){entry.stage=phase==='parse'?'parse-failed':'analysis-failed';entry.error=err?.message||String(err);failed++;}
        saveCurrentRecord();renderRecordingList();
      }
    } finally {
      saveCurrentRecord();B.importing=false;
      const destination=originalId||added.find(entry=>entry.state?.recording)?.id||added[0]?.id;
      if(destination)switchRecording(destination,{saveCurrent:false,internal:true});
      const summary=`${selected.length}개 추가 · 분석 완료 ${completed}개 · 확인 필요 ${failed}개`;$('batch-progress').textContent=summary;message(summary);renderRecordingList();updateButtons();
    }
  }
  function numeric(id) { const n=Number($(id).value); if (!Number.isFinite(n) || $(id).value.trim()==='') throw new Error(`${$(id).labels?.[0]?.textContent || id} 값을 확인하세요.`); return n; }
  async function busy(label, fn) {
    if (S.busy) return;
    S.busy=true; clearError(); message(label); $('status').classList.add('busy'); updateButtons();
    await new Promise(resolve => setTimeout(resolve,30));
    try { await fn(); } catch(err) { console.error(err); error(err); }
    finally { S.busy=false; $('status').classList.remove('busy'); renderEventList(); renderRecordingList(); updateButtons(); }
  }
  function settingsFromInputs() {
    const ejp={detectionMode:numeric('ejp-detection-mode'),baseline:numeric('ejp-baseline'),trigger:numeric('ejp-trigger'),cutoffHz:numeric('ejp-cutoff'),expectedCount:30,stimulusInterval:2,amplitudeMode:1,excludeElectrodeRemoval:1,rejectHighDetectionBaseline:1};
    const hasStart=$('ejp-start').value.trim()!=='',hasEnd=$('ejp-end').value.trim()!=='';
    if(hasStart!==hasEnd)throw new Error('EJP 검색 시작과 끝을 함께 입력하거나 둘 다 비워 두세요.');
    if(hasStart){ejp.rangeStart=numeric('ejp-start');ejp.rangeEnd=numeric('ejp-end');if(ejp.rangeEnd<=ejp.rangeStart)throw new Error('EJP 검색 끝은 시작보다 뒤여야 합니다.');}
    const mini={detectorVersion:numeric('mini-detector'),start:numeric('mini-start'),end:numeric('mini-end'),minAmplitude:numeric('mini-amplitude'),baselineLookbackMs:numeric('mini-lookback'),baselineAverageMs:numeric('mini-baseline-average'),localMaximumMs:numeric('mini-local'),decaySearchMs:numeric('mini-decay'),decayFraction:numeric('mini-fraction'),minArea:numeric('mini-area'),minShapeScore:numeric('mini-shape'),peakRadiusMs:numeric('mini-radius')};
    return validateSettings(ejp, mini, S.recording);
  }
  function validateSettings(ejp, mini, recording) {
    if(![0,1].includes(ejp.detectionMode))throw new Error('지원하는 EJP 검출 방식을 선택하세요.');
    if(![1,2].includes(mini.detectorVersion))throw new Error('지원하는 mEJP 검출 방식을 선택하세요.');
    if(ejp.trigger<=0 || ejp.cutoffHz<=0) throw new Error('EJP trigger와 필터 주파수는 양수여야 합니다.');
    if(Math.abs(mini.end-mini.start-60)>0.00001) throw new Error('mEJP는 연속 60초 구간을 선택하세요. 끝 시간을 시작 시간 + 60으로 설정하세요.');
    if(mini.minAmplitude<=0 || mini.baselineAverageMs<=0 || mini.baselineLookbackMs<mini.baselineAverageMs || mini.localMaximumMs<=0 || mini.decaySearchMs<=0 || mini.minArea<0 || mini.decayFraction<=0 || mini.decayFraction>=1 || mini.minShapeScore<0 || mini.minShapeScore>1 || mini.peakRadiusMs<=0) throw new Error('mEJP 세부 설정의 범위가 올바르지 않습니다.');
    if(recording && (mini.start<recording.startTime || mini.end>recording.startTime+recording.duration+1e-6)) throw new Error(recording.continuity?.truncated?'시간 불연속 이전에 보존된 연속 구간을 mEJP 설정이 벗어납니다. 보존 구간 안에 연속 60초가 있어야 분석할 수 있습니다.':'mEJP 분석 구간이 기록 범위를 벗어납니다.');
    return {ejp,mini};
  }
  function setInputs(settings) {
    $('ejp-detection-mode').value=settings.ejp?.detectionMode===0?'0':'1';
    const map={baseline:'ejp-baseline',trigger:'ejp-trigger',cutoffHz:'ejp-cutoff'};
    for(const [key,id] of Object.entries(map)) if(Number.isFinite(settings.ejp?.[key])) $(id).value=settings.ejp[key];
    $('ejp-start').value=Number.isFinite(settings.ejp?.rangeStart)?settings.ejp.rangeStart:'';
    $('ejp-end').value=Number.isFinite(settings.ejp?.rangeEnd)?settings.ejp.rangeEnd:'';
    $('mini-detector').value=settings.mini?.detectorVersion===1?'1':'2';
    const mmap={start:'mini-start',end:'mini-end',minAmplitude:'mini-amplitude',baselineLookbackMs:'mini-lookback',baselineAverageMs:'mini-baseline-average',localMaximumMs:'mini-local',decaySearchMs:'mini-decay',decayFraction:'mini-fraction',minArea:'mini-area',minShapeScore:'mini-shape',peakRadiusMs:'mini-radius'};
    for(const [key,id] of Object.entries(mmap)) if(Number.isFinite(settings.mini?.[key])) $(id).value=settings.mini[key];
    updateDuration();
  }
  function updateDuration() {
    const duration=Number($('mini-end').value)-Number($('mini-start').value);
    $('duration-note').textContent=`분석 구간 ${fmt(duration,1)}초${Math.abs(duration-60)>.00001?' · 60초로 설정하세요':''}`;
    $('duration-note').classList.toggle('invalid',Math.abs(duration-60)>.00001);
  }
  function fingerprint(recording) {
    // Hash every point after a stable microvolt quantization, plus time metadata.
    let h=2166136261;
    const feed = n => { h^=n; h=Math.imul(h,16777619); };
    for(const v of recording.voltage) { const q=Math.round(v*1000000); feed(q); feed(q>>>16); }
    const signature=`${recording.voltage.length}|${recording.sampleRate}|${recording.startTime}|${recording.name}|${h>>>0}`;
    return signature;
  }
  function normalizeRecording(r) {
    if(!r || !r.voltage) throw new Error('기록 데이터가 없습니다.');
    r.voltage=r.voltage instanceof Float64Array?r.voltage:Float64Array.from(r.voltage);
    r.dt=r.dt || 1/r.sampleRate;
    r.startTime=Number.isFinite(r.startTime)?r.startTime:0;
    r.time=r.time?Float64Array.from(r.time):Float64Array.from({length:r.voltage.length},(_,i)=>r.startTime+i*r.dt);
    r.duration=r.duration || r.voltage.length*r.dt;
    r.warnings=r.warnings || [];
    if(r.isContinuous === false) throw new Error('주 기록에는 연속 기록 TXT 또는 ABF를 선택하세요. Events.abf는 추출된 이벤트 파형이라 전체 분석에 사용할 수 없습니다.');
    return r;
  }
  function installRecording(recording,reference=[],referenceName='') {
    S.recording=normalizeRecording(recording); S.reference=reference; S.referenceName=referenceName;
    S.voltageOffsets={mini:0,ejp:0};
    S.fingerprint=fingerprint(S.recording); S.dirty=false; S.unsaved=false; S.reviewComplete=false; S.undo=[]; S.audit=[]; S.ejp=null; S.mini=null; S.settings=null; S.autoMini=[]; S.autoEJP=[]; S.selectedId=null; S.selectedReference=null;
    S.baselineEstimate=null;S.baselineOrigin='automatic';$('ejp-detection-mode').value='1';$('ejp-start').value='';$('ejp-end').value='';$('mini-detector').value='2';
    estimateCurrentBaseline(false);
    $('recording-title').textContent=S.recording.name || '불러온 기록';
    $('file-info').textContent=`${S.recording.name}\n${S.recording.voltage.length.toLocaleString()} points · ${fmt(S.recording.sampleRate,0)} Hz · ${fmt(S.recording.duration,3)}초\n${continuityNote(S.recording)}`;
    $('file-info').style.whiteSpace='pre-line';
    clampView();renderAll();
  }
  function renderBaselineNote() {
    if($('ejp-detection-mode').value==='1'){
      $('ejp-baseline-note').textContent='검출선은 시간별 추적 baseline + Trigger Δ입니다. 고정 baseline 값은 파형 표시 기준으로 사용합니다. 방식 변경은 다시 분석할 때 적용됩니다.';
      return;
    }
    if(!S.recording){$('ejp-baseline-note').textContent='새 파일을 불러올 때마다 이 기록의 baseline을 자동으로 찾습니다.';return;}
    const current=Number($('ejp-baseline').value),estimate=S.baselineEstimate;
    if(estimate&&Math.abs(current-estimate.baseline)<1e-8&&S.baselineOrigin==='automatic'){
      $('ejp-baseline-note').textContent=`이 파일 자동 baseline ${fmt(current,2)} mV${estimate.confidence==='low'?' · 파형을 보고 확인하세요':''}. 직접 수정할 수 있습니다.`;
    }else $('ejp-baseline-note').textContent=S.baselineOrigin==='session'?'이 파일의 저장 세션 baseline을 사용합니다.':`이 파일에 지정한 baseline ${fmt(current,2)} mV를 사용합니다.`;
  }
  function estimateCurrentBaseline(announce=true) {
    if(!S.recording)return;
    const cutoff=Number($('ejp-cutoff').value),options={cutoffHz:cutoff,stimulusInterval:2};
    if($('ejp-start').value.trim()!==''&&$('ejp-end').value.trim()!==''){
      options.rangeStart=numeric('ejp-start');options.rangeEnd=numeric('ejp-end');
    }
    const filtered=Number.isFinite(cutoff)&&cutoff>0&&cutoff<S.recording.sampleRate/2?EphysAnalysis.gaussianFilter(S.recording.voltage,S.recording.sampleRate,cutoff):undefined;
    const estimate=EphysBaseline.estimate(S.recording,options,filtered);
    if(!Number.isFinite(estimate.baseline))throw new Error('이 기록에서 유효한 EJP baseline을 찾지 못했습니다.');
    S.baselineEstimate={...estimate,baseline:Math.round(estimate.baseline*100)/100};S.baselineOrigin='automatic';
    $('ejp-baseline').value=S.baselineEstimate.baseline;renderBaselineNote();saveCurrentRecord();
    if(announce)message(`이 파일의 baseline을 ${fmt(S.baselineEstimate.baseline,2)} mV로 지정했습니다. 적용하려면 설정으로 다시 분석하세요.`);
  }
  function confirmDiscard() { return !S.unsaved || window.confirm('저장하지 않은 이벤트 검토 변경이 있습니다. 변경을 초기화하고 계속할까요? 세션 저장으로 현재 상태를 보관할 수 있습니다.'); }
  function analyze() {
    try {
    const visible=settingsFromInputs(),settings={ejp:{...S.settings?.ejp,...visible.ejp},mini:{...S.settings?.mini,...visible.mini}};
    if(!Object.hasOwn(visible.ejp,'rangeStart')){delete settings.ejp.rangeStart;delete settings.ejp.rangeEnd;}
    const ejp=EphysAnalysis.analyzeEJP(S.recording,settings.ejp);
    const mini=EphysAnalysis.analyzeMini(S.recording,settings.mini);
    S.ejp=ejp; S.mini=mini; S.settings={ejp:{...ejp.settings},mini:{...mini.settings}}; S.autoEJP=copyEvents(ejp.events); S.autoMini=copyEvents(mini.events);
    S.dirty=false; S.unsaved=false; S.reviewComplete=false; S.undo=[]; S.audit=[]; S.selectedReference=null;
    S.selectedId=currentEvents()[0]?.id || null;
    S.viewStart=selectedEvent()?selectedEvent().time-S.viewWidth*.35:settings.mini.start;
    const entry=activeEntry();if(entry){entry.stage='ready';entry.error='';}saveCurrentRecord();
    clampView(); renderAll();renderBaselineNote();
    message(`분석 완료 · EJP 후보 ${ejp.events.length}개 중 ${accepted(ejp.events).length}개 채택, mEJP ${mini.events.length}개 후보. 파형을 확인하세요.`);
    }catch(err){markAnalysisFailure(err);throw err;}
  }
  function updateButtons() {
    const blocked=S.busy||B.importing,entry=activeEntry();
    const ready=!!(S.recording&&S.ejp&&S.mini)&&!blocked&&(!entry||entry.stage==='ready');
    $('save-session').disabled=!ready;
    $('save-workspace').disabled=blocked||!B.records.length;
    $('workspace-file').disabled=blocked;
    $('export-analysis-files').disabled=!S.recording||blocked;
    $('batch-analysis-files').disabled=!B.records.length||blocked;
    $('run-analysis').disabled=!S.recording||blocked;
    for(const id of [...DRAFT_IDS,'recording-file','session-file','tab-mini','tab-ejp','apply-baseline'])$(id).disabled=blocked;
    const adaptive=$('ejp-detection-mode').value==='1';
    $('ejp-baseline').disabled=blocked||adaptive;
    $('auto-ejp-baseline').disabled=!S.recording||blocked||adaptive;
    for (const [i, row] of Array.from($('recording-list').children).entries()) {
      row.children[0].disabled = blocked;
      row.children[1].children[0].disabled = blocked || B.records[i]?.stage !== 'ready';
    }
    $('add-at-time').disabled=!ready||S.mode!=='mini';
    $('undo').disabled=!ready||!S.undo.length;
    const selected=selectedEvent();
    $('toggle-selected').disabled=!ready||!selected;
    $('previous-event').disabled=blocked||!S.recording||S.viewStart<=S.recording.startTime;
    $('next-event').disabled=blocked||!S.recording||S.viewStart>=S.recording.startTime+S.recording.duration-S.viewWidth;
    for (const id of ['voltage-up','voltage-down']) $(id).disabled=blocked||!S.recording;
  }
  function renderMetrics() {
    if(!S.ejp||!S.mini) {for(const id of ['metric-ejp','metric-mini','metric-frequency','metric-quantal'])$(id).textContent='—';$('metric-ejp-count').textContent='30개 이벤트 평균';$('metric-mini-count').textContent='채택 이벤트의 진폭 평균';$('metric-frequency-note').textContent='채택 개수 / 60초';$('review-badge').textContent=S.recording?'분석 설정 확인':'기록 선택 대기';$('review-badge').classList.remove('dirty');return;}
    const duration=S.settings.mini.end-S.settings.mini.start;
    const m=EphysAnalysis.summarize(S.ejp.events,S.mini.events,duration);
    $('metric-ejp').textContent=fmt(m.ejp); $('metric-mini').textContent=fmt(m.mejp); $('metric-frequency').textContent=fmt(m.frequency); $('metric-quantal').textContent=fmt(m.quantalContent,3);
    $('metric-ejp-count').textContent=`${m.ejpCount} / 30개 채택${m.ejpCount!==30?' · 개수 확인':''}`;
    $('metric-mini-count').textContent=`${m.miniCount}개 채택 · ${S.mini.events.length-m.miniCount}개 제외`;
    $('metric-frequency-note').textContent=`${m.miniCount}개 / ${fmt(duration,0)}초`;
    renderReviewBadge();
  }
  function renderReviewBadge() {
    const badge = $('review-badge');
    badge.textContent = S.reviewComplete ? '검토 완료' : S.dirty ? '수동 검토 변경 있음' : '자동 검출 · 검토 전';
    badge.classList.toggle('dirty', S.dirty && !S.reviewComplete);
  }
  function renderEventList() {
    const events=currentEvents().slice().sort((a,b)=>a.time-b.time); const filter=$('event-filter').value;
    const visible=events.filter(e=>filter==='all'||(filter==='accepted'?e.accepted!==false:e.accepted===false));
    const body=$('event-rows'); body.replaceChildren();
    for(const e of visible) {
      const tr=document.createElement('tr'); tr.dataset.eventId=String(e.id); tr.classList.toggle('selected',String(e.id)===String(S.selectedId)); tr.classList.toggle('excluded',e.accepted===false); tr.classList.toggle('manual',e.source==='manual');
      const tdCheck=document.createElement('td'), check=document.createElement('input'); check.type='checkbox'; check.checked=e.accepted!==false; check.disabled=S.busy||B.importing; check.setAttribute('aria-label',`${fmt(e.time,4)}초 이벤트 채택`); check.addEventListener('click',ev=>ev.stopPropagation()); check.addEventListener('change',()=>toggleEvent(e.id,check.checked)); tdCheck.append(check);
      const tdTime=document.createElement('td'); tdTime.textContent=fmt(e.time,4);
      const tdAmp=document.createElement('td'); tdAmp.textContent=fmt(e.amplitude,3);
      tr.append(tdCheck,tdTime,tdAmp); tr.addEventListener('click',()=>selectEvent(e.id)); body.append(tr);
    }
    if(!visible.length) { const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=3;td.className='empty-row';td.textContent=S.recording?'표시할 이벤트가 없습니다.':'분석 후 이벤트가 표시됩니다.';tr.append(td);body.append(tr); }
    $('event-list-title').textContent=S.mode==='mini'?'mEJP 이벤트':'EJP 이벤트';
    $('event-count').textContent=`전체 ${events.length}개 · 채택 ${accepted(events).length}개 · 표시 ${visible.length}개`;
  }
  function renderSelected() {
    const e=selectedEvent();
    const item=e;
    $('selected-label').textContent=e?`${S.mode==='mini'?'mEJP':'EJP'} · ${e.source==='manual'?'수동 추가':'자동 검출'}${e.reviewed?' · 수정됨':''}`:'이벤트를 선택하세요';
    $('selected-time').textContent=item?`${fmt(item.time,4)} s`:'—';
    $('selected-amplitude').textContent=item?`${fmt(item.amplitude,4)} mV`:'—';
    $('selected-baseline').textContent=item?`${fmt(item.baseline,4)} mV`:'—';
    $('selected-peak').textContent=item?`${fmt(peakValue(e),4)} mV`:'—';
    $('toggle-selected').textContent=e?.accepted===false?'다시 채택':'제외';
    $('baseline-editor').hidden=!e;
    if(e) $('baseline-value').value=Number.isFinite(e.baseline)?e.baseline.toFixed(6):'';
    const visibleFlags = (e?.flags || []).filter(f => f !== 'below-minimum-amplitude');
    const flags=visibleFlags.length?`확인: ${visibleFlags.map(f=>flagLabels[f]||f).join(', ')}. `:'';
    const measurement=S.mode==='ejp'&&e?(e.baselineOverridden?'이 EJP의 baseline을 직접 지정했습니다. ':Number.isFinite(e.onsetTime)?`상승 시작 ${fmt(e.onsetTime,4)} s · 노란 구간의 전압으로 이 EJP 진폭을 계산합니다. `:S.settings?.ejp.amplitudeMode===0?'이전 세션의 공통 baseline 계산입니다. 재분석하면 이벤트별로 측정합니다. ':'이 EJP의 개별 baseline을 확인하세요. '):'';
    $('selected-note').textContent=measurement+flags+'← → 표시 구간 이동 · Space 채택/제외 · Z 되돌리기';
    updateButtons();
  }
  function renderWarnings() {
    const list=[...(S.recording?.warnings||[]),...(S.ejp?.warnings||[]),...(S.mini?.warnings||[])].map(w=>typeof w==='string'?w:JSON.stringify(w));
    if(S.settings?.ejp.detectionMode===0&&S.baselineOrigin==='automatic'&&S.baselineEstimate&&S.settings.ejp.baseline===S.baselineEstimate.baseline)list.push(...S.baselineEstimate.warnings);
    if(S.settings?.ejp.amplitudeMode===0)list.push('이전 세션의 EJP 공통 baseline 계산 결과를 보존했습니다. 다시 분석하면 이벤트별 상승 시작 전압으로 진폭을 계산합니다.');
    if(S.ejp&&accepted(S.ejp.events).length!==30) list.push(`채택된 EJP는 ${accepted(S.ejp.events).length}개입니다. 기대한 30개와 다르므로 파형과 설정을 확인하세요.`);
    $('warnings-card').hidden=!list.length; $('warnings').replaceChildren();for(const w of [...new Set(list)]) { const li=document.createElement('li');li.textContent=w;$('warnings').append(li); }
  }
  function renderAll() {renderMetrics();renderEventList();renderSelected();renderWarnings();drawPlots();renderRecordingList();updateButtons();}
  function pushUndo(action,eventId) {
    // Each edit changes one event. Store its previous value once, even in a large batch.
    const previous = action === 'manual_add' ? null : currentEvents().find(e => String(e.id) === String(eventId));
    S.undo.push({previous:previous ? {...previous} : null, selectedId:S.selectedId,
      mode:S.mode, dirty:S.dirty, auditLength:S.audit.length});
    if(S.undo.length>100) S.undo.shift();
    S.audit.push({timestamp:new Date().toISOString(),action,eventId:String(eventId||''),mode:S.mode});S.dirty=true;S.unsaved=true;
  }
  function undo() {
    if(S.busy||B.importing)return;
    const prior=S.undo.pop();if(!prior)return;
    const events = S[prior.mode].events;
    const change = S.audit[prior.auditLength];
    const index = events.findIndex(e => String(e.id) === change.eventId);
    if (prior.previous) events[index] = prior.previous;
    else events.splice(index, 1);
    S.selectedId=prior.selectedId;S.dirty=prior.dirty;S.unsaved=true;S.audit.length=prior.auditLength;S.selectedReference=null; setMode(prior.mode,false);renderAll();message('마지막 검토 변경을 되돌렸습니다.');
  }
  function toggleEvent(id,value) {if(S.busy||B.importing)return;const e=currentEvents().find(e=>String(e.id)===String(id));if(!e)return;
    if(value&&(!Number.isFinite(e.amplitude)||e.amplitude<=0)){renderEventList();message('양의 진폭을 측정할 수 있도록 이 이벤트의 baseline을 먼저 수정하세요.');return;}pushUndo(value?'accept':'exclude',e.id);e.accepted=value;e.reviewed=true;S.selectedId=e.id;S.selectedReference=null;renderAll();}
  function selectEvent(id, {recenter = true} = {}) {
    if (S.busy || B.importing) return;
    S.selectedId = id;
    S.selectedReference = null;
    const e = selectedEvent();
    if (e) {
      if (recenter) {
        S.viewStart = e.time - S.viewWidth * .35;
        clampView();
      }
      $('manual-time').value = e.time.toFixed(4);
    }
    renderEventList();
    renderSelected();
    drawPlots();
  }
  function moveView(direction) {
    if (!S.recording || S.busy || B.importing) return;
    S.viewStart += direction * S.viewWidth;
    clampView();
    drawPlots();
    updateButtons();
  }
  function voltageStep() {return S.mode === 'mini' ? .5 : 5;}
  function moveVoltageView(direction) {
    if (!S.recording || S.busy || B.importing) return;
    S.voltageOffsets[S.mode] += direction * voltageStep();
    drawPlots();
  }
  function setMode(mode, render = true) {
    S.mode = mode;
    $('tab-mini').classList.toggle('active', mode === 'mini');
    $('tab-ejp').classList.toggle('active', mode === 'ejp');
    $('tab-mini').setAttribute('aria-selected', String(mode === 'mini'));
    $('tab-ejp').setAttribute('aria-selected', String(mode === 'ejp'));
    $('plot-mode-label').textContent = mode === 'mini'
      ? 'mEJP · 필터 전 원본 · 5 mV · peak 클릭으로 추가'
      : 'EJP · Gaussian 필터 후 · 40 mV';
    $('voltage-step').textContent = `${voltageStep()} mV씩`;
    for (const [id, direction] of [['voltage-up','위로'], ['voltage-down','아래로']]) {
      const label = `Y축 범위를 ${direction} ${voltageStep()} mV 이동`;
      $(id).setAttribute('aria-label', label);
      $(id).title = label;
    }
    if (render) {
      S.selectedId = currentEvents()[0]?.id || null;
      S.selectedReference = null;
      const event = selectedEvent();
      if (event) S.viewStart = event.time - S.viewWidth * .35;
      clampView();
      renderAll();
    }
  }
  function addMini(time, {recenter = true} = {}) {
    if(S.busy||B.importing)return;
    if(!S.mini || !Number.isFinite(time)) throw new Error('추가할 이벤트의 시간을 입력하세요.');
    if(time<S.settings.mini.start||time>=S.settings.mini.end) throw new Error('추가할 위치는 선택한 mEJP 분석 구간 안에 있어야 합니다.');
    const e=EphysAnalysis.measureMini(S.recording,time,{...S.settings.mini,snapMs:5});
    if(!Number.isFinite(e.peak)||!Number.isFinite(e.baseline)||!Number.isFinite(e.amplitude)||e.amplitude<=0) throw new Error('이 위치에서는 양의 진폭을 가진 mEJP를 측정할 수 없습니다. 실제 peak 위치를 다시 선택하세요.');
    if(e.time<S.settings.mini.start||e.time>=S.settings.mini.end) throw new Error('가까운 peak가 mEJP 분석 구간 밖에 있습니다.');
    const duplicate=S.mini.events.find(x=>Math.abs(x.time-e.time)<Math.max(S.recording.dt*1.01,.001));
    if(duplicate) {selectEvent(duplicate.id, {recenter});message('이 위치에 이미 이벤트가 있습니다. 제외된 이벤트는 다시 채택할 수 있습니다.');return;}
    pushUndo('manual_add',e.id);e.source='manual';e.accepted=true;e.reviewed=true;e.id=`manual-${eventIndex(e)}-${Date.now()}`;S.mini.events.push(e);S.mini.events.sort((a,b)=>a.time-b.time);S.selectedId=e.id;S.selectedReference=null;S.audit[S.audit.length-1].eventId=e.id;S.audit[S.audit.length-1].time=e.time;
    if (recenter) {
      S.viewStart = e.time - S.viewWidth * .35;
      clampView();
    }
    renderAll();message(`${fmt(e.time,4)}초의 mEJP를 수동으로 추가했습니다.`);
  }
  function applyBaseline(value) {
    if(S.busy||B.importing)return;
    const e=selectedEvent();if(!e)return;
    const baseline=value ?? numeric('baseline-value'),peak=peakValue(e);
    if(!Number.isFinite(baseline)||!Number.isFinite(peak)||baseline>=peak) throw new Error('Positive-going 이벤트의 baseline은 peak보다 작아야 합니다.');
    const measured=S.mode==='mini'?EphysAnalysis.measureMini(S.recording,e.time,{...S.settings.mini,snapMs:0,baselineOverride:baseline}):EphysAnalysis.measureEJP(S.recording,e,S.settings.ejp,{filtered:S.ejp.filtered,baselineOverride:baseline});
    if(!Number.isFinite(measured.amplitude)||measured.amplitude<=0)throw new Error('수정한 baseline으로 양의 진폭을 측정할 수 없습니다.');
    pushUndo('baseline_change',e.id);S.audit[S.audit.length-1].before=e.baseline;S.audit[S.audit.length-1].after=baseline;
    const retained={id:e.id,source:e.source,accepted:e.accepted,reviewed:true,baselineOverridden:true};Object.assign(e,measured,retained);
    renderAll();message('Baseline을 수정하고 진폭·평균·빈도를 갱신했습니다. 채택 여부는 유지됩니다.');
  }
  function clampView() {
    if(!S.recording)return;
    const begin=S.recording.startTime,end=begin+S.recording.duration;
    S.viewWidth=Math.min(S.viewWidth,S.recording.duration);S.viewStart=Math.max(begin,Math.min(end-S.viewWidth,S.viewStart));$('view-start').value=S.viewStart.toFixed(4);
  }
  const plotGeometry={};
  // A drag previews one voltage. Only a valid release changes review data.
  let baselineDrag = null;
  let suppressWaveformClick = false;
  function canvasContext(id) {const canvas=$(id),rect=canvas.getBoundingClientRect(),ratio=window.devicePixelRatio||1;const w=Math.max(100,rect.width),h=Math.max(50,rect.height);if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);}const ctx=canvas.getContext('2d');ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,w,h);return{canvas,ctx,w,h};}
  function rangeIndices(start,end) {return [Math.max(0,Math.floor((start-S.recording.startTime)*S.recording.sampleRate)),Math.min(S.recording.voltage.length-1,Math.ceil((end-S.recording.startTime)*S.recording.sampleRate))];}
  function trace(ctx,data,first,last,x,y,pixelWidth,color) {
    ctx.strokeStyle=color;ctx.lineWidth=1;ctx.beginPath();
    const count=last-first+1,bins=Math.max(1,Math.floor(pixelWidth));
    if(count<=bins*2) {for(let i=first;i<=last;i++){const px=x(S.recording.startTime+i*S.recording.dt),py=y(data[i]);if(i===first)ctx.moveTo(px,py);else ctx.lineTo(px,py);}}
    else {let previous=null;for(let k=0;k<bins;k++){const begin=first+Math.floor(k*count/bins),end=Math.min(last+1,first+Math.floor((k+1)*count/bins));let lo=Infinity,hi=-Infinity;for(let j=begin;j<end;j++){const v=data[j];if(v<lo)lo=v;if(v>hi)hi=v;}if(!Number.isFinite(lo))continue;const px=x(S.recording.startTime+(begin+(end-begin)/2)*S.recording.dt);if(previous!==null){ctx.moveTo(previous.x,previous.y);ctx.lineTo(px,y(data[begin]));}ctx.moveTo(px,y(lo));ctx.lineTo(px,y(hi));previous={x:px,y:y(data[Math.max(begin,end-1)])};}}
    ctx.stroke();
  }
  function drawWaveform() {
    const {ctx,w,h}=canvasContext('waveform');if(!S.recording)return;
    const left=60,right=14,top=20,bottom=34,start=S.viewStart,end=start+S.viewWidth,data=S.mode==='ejp'?(S.ejp?.filtered||S.recording.voltage):S.recording.voltage;
    const [first,last]=rangeIndices(start,end);
    const selected=selectedEvent();
    const baseline = S.settings?.ejp.baseline ?? S.baselineEstimate?.baseline ?? S.recording.voltage[0];
    const voltageSpan = S.mode === 'mini' ? 5 : 40;
    const lo = baseline - voltageSpan * .2 + S.voltageOffsets[S.mode];
    const hi = lo + voltageSpan;
    const pw=w-left-right,ph=h-top-bottom,x=t=>left+(t-start)/(end-start)*pw,y=v=>top+(hi-v)/(hi-lo)*ph;
    plotGeometry.waveform={left,right,top,bottom,w,h,start,end,x,y,voltsPerPixel:voltageSpan/ph};
    const preview = baselineDrag?.moved && baselineDrag.event === selected;
    const lineValue = preview ? baselineDrag.value : selected?.baseline;
    const lineY = y(lineValue);
    const visibleSelection = selected && selected.time >= start && selected.time <= end;
    const draggable = visibleSelection && S.mode === 'mini' && lineY >= top && lineY <= h-bottom;
    const invalid = preview && lineValue >= peakValue(selected);
    if (draggable) plotGeometry.waveform.baselineY = lineY;
    ctx.font='11px Segoe UI, Malgun Gothic, sans-serif';ctx.textAlign='right';ctx.textBaseline='middle';
    for(let i=0;i<=4;i++){const value=lo+(hi-lo)*i/4,py=y(value);ctx.strokeStyle='#edf1f5';ctx.beginPath();ctx.moveTo(left,py);ctx.lineTo(w-right,py);ctx.stroke();ctx.fillStyle='#8796a5';ctx.fillText(value.toFixed(2),left-8,py);}
    ctx.textAlign='center';ctx.textBaseline='top';for(let i=0;i<=4;i++){const t=start+(end-start)*i/4,px=x(t);ctx.strokeStyle='#edf1f5';ctx.beginPath();ctx.moveTo(px,top);ctx.lineTo(px,h-bottom);ctx.stroke();ctx.fillStyle='#8796a5';ctx.fillText(t.toFixed(S.viewWidth<.5?4:3),px,h-bottom+8);}
    ctx.textAlign='left';ctx.fillText('mV',8,4);ctx.textAlign='right';ctx.fillText('s',w-3,h-bottom+8);
    ctx.save();ctx.beginPath();ctx.rect(left,top,pw,ph);ctx.clip();
    trace(ctx,data,first,last,x,y,pw,'#294a63');
    const removal = S.mode === 'ejp' ? S.ejp?.electrodeRemoval : null;
    const detectionLast = removal ? Math.min(last, removal.index-1) : last;
    if (S.mode === 'ejp' && S.settings && first <= detectionLast) {
      const trigger = S.settings.ejp.trigger;
      const baselineTrace = S.ejp?.baselineTrace;
      const lineEnd = detectionLast < last ? x(removal.time) : w-right;
      let detection = S.settings.ejp.baseline + trigger;
      ctx.setLineDash([5,4]);
      ctx.strokeStyle = '#94abae';
      if (baselineTrace) {
        trace(ctx, baselineTrace, first, detectionLast, x, value => y(value + trigger), lineEnd-left, '#94abae');
        detection = baselineTrace[detectionLast] + trigger;
      } else {
        ctx.beginPath();
        ctx.moveTo(left,y(detection));
        ctx.lineTo(lineEnd,y(detection));
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.fillStyle = '#718e94';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      if (lineEnd-left>70 && y(detection)>top+14 && y(detection)<h-bottom) {
        ctx.fillText(baselineTrace?'추적 검출선':'고정 검출선',lineEnd-5,y(detection)-3);
      }
    }
    if (visibleSelection) {
      ctx.setLineDash([4,3]);
      ctx.strokeStyle=invalid?'#bd4855':preview?'#b07d00':'#b1a369';
      ctx.lineWidth=preview?2:1;
      ctx.beginPath();ctx.moveTo(left,lineY);ctx.lineTo(w-right,lineY);ctx.stroke();
      ctx.setLineDash([]);ctx.lineWidth=1;
      if (!preview && Number.isFinite(selected.baselineStartIndex) && Number.isFinite(selected.baselineEndIndex) && !selected.baselineOverridden) {
        ctx.fillStyle='rgba(213,180,82,.17)';
        const bs=S.recording.startTime+selected.baselineStartIndex*S.recording.dt,be=S.recording.startTime+selected.baselineEndIndex*S.recording.dt;
        ctx.fillRect(x(bs),top,x(be)-x(bs),ph);
      }
    }
    if(S.mode==='ejp'&&Number.isFinite(selected?.onsetTime)&&selected.onsetTime>=start&&selected.onsetTime<=end){const px=x(selected.onsetTime);ctx.setLineDash([3,3]);ctx.strokeStyle='#458ac0';ctx.beginPath();ctx.moveTo(px,top);ctx.lineTo(px,h-bottom);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#3275a9';ctx.textAlign='left';ctx.textBaseline='top';ctx.fillText('상승 시작',Math.min(px+4,w-right-55),top+4);}
    for(const e of currentEvents()) {if(e.time<start||e.time>end)continue;const px=x(e.time),py=y(S.mode==='ejp'?data[eventIndex(e)]:peakValue(e));ctx.fillStyle=e.accepted===false?'#bd4855':'#087f88';ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=1.4;if(e.accepted===false){ctx.beginPath();ctx.moveTo(px-4,py-5);ctx.lineTo(px+4,py+3);ctx.moveTo(px-4,py+3);ctx.lineTo(px+4,py-5);ctx.stroke();}else{ctx.beginPath();ctx.arc(px,py-2,String(e.id)===String(S.selectedId)?5:3.1,0,Math.PI*2);ctx.fill();}if(String(e.id)===String(S.selectedId)){ctx.strokeStyle='#59b6ba';ctx.beginPath();ctx.arc(px,py-2,8,0,Math.PI*2);ctx.stroke();}}
    ctx.restore();
    if (draggable) {
      ctx.fillStyle=invalid?'#bd4855':'#906c07';
      ctx.font='bold 15px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillText('↕',w-right/2,lineY);
      if (preview) {
        ctx.textAlign='right';ctx.font='12px sans-serif';
        ctx.fillText(invalid?'Baseline을 peak 아래로 이동하세요':
          `Baseline ${fmt(lineValue,4)} mV · 진폭 ${fmt(peakValue(selected)-lineValue,4)} mV`,w-right,top/2,w-left-right);
      }
    }
  }
  function drawOverview() {
    const {ctx,w,h}=canvasContext('overview');if(!S.recording)return;
    const data=S.recording.voltage,start=S.recording.startTime,end=start+S.recording.duration;let lo=Infinity,hi=-Infinity;for(const v of data){if(v<lo)lo=v;if(v>hi)hi=v;}const span=hi-lo||1;lo-=span*.05;hi+=span*.05;
    const left=5,right=5,top=4,bottom=19,pw=w-left-right,ph=h-top-bottom,x=t=>left+(t-start)/(end-start)*pw,y=v=>top+(hi-v)/(hi-lo)*ph;
    plotGeometry.overview={left,right,w,start,end};
    if(S.settings){ctx.fillStyle='#edf4f7';ctx.fillRect(x(S.settings.mini.start),top,x(S.settings.mini.end)-x(S.settings.mini.start),ph);}
    trace(ctx,data,0,data.length-1,x,y,pw,'#7893a8');
    const vx=x(S.viewStart),vw=Math.max(3,x(S.viewStart+S.viewWidth)-vx);ctx.fillStyle='rgba(8,127,136,.12)';ctx.strokeStyle='#29939a';ctx.fillRect(vx,top,vw,ph);ctx.strokeRect(vx,top,vw,ph);
    ctx.font='10px Segoe UI, Malgun Gothic, sans-serif';ctx.fillStyle='#8a9aa9';ctx.textBaseline='top';for(let i=0;i<=4;i++){const t=start+(end-start)*i/4;ctx.textAlign=i===0?'left':i===4?'right':'center';ctx.fillText(`${fmt(t,1)} s`,x(t),h-14);}
  }
  function drawPlots() {
    // A new selection, view or recording invalidates the drag coordinates.
    if (baselineDrag) cancelBaselineDrag(false);
    $('empty-plot').hidden = !!S.recording;
    $('view-range').textContent = S.recording
      ? `${fmt(S.viewStart,3)}–${fmt(S.viewStart+S.viewWidth,3)} s`
      : '표시 구간';
    drawOverview();
    drawWaveform();
    $('baseline-hint').hidden = !S.recording || !Number.isFinite(plotGeometry.waveform?.baselineY);
    updateButtons();
  }
  function clickTime(event,id) {const g=plotGeometry[id];if(!g)return null;const rect=$(id).getBoundingClientRect(),px=event.clientX-rect.left;return g.start+Math.max(0,Math.min(1,(px-g.left)/(g.w-g.left-g.right)))*(g.end-g.start);}
  function canReviewWaveform() {
    const entry = activeEntry();
    return !!(S.recording && S.mini && S.ejp && !S.busy && !B.importing && (!entry || entry.stage === 'ready'));
  }
  function baselineHit(event) {
    const g = plotGeometry.waveform;
    if (!Number.isFinite(g?.baselineY) || S.mode !== 'mini' || !canReviewWaveform()) return false;
    const rect = $('waveform').getBoundingClientRect();
    const x = event.clientX - rect.left;
    return x >= g.left && x <= g.w && Math.abs(event.clientY - rect.top - g.baselineY) <= (event.pointerType === 'touch' ? 12 : 6);
  }
  function startBaselineDrag(event) {
    if (event.button !== 0 || !event.isPrimary || baselineDrag) return;
    suppressWaveformClick = false;
    if (!baselineHit(event)) return;
    const selected = selectedEvent();
    if (!selected) return;
    const canvas = $('waveform');
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = 'ns-resize';
    baselineDrag = {id:event.pointerId, event:selected, startX:event.clientX, startY:event.clientY, geometry:plotGeometry.waveform,
      value:selected.baseline, moved:false};
  }
  function moveBaselineDrag(event) {
    const drag = baselineDrag;
    if (!drag) {
      $('waveform').style.cursor = baselineHit(event) ? 'ns-resize' : '';
      return;
    }
    if (event.pointerId !== drag.id) return;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(event.clientX-drag.startX, dy) < 3) return;
    drag.moved = true;
    const g = drag.geometry;
    const y = Math.max(g.top, Math.min(g.h-g.bottom, g.baselineY + dy));
    drag.value = drag.event.baseline - (y-g.baselineY)*g.voltsPerPixel;
    drawWaveform();
  }
  function cancelBaselineDrag(redraw = true) {
    if (!baselineDrag) return;
    const canvas = $('waveform');
    const {id} = baselineDrag;
    baselineDrag = null;
    suppressWaveformClick = true;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    canvas.style.cursor = '';
    if (redraw) drawWaveform();
  }
  function finishBaselineDrag(event) {
    const drag = baselineDrag;
    if (!drag || event.pointerId !== drag.id) return;
    moveBaselineDrag(event);
    cancelBaselineDrag(false);
    // A tap still goes through the regular marker selection / click-to-add path.
    if (!drag.moved) { suppressWaveformClick = false; return; }
    if (S.mode !== 'mini' || selectedEvent() !== drag.event || !canReviewWaveform() || drag.value === drag.event.baseline) {
      drawWaveform();
      return;
    }
    try {
      clearError();
      applyBaseline(drag.value);
    } catch (err) {
      drawWaveform();
      error(err);
    }
  }
  function handleWaveformClick(event) {
    if (suppressWaveformClick || baselineDrag || !canReviewWaveform()) return;
    const geometry = plotGeometry.waveform;
    if (!geometry) return;
    const rect = $('waveform').getBoundingClientRect();
    const clickX = event.clientX - rect.left;
    const clickY = event.clientY - rect.top;
    if (clickX < geometry.left || clickX > geometry.w - geometry.right
        || clickY < geometry.top || clickY > geometry.h - geometry.bottom) return;

    const time = clickTime(event, 'waveform');
    $('manual-time').value = time.toFixed(4);
    let nearest = null;
    let nearestDistance = S.mode === 'mini' ? 10 : S.viewWidth * .1;
    for (const candidate of currentEvents()) {
      if (candidate.time < geometry.start || candidate.time > geometry.end) continue;
      // Match the visible marker in CSS pixels so nearby missed peaks remain clickable.
      const distance = S.mode === 'mini'
        ? Math.hypot(geometry.x(candidate.time) - clickX,
            geometry.y(peakValue(candidate)) - 2 - clickY)
        : Math.abs(candidate.time - time);
      if (distance < nearestDistance) {
        nearest = candidate;
        nearestDistance = distance;
      }
    }
    try {
      clearError();
      if (nearest) {
        S.selectedId = nearest.id;
        S.selectedReference = null;
        renderEventList();
        renderSelected();
        drawPlots();
      } else if (S.mode === 'mini') {
        addMini(time, {recenter:false});
      }
    } catch (err) {
      error(err);
    }
  }
  function download(name,content,type) {const blob=content instanceof Blob?content:new Blob([content],{type:type||'application/octet-stream'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
  function outputStem(recording,name) {return safeOutputStem(name||recording?.name)+(recording?.continuity?.truncated?'_prefix':'');}
  const stem=()=>outputStem(S.recording);
  function csvCell(value) {let s=value===null||value===undefined?'':String(value);if(/^[=+@]/.test(s)||(/^-/.test(s)&&!Number.isFinite(Number(s))))s="'"+s;return /[",\r\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}
  function csv(rows) {return '\ufeff'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n');}
  function batchSummaryCSV(records) {
    const rows=[['Recording','EJP (mV)','mEJP (mV)','mEJP freq (Hz)','EJP/mEJP (Quantal content)','EJP count','mEJP count','mEJP start (s)','mEJP end (s)','mEJP duration (s)','EJP detection baseline (mV)','EJP trigger delta (mV)','EJP Gaussian cutoff (Hz)','mEJP minimum amplitude (mV)','Review changed','Source fingerprint','Settings JSON','Status','Error','Input time unit']];
    for(const entry of records){
      const state=entry.state,settings=state?.settings,valid=entry.stage==='ready'&&state?.ejp&&state?.mini&&settings;
      const metrics=valid?EphysAnalysis.summarize(state.ejp.events,state.mini.events,settings.mini.end-settings.mini.start):{};
      const sourceTimeUnit=state?.recording?.timeUnit||(/^ABF/i.test(state?.recording?.sourceFormat||'')?'ABF metadata':entry.importTimeUnit);
      rows.push([entry.name,metrics.ejp,metrics.mejp,metrics.frequency,metrics.quantalContent,metrics.ejpCount,metrics.miniCount,settings?.mini.start,settings?.mini.end,settings?settings.mini.end-settings.mini.start:null,settings?.ejp.detectionMode===1?'':settings?.ejp.baseline,settings?.ejp.trigger,settings?.ejp.cutoffHz,settings?.mini.minAmplitude,!!state?.dirty,state?.fingerprint,settings?JSON.stringify(settings):'',entry.stage,entry.error||'',sourceTimeUnit]);
    }
    return csv(rows);
  }
  function miniTimeAmplitudeCSV(events) {
    return csv([['Time (ms)','Amplitude (mV)'],...accepted(events).slice().sort((a,b)=>a.time-b.time).map(e=>[Number((e.time*1000).toFixed(9)),e.amplitude])]);
  }
  function eventABFForState(state) {
    if(!state?.recording||!state.ejp?.filtered||!state.settings)throw new Error('EJP 분석 결과가 없습니다. 설정을 확인하고 다시 분석하세요.');
    return EphysIO.writeEventABF(state.recording,state.ejp.filtered,state.ejp.events,{
      cutoffHz:state.settings.ejp.cutoffHz, endExclusiveIndex:state.ejp.electrodeRemoval?.index
    });
  }
  function safeOutputStem(name) {
    let base=String(name||'recording').replace(/\.[^.]+$/,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[ .]+$/,'')||'recording';
    if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base))base='_'+base;
    return base;
  }
  function localDate(date = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;
  }
  async function exportAnalysisBundle(all=false) {
    if(S.busy||B.importing||!(all?B.records.length:S.recording))return;
    saveCurrentRecord();
    const records=all?B.records.map(entry=>({name:entry.name,state:entry.state,stage:entry.stage,error:entry.error,importTimeUnit:entry.importTimeUnit})):[{name:S.recording.name,state:S,stage:activeEntry()?.stage||(S.ejp&&S.mini?'ready':'analysis-failed'),error:activeEntry()?.error||''}];
    const baseName=all?'EPANA-analysis-all':`${outputStem(S.recording)}_analysis`;
    const archiveName=`${baseName}_${localDate()}.zip`;
    return busy('원본 ABF·EJP 이벤트·mEJP 결과를 묶고 있습니다…',async()=>{
      const entries=[],used=new Set(),rows=[['Recording','Output','File','Status','Count','Details']];
      let saved=0,missing=0;
      for(let i=0;i<records.length;i++){
        const item=records[i],state=item.state,base=EphysZip.uniqueName(outputStem(state?.recording,item.name)+'.abf',used).slice(0,-4);
        const outputPath=(group,suffix)=>(all?group:base)+'/'+base+suffix;
        const ready=item.stage==='ready'&&state?.ejp&&state?.mini&&state?.settings;
        message(`분석 파일 ${i+1} / ${records.length} · ${item.name}`);await new Promise(resolve=>setTimeout(resolve,0));
        const write=(kind,group,suffix,create,count)=>{
          try{const name=outputPath(group,suffix),data=create();entries.push({name,data});rows.push([item.name,kind,name,'saved',count,continuityNote(state?.recording)]);saved++;}
          catch(err){rows.push([item.name,kind,'','unavailable',count,err?.message||String(err)]);missing++;}
        };
        write('Raw ABF','원본 ABF','.abf',()=>{if(!state?.recording)throw new Error(item.error||'원본 기록을 읽지 못했습니다.');return EphysIO.writeABF(state.recording);},state?.recording?.voltage.length);
        let eventOutput;
        write('EJP events ABF','EJP Event ABF','_EJP_Events.abf',()=>{
          if(!ready)throw new Error(item.error||'유효한 분석 결과가 없습니다.');
          eventOutput=eventABFForState(state);return eventOutput.buffer;
        },ready?accepted(state.ejp.events).length:'');
        write('mEJP time/amplitude','mEJP CSV','_mEJP.csv',()=>{if(!ready)throw new Error(item.error||'유효한 분석 결과가 없습니다.');return miniTimeAmplitudeCSV(state.mini.events);},ready?accepted(state.mini.events).length:'');
        if(eventOutput)entries.push({name:outputPath('JSON','_EJP_mapping.json'),data:JSON.stringify({recording:item.name,settings:state.settings.ejp,electrodeRemoval:state.ejp.electrodeRemoval,...eventOutput.metadata,sweeps:eventOutput.sweeps},null,2)});
        if(ready)entries.push({name:outputPath('JSON','_analysis_info.json'),data:JSON.stringify({recording:item.name,engineVersion:EphysAnalysis.VERSION,sourceContinuity:state.recording.continuity||null,settings:state.settings,electrodeRemoval:state.ejp.electrodeRemoval,summary:EphysAnalysis.summarize(state.ejp.events,state.mini.events,state.settings.mini.end-state.settings.mini.start),reviewChanged:state.dirty,sourceFingerprint:state.fingerprint,warnings:[...(state.recording.warnings||[]),...(state.ejp.warnings||[]),...(state.mini.warnings||[])]},null,2)});
      }
      if(all)entries.push({name:'전체 기록 요약.csv',data:batchSummaryCSV(records)});
      entries.push({name:'manifest.csv',data:csv(rows)});
      const layout=all?'유형별 폴더: 원본 ABF / EJP Event ABF / mEJP CSV / JSON\r\n전체 기록 요약.csv: 각 기록의 현재 채택 결과, 적용 설정, 검토 여부와 실패 사유.\r\n':'샘플별 폴더\r\n';
      entries.push({name:'README.txt',data:'EPANA v1.3.0 분석 파일 묶음\r\n\r\n'+layout+'동일한 이름은 번호를 붙여 구분하며 모든 출력에 같은 샘플 이름을 사용합니다.\r\n시간 불연속이 있으면 첫 연속 구간만 사용하며 파일명에 _prefix를 붙입니다. 제외된 구간은 manifest와 sourceContinuity에 남습니다.\r\n*.abf: 필터 전 원본 전압(보존된 연속 구간)\r\n*_EJP_Events.abf: 현재 채택한 EJP만, 시간순의 개별 파형(sweep). EJP 분석에 사용한 필터 후 신호. 각 파형의 시작 전압을 빼서 0 mV에 정렬합니다.\r\n*_mEJP.csv: 현재 채택한 mEJP만. Time (ms)는 원본 recording의 peak 시간이며 60초 구간 시작에서 0으로 다시 세지 않습니다. Amplitude (mV)는 현재 검토 결과의 peak-baseline입니다.\r\n*_EJP_mapping.json: 파형별 원본 위치, 0 정렬 offset과 분석 baseline 정보.\r\n*_analysis_info.json: 적용된 설정, 평균·빈도, 검토 여부와 경고.\r\n\r\nABF는 int16 변환에 따른 작은 양자화 오차가 있습니다. EJP 파형은 같은 길이로 저장되며 짧은 구간은 실제 원본 데이터로 연장합니다. 원본에 없는 값을 만들어 채우지 않습니다.\r\n전극 제거가 감지되면 해당 시점부터 EJP 검출과 Event ABF에서 제외합니다. 원본 ABF와 mEJP는 유지됩니다. 추정 시점(초)은 analysis_info.json의 electrodeRemoval.time에 기록됩니다.\r\nEJP 진폭은 각 이벤트의 상승 시작 전 baseline으로 계산합니다. 이전 세션은 저장된 측정 방식을 유지하므로 analysis_info의 amplitudeMode도 확인하세요. 0 정렬된 ABF의 최대값만으로 계산하면 분석 결과와 다를 수 있으므로 mapping의 baseline도 함께 사용하세요.\r\nEJP 0개 또는 분석 실패 시 해당 출력은 생략되고 manifest.csv에 사유를 남깁니다. mEJP 0개는 헤더만 있는 CSV입니다.\r\n새 분석에서 검출용 baseline이 −50 mV 이상인 EJP는 검출에서 제외합니다. EJP 검출선은 선택한 방식의 baseline+Trigger Δ입니다. 기본 추적 방식은 시간별 baseline을 사용합니다. 추가 threshold 통과나 꼬리 부분 재통과가 후보로 포함될 수 있으므로 EJP 개수·파형을 검토하세요.\r\n'});
      download(archiveName,EphysZip.pack(entries),'application/zip');
      message(`분석 파일 ZIP 저장 · 주요 출력 ${saved}개, 생성 불가 ${missing}개. ${all?'유형별 폴더·전체 기록 요약.csv':'샘플 폴더'}와 manifest.csv를 확인하세요.`);
    });
  }
  function sessionData(state) {
    const r = state.recording;
    return {
      format:'epana-review-session', version:1, engineVersion:EphysAnalysis.VERSION, savedAt:new Date().toISOString(),
      recording:{name:r.name, fingerprint:state.fingerprint, points:r.voltage.length,
        sampleRate:r.sampleRate, startTime:r.startTime, continuity:r.continuity || null},
      settings:state.settings, electrodeRemoval:state.ejp.electrodeRemoval,
      events:{ejp:state.ejp.events, mini:state.mini.events},
      automatic:{ejp:state.autoEJP, mini:state.autoMini},
      reference:{name:state.referenceName, events:state.reference},
      audit:state.audit, reviewChanged:state.dirty, reviewComplete:state.reviewComplete
    };
  }
  function saveSession() {
    download(`${stem()}_review.json`, JSON.stringify(sessionData(S),null,2),'application/json;charset=utf-8');
    S.unsaved=false;
    saveCurrentRecord();
    renderRecordingList();
    message('선택한 기록의 검토 세션을 저장합니다. 다시 열 때 같은 원본 TXT가 필요합니다.');
  }
  function validateSessionEvents(events,type,analysisResult,recording,priorLimit=false) {
    if(!Array.isArray(events)||events.length>200000)throw new Error('세션 이벤트 목록이 올바르지 않습니다.');
    const validEnd=type==='ejp'&&analysisResult.electrodeRemoval ? analysisResult.electrodeRemoval.index : recording.voltage.length;
    const ids=new Set();const allowed=['id','time','index','peakIndex','peak','baseline','amplitude','baselineStartIndex','baselineEndIndex','baselineIndex','riseMs','riseStartIndex','decayMs','decayIndex','decaySearchEndIndex','area','noise','drop','shapeScore','riseCoherence','riseSNR','riseContrast','manualOverride','accepted','source','flags','reviewed','baselineOverridden','amplitudeSource','filteredPeak','filteredPeakIndex','detectionTime','detectionPeakTime','startTime','endTime','startIndex','endIndex','triggerTime','durationMs','traceStartIndex','traceEndIndex','detectionBaseline','baselineMethod','onsetIndex','onsetTime','baselineStartTime','baselineEndTime','baselineNoise','baselineSlope'];
    return events.map(e=>{
      if(!e||!['string','number'].includes(typeof e.id)||!String(e.id).trim()||typeof e.accepted!=='boolean'||!Number.isFinite(e.time)||!Number.isFinite(e.amplitude)||(e.amplitude<=0&&(type!=='ejp'||e.accepted))||!Number.isFinite(e.baseline)||!Number.isFinite(e.peak)||e.time<recording.startTime||e.time>=recording.startTime+recording.duration||ids.has(String(e.id)))throw new Error('세션의 이벤트 값 또는 위치가 올바르지 않습니다.');
      for(const key of ['detectionBaseline','onsetTime','baselineStartTime','baselineEndTime','baselineNoise','baselineSlope'])if(e[key]!=null&&!Number.isFinite(e[key]))throw new Error('세션의 EJP 개별 baseline 정보가 올바르지 않습니다.');
      if(type==='mini'&&(e.time<analysisResult.settings.start||e.time>=analysisResult.settings.end))throw new Error('세션 mEJP 이벤트가 지정 분석 구간 밖에 있습니다.');
      for(const key of allowed.filter(k=>k==='index'||k.endsWith('Index')))if(e[key]!==undefined&&e[key]!==null){const endExclusive=key==='baselineEndIndex'||key==='traceEndIndex';if(!Number.isInteger(e[key])||e[key]<0||e[key]>validEnd-(endExclusive?0:1))throw new Error('세션의 이벤트 표본 위치가 올바르지 않습니다.');}
      if(!Number.isInteger(e.peakIndex)||Math.abs(e.time-(recording.startTime+e.peakIndex*recording.dt))>recording.dt*.001)throw new Error('세션의 peak 시간과 표본 위치가 서로 일치하지 않습니다.');
      if(type==='ejp'&&analysisResult.settings.rejectHighDetectionBaseline===1){
        const detectionBaseline=analysisResult.baselineTrace?.[e.peakIndex]??analysisResult.settings.baseline;
        if(!Number.isFinite(e.detectionBaseline)||Math.abs(e.detectionBaseline-detectionBaseline)>1e-6||
          (!priorLimit && EphysAnalysis.exceedsEJPBaselineLimit(detectionBaseline,analysisResult.settings)))
          throw new Error('세션의 EJP 검출용 baseline이 분석 결과와 일치하지 않습니다.');
      }
      if(Math.abs(e.peak-e.baseline-e.amplitude)>1e-5)throw new Error('세션의 peak, baseline, 진폭 값이 서로 일치하지 않습니다.');
      const actualPeak=(type==='ejp'?analysisResult.filtered:recording.voltage)[e.peakIndex];if(Math.abs(actualPeak-e.peak)>1e-5)throw new Error('세션의 peak 전압과 원본 파형이 일치하지 않습니다.');
      ids.add(String(e.id));
      // v1.2.1–2 included high-baseline candidates in both event arrays.
      if (priorLimit && type === 'ejp' && EphysAnalysis.exceedsEJPBaselineLimit(
          analysisResult.baselineTrace?.[e.peakIndex] ?? analysisResult.settings.baseline, analysisResult.settings)) return null;
      const out={};for(const key of allowed)if(Object.prototype.hasOwnProperty.call(e,key))out[key]=e[key];out.id=String(e.id);out.flags=Array.isArray(e.flags)?e.flags.filter(x=>typeof x==='string'):[];if(Array.isArray(e.rejectionReasons))out.rejectionReasons=e.rejectionReasons.filter(x=>typeof x==='string');return out;
    }).filter(Boolean);
  }
  // No form or live review mutations while validating a single session or a batch.
  function stageReview(session, recording, sourceFingerprint) {
    if(!['ephys-review-session','epana-review-session'].includes(session.format)||session.version!==1)throw new Error('지원하는 EPANA 검토 세션 파일이 아닙니다.');
    const legacy=session.engineVersion==='1.0.0';
    const priorEngine=['1.0.0','1.2.0','1.3.0'].includes(session.engineVersion);
    const fixedDetectionSession=priorEngine||session.engineVersion==='epana-1.0.0';
    const beforeRemovalDetection=fixedDetectionSession||session.engineVersion==='epana-1.1.0';
    const beforeBaselineLimit=beforeRemovalDetection||session.engineVersion==='epana-1.2.0';
    const priorLimit = ['epana-1.2.1','epana-1.2.2'].includes(session.engineVersion);
    if(!beforeBaselineLimit&&!priorLimit&&session.engineVersion!==EphysAnalysis.VERSION)throw new Error('지원하지 않는 세션 분석 버전입니다. 이 세션을 만든 프로그램 버전으로 여세요.');
    if(session.recording?.fingerprint!==sourceFingerprint||session.recording.points!==recording.voltage.length||session.recording.sampleRate!==recording.sampleRate)throw new Error('세션의 원본 기록과 현재 파일이 일치하지 않습니다. 세션을 저장할 때 사용한 같은 파일을 선택하세요.');
    if(!session.settings?.ejp||!session.settings?.mini)throw new Error('세션에 분석 설정이 없습니다.');
    const newMiniKeys=['detectorVersion','minRiseCoherence','minRiseSNR','minRiseContrast'];
    for(const [kind,defaults] of [['ejp',EphysAnalysis.EJP_DEFAULTS],['mini',EphysAnalysis.MINI_DEFAULTS]])for(const key of Object.keys(defaults)){
      if(legacy&&kind==='mini'&&newMiniKeys.includes(key))continue;
      if(priorEngine&&kind==='ejp'&&key==='amplitudeMode')continue;
      if(fixedDetectionSession&&kind==='ejp'&&key==='detectionMode')continue;
      if(beforeRemovalDetection&&kind==='ejp'&&key==='excludeElectrodeRemoval')continue;
      if(beforeBaselineLimit&&kind==='ejp'&&key==='rejectHighDetectionBaseline')continue;
      if(!Number.isFinite(session.settings[kind][key]))throw new Error('세션의 전체 분석 설정이 누락되었거나 올바르지 않습니다.');
    }
    if(legacy)session.settings.mini={...EphysAnalysis.MINI_DEFAULTS,...session.settings.mini,detectorVersion:1};
    if(priorEngine)session.settings.ejp={...session.settings.ejp,amplitudeMode:0};
    if(fixedDetectionSession)session.settings.ejp={...session.settings.ejp,detectionMode:0};
    if(beforeRemovalDetection)session.settings.ejp={...session.settings.ejp,excludeElectrodeRemoval:0};
    if (beforeBaselineLimit) session.settings.ejp.rejectHighDetectionBaseline=0;
    const settings = validateSettings(session.settings.ejp, session.settings.mini, recording);
    const ejp = EphysAnalysis.analyzeEJP(recording,settings.ejp);
    const mini = EphysAnalysis.analyzeMini(recording,settings.mini);
    ejp.events = validateSessionEvents(session.events?.ejp,'ejp',ejp,recording,priorLimit);
    mini.events = validateSessionEvents(session.events?.mini,'mini',mini,recording);
    const autoEJP = validateSessionEvents(session.automatic?.ejp,'ejp',ejp,recording,priorLimit);
    const autoMini = validateSessionEvents(session.automatic?.mini,'mini',mini,recording);
    if(!session.reference||typeof session.reference.name!=='string'||!Array.isArray(session.reference.events)||session.reference.events.length>200000)throw new Error('세션의 수동 참조 정보가 올바르지 않습니다.');
    const referenceIds=new Set();
    const reference=session.reference.events.map(e=>{
      if(!e||!['string','number'].includes(typeof e.id)||!String(e.id).trim()||referenceIds.has(String(e.id))||!Number.isFinite(e.time)||!Number.isFinite(e.amplitude)||e.amplitude<0||!Number.isFinite(e.baseline)||(e.accepted!==undefined&&typeof e.accepted!=='boolean'))throw new Error('세션의 수동 참조 이벤트가 올바르지 않습니다.');
      referenceIds.add(String(e.id));return {id:String(e.id),time:e.time,amplitude:e.amplitude,baseline:e.baseline,accepted:e.accepted!==false,source:'reference'};
    });
    if(!Array.isArray(session.audit)||session.audit.length>200000)throw new Error('세션의 검토 이력이 올바르지 않습니다.');
    const audit=session.audit.map(entry=>{
      if(!entry||typeof entry.timestamp!=='string'||!Number.isFinite(Date.parse(entry.timestamp))||typeof entry.action!=='string'||!entry.action||typeof entry.eventId!=='string'||!['mini','ejp'].includes(entry.mode))throw new Error('세션의 검토 이력 항목이 올바르지 않습니다.');
      const out={timestamp:entry.timestamp,action:entry.action,eventId:entry.eventId,mode:entry.mode};
      for(const key of ['before','after','time'])if(entry[key]!==undefined){if(!Number.isFinite(entry[key]))throw new Error('세션의 검토 이력 값이 올바르지 않습니다.');out[key]=entry[key];}
      return out;
    });
    if(typeof session.reviewChanged!=='boolean')throw new Error('세션의 검토 상태가 올바르지 않습니다.');
    if (session.reviewComplete !== undefined && typeof session.reviewComplete !== 'boolean')
      throw new Error('세션의 검토 완료 표시가 올바르지 않습니다.');
    return {
      settings:{ejp:{...ejp.settings},mini:{...mini.settings}}, ejp, mini, autoEJP, autoMini,
      reference, referenceName:session.reference.name, audit, dirty:session.reviewChanged,
      reviewComplete:!!session.reviewComplete, unsaved:false, undo:[], selectedReference:null,
      baselineEstimate:null, baselineOrigin:'session'
    };
  }
  async function loadSession(file) {
    if (!S.recording) throw new Error('먼저 세션과 함께 사용할 원본 TXT 기록을 불러오세요.');
    const restored = stageReview(JSON.parse(await file.text()), S.recording, S.fingerprint);
    if (!confirmDiscard()) return;
    Object.assign(S, restored);
    S.selectedId = currentEvents()[0]?.id || null;
    setInputs(S.settings);
    const entry=activeEntry();
    if (entry) { entry.stage='ready'; entry.error=''; }
    saveCurrentRecord();
    renderAll();
    renderBaselineNote();
    message('원본 일치를 확인하고 검토 세션과 저장된 설정을 복원했습니다.');
  }
  // Numbered paths keep duplicate original filenames independent and preserve list order.
  const WORKSPACE_INDEX = 'EPANA-workspace.json';
  function workspacePaths(index, name) {
    const id = String(index + 1).padStart(4, '0');
    return {source:`TXT/${id}_${safeOutputStem(name)}.txt`, review:`reviews/${id}.json`};
  }
  async function saveWorkspace() {
    if (!B.records.length) return;
    saveCurrentRecord();
    const index = {
      format:'epana-review-workspace', version:1, savedAt:new Date().toISOString(),
      active:B.records.indexOf(activeEntry()), records:[]
    };
    const files = [];
    for (const [i, entry] of B.records.entries()) {
      const {state, name, source, stage, error} = entry;
      if (!source && stage !== 'parse-failed') throw new Error(`${name} 원본 TXT를 찾을 수 없습니다.`);
      const paths = workspacePaths(i, name);
      index.records.push({name, stage, error, source:source ? paths.source : null});
      if (source) files.push({name:paths.source, data:source});
      const {mode, selectedId, viewStart, viewWidth, voltageOffsets, undo, baselineOrigin, baselineEstimate} = state;
      const review = {
        session:state.ejp && state.mini ? sessionData(state) : null, draft:entry.draft,
        mode, selectedId, viewStart, viewWidth, voltageOffsets, undo, baselineOrigin, baselineEstimate
      };
      files.push({name:paths.review, data:JSON.stringify(review)});
    }
    files.push({name:WORKSPACE_INDEX, data:JSON.stringify(index,null,2)});
    const zip = await EphysZip.packBlob(files);
    download(`EPANA-review-all_${localDate()}.zip`, zip, 'application/zip');
    for (const entry of B.records) entry.state.unsaved=false;
    S.unsaved=false;
    message(`전체 검토 세션 ${index.records.length}개 다운로드를 시작했습니다. 닫기 전에 ZIP 저장을 확인하세요.`);
  }
  function checkWorkspace(ok) {
    if (!ok) throw new Error('전체 검토 세션의 파일 정보 또는 검토 상태가 올바르지 않습니다.');
  }
  function restoreUndo(state, history) {
    checkWorkspace(Array.isArray(history) && history.length <= 100 && history.length <= state.audit.length);
    // Validate the undo chain in reverse without changing any restored events.
    const ids = {mini:new Set(state.mini?.events.map(e=>e.id)), ejp:new Set(state.ejp?.events.map(e=>e.id))};
    const undo = [];
    for (let i=history.length-1; i>=0; i--) {
      const {mode, selectedId, previous, dirty, auditLength} = history[i];
      checkWorkspace(auditLength === state.audit.length - history.length + i && typeof dirty === 'boolean');
      const edit = state.audit[auditLength];
      checkWorkspace(mode === edit.mode && ids[mode].has(edit.eventId));
      let prior = null;
      if (edit.action === 'manual_add') {
        checkWorkspace(mode === 'mini' && previous === null);
        ids.mini.delete(edit.eventId);
      } else {
        checkWorkspace(['accept','exclude','baseline_change'].includes(edit.action));
        [prior] = validateSessionEvents([previous], mode, state[mode], state.recording);
        checkWorkspace(prior.id === edit.eventId);
      }
      checkWorkspace(selectedId === null || ids[mode].has(String(selectedId)));
      undo.push({mode, selectedId, previous:prior, dirty, auditLength});
    }
    return undo.reverse();
  }
  async function stageWorkspaceEntry(zip, item, i) {
    const {name, stage, error} = item;
    checkWorkspace(typeof name === 'string' && name && typeof error === 'string' &&
      ['ready','analysis-failed','parse-failed'].includes(stage));
    const paths = workspacePaths(i, name);
    checkWorkspace(item.source === paths.source || (stage === 'parse-failed' && item.source === null));
    // Detach from the input ZIP so later saves still work if it is moved or overwritten.
    const original = item.source ? await zip.read(paths.source) : null;
    const source = original ? new Blob([await original.arrayBuffer()]) : null;
    const review = JSON.parse(await (await zip.read(paths.review)).text());
    const state = emptyState();
    if (stage !== 'parse-failed') {
      state.recording = normalizeRecording(EphysIO.parseText(await source.text(), {name,timeUnit:'s'}));
      state.fingerprint = fingerprint(state.recording);
    }
    if (review.session) {
      checkWorkspace(!!state.recording);
      Object.assign(state, stageReview(review.session, state.recording, state.fingerprint));
    } else checkWorkspace(stage !== 'ready');
    const {mode,selectedId,viewStart,viewWidth,voltageOffsets,baselineOrigin,baselineEstimate} = review;
    checkWorkspace(['mini','ejp'].includes(mode) && (selectedId === null ||
      state[mode]?.events.some(e => e.id === String(selectedId))));
    checkWorkspace(Number.isFinite(viewStart) && Number.isFinite(viewWidth) && viewWidth > 0 &&
      Number.isFinite(voltageOffsets?.mini) && Number.isFinite(voltageOffsets?.ejp));
    if (state.recording) {
      const r = state.recording;
      checkWorkspace(viewStart >= r.startTime && viewStart + viewWidth <= r.startTime + r.duration + 1e-6);
    }
    checkWorkspace(['automatic','manual','session'].includes(baselineOrigin) && (baselineEstimate === null ||
      (Number.isFinite(baselineEstimate?.baseline) && Array.isArray(baselineEstimate.warnings) &&
        baselineEstimate.warnings.every(w=>typeof w==='string'))));
    const draft = {};
    for (const key of DRAFT_IDS) {
      checkWorkspace(typeof review.draft?.[key] === 'string');
      draft[key] = review.draft[key];
    }
    draft['view-width'] = String(viewWidth);
    draft['view-start'] = viewStart.toFixed(4);
    Object.assign(state,{mode,selectedId,viewStart,viewWidth,voltageOffsets,baselineOrigin,baselineEstimate});
    state.undo = restoreUndo(state,review.undo);
    return {id:`record-${i+1}`,name,stage,error,source,state,draft,sourceKind:'file',importTimeUnit:'s'};
  }
  async function loadWorkspace(file) {
    const zip = await EphysZip.openBlob(file);
    if (!zip.names.includes(WORKSPACE_INDEX))
      throw new Error('전체 검토 세션 저장으로 만든 ZIP을 선택하세요. 분석 파일 ZIP은 복원할 수 없습니다.');
    const index = JSON.parse(await (await zip.read(WORKSPACE_INDEX)).text());
    checkWorkspace(index.format === 'epana-review-workspace' && index.version === 1 &&
      Array.isArray(index.records) && index.records.length > 0 &&
      Number.isInteger(index.active) && index.active >= 0 && index.active < index.records.length);
    if (B.records.length && !window.confirm('현재 목록을 불러올 세션으로 교체합니다. 저장하지 않은 검토 내용은 사라집니다. 계속할까요?')) {
      message('전체 검토 세션 불러오기를 취소했습니다.');
      return;
    }
    const records = [];
    for (const [i,item] of index.records.entries()) {
      message(`검토 세션 복원 중 · ${i+1} / ${index.records.length} · ${item.name}`);
      await new Promise(resolve => setTimeout(resolve,0));
      try {
        records.push(await stageWorkspaceEntry(zip,item,i));
      } catch (err) {
        throw new Error(`${item.name} 복원 실패 · ${err.message}`);
      }
    }
    // Replace the active batch only after every source and review has passed validation.
    B.records = records;
    B.nextId = records.length + 1;
    const active = records[index.active];
    switchRecording(active.id, {internal:true,saveCurrent:false});
    $('recording-list').querySelector?.('.recording-item.active')?.scrollIntoView({block:'nearest'});
    $('batch-progress').hidden = true;
    message(`전체 검토 세션 ${records.length}개 복원 · ${active.name}`);
  }

  $('recording-file').addEventListener('change',ev=>{const files=Array.from(ev.target.files||[]);ev.target.value='';if(!files.length||S.busy||B.importing)return;busy(`${files.length}개 기록을 차례로 분석하고 있습니다…`,()=>importFiles(files));});
  $('run-analysis').addEventListener('click',()=>{if(!S.recording||!confirmDiscard())return;busy('설정에 따라 이벤트를 다시 분석하고 있습니다…',analyze);});
  $('auto-ejp-baseline').addEventListener('click',()=>{if(S.recording&&!S.busy&&!B.importing)busy('이 파일의 EJP baseline을 찾고 있습니다…',()=>estimateCurrentBaseline());});
  $('ejp-baseline').addEventListener('input',()=>{S.baselineOrigin='manual';renderBaselineNote();});
  $('ejp-detection-mode').addEventListener('change',()=>{renderBaselineNote();updateButtons();});
  $('session-file').addEventListener('change',ev=>{const file=ev.target.files[0];if(file)busy('검토 세션을 확인하고 있습니다…',()=>loadSession(file));ev.target.value='';});
  $('mini-start').addEventListener('change',()=>{const start=Number($('mini-start').value);if(Number.isFinite(start))$('mini-end').value=start+60;updateDuration();});$('mini-end').addEventListener('input',updateDuration);
  $('tab-mini').addEventListener('click',()=>{if(!S.busy&&!B.importing)setMode('mini');});$('tab-ejp').addEventListener('click',()=>{if(!S.busy&&!B.importing)setMode('ejp');});
  $('previous-event').addEventListener('click',()=>moveView(-1));$('next-event').addEventListener('click',()=>moveView(1));$('undo').addEventListener('click',undo);
  $('voltage-up').addEventListener('click',()=>moveVoltageView(1));$('voltage-down').addEventListener('click',()=>moveVoltageView(-1));
  $('toggle-selected').addEventListener('click',()=>{const e=selectedEvent();if(e)toggleEvent(e.id,e.accepted===false);});
  $('apply-baseline').addEventListener('click',()=>{try{clearError();applyBaseline();}catch(err){error(err);}});
  $('event-filter').addEventListener('change',renderEventList);
  $('view-start').addEventListener('change',()=>{S.viewStart=Number($('view-start').value)||0;clampView();drawPlots();});
  $('view-width').addEventListener('change', () => {
    const center = S.viewStart + S.viewWidth / 2;
    const event = selectedEvent();
    const selectedVisible = event && event.time >= S.viewStart && event.time <= S.viewStart + S.viewWidth;
    S.viewWidth = Number($('view-width').value);
    S.viewStart = selectedVisible ? event.time - S.viewWidth * .35 : center - S.viewWidth / 2;
    clampView();
    drawPlots();
  });
  $('add-at-time').addEventListener('click',()=>{try{clearError();addMini(numeric('manual-time'));}catch(err){error(err);}});
  $('waveform').addEventListener('pointerdown', startBaselineDrag);
  $('waveform').addEventListener('pointermove', moveBaselineDrag);
  $('waveform').addEventListener('pointerup', finishBaselineDrag);
  for (const type of ['pointercancel','lostpointercapture']) {
    $('waveform').addEventListener(type, ev => { if (baselineDrag?.id === ev.pointerId) cancelBaselineDrag(); });
  }
  window.addEventListener('blur', () => cancelBaselineDrag());
  $('waveform').addEventListener('click', handleWaveformClick);
  $('overview').addEventListener('click',ev=>{if(!S.recording||S.busy||B.importing)return;const time=clickTime(ev,'overview');S.viewStart=time-S.viewWidth/2;clampView();drawPlots();});
  $('waveform').addEventListener('wheel',ev=>{if(!S.recording||S.busy||B.importing)return;ev.preventDefault();const center=clickTime(ev,'waveform');if(ev.ctrlKey||ev.metaKey){S.viewWidth=Math.max(.05,Math.min(30,S.viewWidth*(ev.deltaY>0?1.25:.8)));S.viewStart=center-S.viewWidth/2;let option=[...$('view-width').options].find(o=>o.value===String(S.viewWidth));if(!option){option=document.createElement('option');option.value=String(S.viewWidth);option.textContent=`${fmt(S.viewWidth*1000,0)} ms`;$('view-width').append(option);}$('view-width').value=String(S.viewWidth);}else S.viewStart+=Math.sign(ev.deltaY||ev.deltaX)*S.viewWidth*.2;clampView();drawPlots();},{passive:false});
  $('waveform').tabIndex=0;$('waveform').title='mEJP peak 클릭으로 추가 · 표식 클릭으로 선택 · 노란 점선을 위아래로 끌어 baseline 수정 · 휠로 시간 이동 · Ctrl+휠로 확대/축소';
  $('save-workspace').addEventListener('click', () => busy('원본 TXT와 검토 세션을 묶고 있습니다…',saveWorkspace));
  $('workspace-file').addEventListener('change', ev => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (file) busy('전체 검토 세션을 확인하고 있습니다…', () => loadWorkspace(file));
  });
  $('save-session').addEventListener('click',saveSession);
  $('export-analysis-files').addEventListener('click',()=>exportAnalysisBundle(false));
  $('batch-analysis-files').addEventListener('click',()=>exportAnalysisBundle(true));
  window.addEventListener('resize',()=>requestAnimationFrame(drawPlots));
  document.addEventListener('keydown', ev => {
    if (baselineDrag && ev.key === 'Escape') { cancelBaselineDrag(); return; }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName) || ev.target.isContentEditable
        || !S.recording || S.busy || B.importing) return;
    const direction = {ArrowLeft:-1, ArrowRight:1}[ev.key];
    const navigationButton = ev.target.id === 'previous-event' || ev.target.id === 'next-event';
    if (ev.target.tagName === 'BUTTON' && (!navigationButton || !direction)) return;
    if (direction) {
      ev.preventDefault();
      moveView(direction);
    } else if (ev.code === 'Space') {
      ev.preventDefault();
      const event = selectedEvent();
      if (event) toggleEvent(event.id, event.accepted === false);
    } else if (ev.key.toLowerCase() === 'z' && !ev.altKey) {
      ev.preventDefault();
      undo();
    }
  });
  window.addEventListener('beforeunload',ev=>{if(S.unsaved||B.records.some(entry=>entry.id!==B.currentId&&entry.state?.unsaved)){ev.preventDefault();ev.returnValue='';}});
  updateDuration();drawPlots();renderRecordingList();updateButtons();
})();
