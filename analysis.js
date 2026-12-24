/* Ephys Review analysis engine, dependency-free and shared by browser and Node.
 * All times in the public API are seconds unless a field ends in Ms.
 * Voltage and amplitudes are mV. No reference/manual labels enter detection.
 *
 * EJP: symmetric normalized Gaussian FIR, sigma=sqrt(log(2))*fs/(2*pi*fc),
 * radius=ceil(3.5*sigma): 17 coefficients for fs=2000, fc=120 Hz. This is
 * a documented numerical approximation of Clampfit, not its proprietary binary.
 * Positive threshold crossings use a time-varying median baseline by default.
 * detectionMode=0 preserves the configured fixed detection baseline.
 * New EJP amplitudes use an individual pre-rise baseline; amplitudeMode=0
 * preserves the historical global-baseline measurement for saved sessions.
 *
 * mEJP: raw-data maxima + fixed baseline measurement + an independent morphology
 * screen. Baseline is the mean of [peak-25 ms, peak-21 ms) by default, matching
 * the supplied MiniAnalysis setup. Close/compound events may need manual baseline
 * correction. The morphology score is correlation with a family of double-
 * exponential shapes after removing constant/linear background. It affects only
 * candidate selection; every reported peak, baseline, amplitude is measured from
 * the unfiltered input. This is NOT a claim to reproduce MiniAnalysis's detector.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.EphysAnalysis = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const VERSION = 'epana-1.3.0';
  const MINI_DEFAULTS = Object.freeze({
    start: 3, end: 63, minAmplitude: 0.25,
    baselineLookbackMs: 25, baselineAverageMs: 4,
    localMaximumMs: 120, decaySearchMs: 12, decayFraction: 0.37,
    minArea: 2, peakRadiusMs: 15, minShapeScore: 0.75,
    shapeBeforeMs: 25, shapeAfterMs: 60, snapMs: 5,
    minRiseMs: 1, maxRiseMs: 25,
    detectorVersion: 2, minRiseCoherence: 0.35, minRiseSNR: 6, minRiseContrast: 0.4,
  });
  const EJP_DEFAULTS = Object.freeze({
    baseline: -67.06, trigger: 5, cutoffHz: 120,
    expectedCount: 30, stimulusInterval: 2,
    pretriggerMs: 100, posttriggerMs: 600,
    amplitudeMode: 1, detectionMode: 1, excludeElectrodeRemoval: 1, rejectHighDetectionBaseline: 1,
  });
  function finite(v, name) {
    if (!Number.isFinite(v)) throw new Error(name + ' must be a finite number.');
    return v;
  }
  function positive(v, name, allowZero) {
    finite(v, name);
    if (allowZero ? v < 0 : v <= 0) throw new Error(name + (allowZero ? ' must be >= 0.' : ' must be > 0.'));
    return v;
  }
  function recordingInfo(recording) {
    if (!recording || !recording.voltage || recording.voltage.length < 2) throw new Error('At least two voltage samples are required.');
    if (recording.isContinuous === false) throw new Error('Load the continuous recording for analysis, not an extracted Events ABF.');
    const y = recording.voltage;
    const fs = positive(recording.sampleRate || 1 / recording.dt, 'Sampling rate');
    const dt = 1 / fs;
    const t0 = Number.isFinite(recording.startTime) ? recording.startTime : recording.time && recording.time.length ? recording.time[0] : 0;
    finite(t0, 'Start time');
    return { y, fs, dt, t0, n: y.length, end: t0 + y.length * dt };
  }
  function mean(values) {
    if (!values.length) return null;
    let total = 0;
    for (const v of values) total += v;
    return total / values.length;
  }
  function median(values) {
    if (!values.length) return 0;
    const a = Array.from(values).sort((a, b) => a - b), m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function gaussianKernel(sampleRate, cutoffHz) {
    positive(sampleRate, 'Sampling rate'); positive(cutoffHz, 'Filter cutoff');
    if (cutoffHz >= sampleRate / 2) throw new Error('Filter cutoff must be below the Nyquist frequency.');
    const sigmaSamples = Math.sqrt(Math.log(2)) * sampleRate / (2 * Math.PI * cutoffHz);
    const radius = Math.max(1, Math.ceil(3.5 * sigmaSamples));
    if (radius > 50000) throw new Error('Filter cutoff is too low for this recording.');
    const coefficients = new Float64Array(2 * radius + 1);
    let sum = 0;
    for (let j = -radius; j <= radius; j++) { const v = Math.exp(-j * j / (2 * sigmaSamples * sigmaSamples)); coefficients[j + radius] = v; sum += v; }
    for (let j = 0; j < coefficients.length; j++) coefficients[j] /= sum;
    return { coefficients, radius, sigmaSamples, cutoffHz, sampleRate, type: 'Gaussian normalized symmetric FIR' };
  }
  function gaussianFilter(values, sampleRate, cutoffHz, boundary = values.length) {
    const kernel = gaussianKernel(sampleRate, cutoffHz), { coefficients: w, radius } = kernel;
    const n = values.length, filtered = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(values[i])) throw new Error('The recording contains non-finite voltage values.');
      // Treat the last valid sample as an endpoint so the symmetric kernel
      // cannot smear the withdrawal back into an otherwise valid EJP sweep.
      const right = i < boundary ? boundary - 1 : n - 1;
      let v = 0;
      for (let j = -radius; j <= radius; j++) v += values[clamp(i + j, 0, right)] * w[j + radius];
      filtered[i] = v;
    }
    return filtered;
  }
  function exceedsEJPBaselineLimit(detectionBaseline, settings) {
    // Filtering a constant -50 mV can round to either side of -50 mV.
    // Apply roundoff tolerance only to the computed, tracked baseline.
    const tolerance = settings.detectionMode === 1 ? 1e-10 : 0;
    return settings.rejectHighDetectionBaseline === 1 && detectionBaseline >= -50 - tolerance;
  }
  function measureEJP(recording, event, options, extra) {
    const info = recordingInfo(recording), {y, fs, dt, t0, n} = info;
    const settings = Object.assign({}, EJP_DEFAULTS, options || {});
    extra = extra || {};
    if (settings.amplitudeMode !== 0 && settings.amplitudeMode !== 1) throw new Error('Unsupported EJP amplitude mode.');
    if (!event || !Number.isInteger(event.peakIndex) || event.peakIndex < 0 || event.peakIndex >= n) throw new Error('EJP peak index is outside the recording.');
    const filtered = extra.filtered || gaussianFilter(y, fs, settings.cutoffHz);
    if (filtered.length !== n) throw new Error('EJP filtered signal length does not match the recording.');
    const peakIndex = event.peakIndex, peak = finite(filtered[peakIndex], 'EJP peak');
    const flags = (event.flags || []).filter(f => !/^ejp-(onset|baseline|overlap|nonpositive)/.test(f) && f !== 'manual-baseline' && f !== 'ejp-high-detection-baseline');
    const detectionBaseline = settings.detectionMode === 1 && Number.isFinite(event.detectionBaseline)
      ? event.detectionBaseline : finite(settings.baseline, 'EJP detection baseline');
    const out = {...event, peak, filteredPeak:peak, amplitudeSource:'filtered', detectionBaseline, flags,
      onsetIndex:null, onsetTime:null, baselineStartIndex:null, baselineEndIndex:null,
      baselineStartTime:null, baselineEndTime:null, baselineNoise:null, baselineSlope:null};
    if (exceedsEJPBaselineLimit(detectionBaseline, settings)) {
      out.accepted = false;
      flags.push('ejp-high-detection-baseline');
    }
    if (Object.prototype.hasOwnProperty.call(extra, 'baselineOverride')) {
      out.baseline = finite(extra.baselineOverride, 'EJP manual baseline');
      out.amplitude = peak - out.baseline; out.baselineMethod = 'manual'; out.flags.push('manual-baseline');
      if (out.amplitude <= 0) throw new Error('EJP baseline must be below the event peak.');
      return out;
    }
    if (settings.amplitudeMode === 0) {
      out.baseline = settings.baseline; out.amplitude = peak - settings.baseline; out.baselineMethod = 'legacy-global';
      return out;
    }
    if(peakIndex===0)throw new Error('A local EJP baseline requires samples before the peak.');
    // Find the last sustained rising limb that leads into this peak. The search
    // is relative to the peak, but the baseline window follows the detected
    // onset, not a fixed peak offset and not the global detection threshold.
    const search = Math.max(1,Math.round(.15*fs)), left = Math.max(0,peakIndex-search);
    const slopeRadius = Math.max(1,Math.round(.001*fs));
    for(let i=Math.max(0,left-slopeRadius);i<=Math.min(n-1,peakIndex+slopeRadius);i++){
      finite(filtered[i],'EJP filtered context');finite(y[i],'EJP raw context');
    }
    const slope = new Float64Array(peakIndex-left+1);
    for(let i=left;i<=peakIndex;i++) {
      const a=Math.max(0,i-slopeRadius),b=Math.min(n-1,i+slopeRadius);
      slope[i-left]=(filtered[b]-filtered[a])/((b-a)*dt*1000);
    }
    // Quiet-block slope variability estimates local noise without treating a
    // steady baseline drift or a smooth preceding decay as noise amplitude.
    const block=Math.max(3,Math.round(.008*fs)), blockNoise=[];
    for(let a=0;a+block<=slope.length;a+=block) {
      const values=Array.from(slope.subarray(a,a+block)), center=median(values);
      blockNoise.push(1.4826*median(values.map(v=>Math.abs(v-center))));
    }
    blockNoise.sort((a,b)=>a-b);
    const slopeNoise=blockNoise.length?median(blockNoise.slice(0,Math.max(1,Math.ceil(blockNoise.length/3)))):0;
    const gate=Math.max(.01,3*slopeNoise), bridge=Math.max(1,Math.round(.003*fs));
    const episodes=[];let begin=null,lastAbove=null;
    for(let i=left;i<=peakIndex;i++) {
      if(slope[i-left]>gate) {if(begin==null)begin=i;lastAbove=i;}
      else if(begin!=null&&i-lastAbove>bridge){episodes.push({start:begin,end:lastAbove});begin=null;lastAbove=null;}
    }
    if(begin!=null)episodes.push({start:begin,end:lastAbove});
    const eligible=episodes.filter(e=>peakIndex-e.end<=Math.round(.012*fs)&&filtered[e.end]-filtered[e.start]>=.1);
    let onset,method='local-onset';
    if(eligible.length) {
      const episode=eligible[eligible.length-1];
      let largestSlope=0;
      for(let i=episode.start;i<=episode.end;i++)largestSlope=Math.max(largestSlope,slope[i-left]);
      const strongGate=Math.max(gate,.05*largestSlope),quietLength=Math.max(1,Math.round(.001*fs));
      let end=episode.end;
      while(end>episode.start&&slope[end-left]<=strongGate)end--;
      onset=end;let quiet=0;
      for(let i=end;i>=episode.start;i--) {
        if(slope[i-left]>strongGate){onset=i;quiet=0;}
        else if(++quiet>=quietLength)break;
      }
      // Recover the shallow foot immediately before the main slope, while
      // avoiding an unrelated small rise bridged into the earlier episode.
      const limit=Math.max(episode.start,onset-Math.round(.003*fs));
      while(onset>limit&&slope[onset-1-left]>gate)onset--;
    }
    else {
      onset=left;
      for(let i=left+1;i<peakIndex;i++)if(filtered[i]<filtered[onset])onset=i;
      method='local-onset-fallback';flags.push('ejp-onset-ambiguous');
    }
    if(onset<=left+slopeRadius)flags.push('ejp-onset-search-clipped');
    // A one-ms stimulation artifact can create a filtered dip just before the
    // rise. Detect narrow raw-vs-filtered excursions near the onset, then move
    // the baseline before the artifact AND the full Gaussian kernel support.
    const radius=gaussianKernel(fs,settings.cutoffHz).radius;
    const residuals=[];
    for(let i=left;i<peakIndex;i++)residuals.push(Math.abs(y[i]-filtered[i]));
    const artifactGate=Math.max(1,8*median(residuals));
    let artifactStart=null;
    for(let i=Math.max(left,onset-Math.round(.008*fs));i<=Math.min(peakIndex,onset+Math.round(.004*fs));i++) {
      if(Math.abs(y[i]-filtered[i])>artifactGate){artifactStart=i;break;}
    }
    const average=Math.max(1,Math.round(.004*fs));
    let baselineEnd=onset-Math.max(1,Math.round(.001*fs));
    if(artifactStart!=null) {
      baselineEnd=Math.min(baselineEnd,artifactStart-radius-Math.max(1,Math.round(.0005*fs)));
      flags.push('ejp-baseline-before-artifact');
    }
    baselineEnd=Math.min(peakIndex,Math.max(1,baselineEnd));
    const baselineStart=Math.max(0,baselineEnd-average);
    if(baselineEnd-baselineStart<average||onset<average+radius)flags.push('ejp-baseline-context-clipped');
    const values=Array.from(filtered.subarray?filtered.subarray(baselineStart,baselineEnd):filtered.slice(baselineStart,baselineEnd));
    const baseline=mean(values), center=(values.length-1)/2;
    let slopeNumerator=0,slopeDenominator=0;
    for(let i=0;i<values.length;i++){slopeNumerator+=(i-center)*(values[i]-baseline);slopeDenominator+=(i-center)*(i-center);}
    const perSampleSlope=slopeDenominator?slopeNumerator/slopeDenominator:0;
    const noise=1.4826*median(values.map((v,i)=>Math.abs(v-baseline-(i-center)*perSampleSlope)));
    const baselineSlope=perSampleSlope/(dt*1000);
    if(Math.abs(baselineSlope)>.05)flags.push('ejp-baseline-not-flat');
    if(baselineSlope<-.05)flags.push('ejp-overlap-or-decay-baseline');
    out.baseline=baseline;out.amplitude=peak-baseline;out.baselineMethod=method;
    out.onsetIndex=onset;out.onsetTime=t0+onset*dt;
    out.baselineStartIndex=baselineStart;out.baselineEndIndex=baselineEnd;
    out.baselineStartTime=t0+baselineStart*dt;out.baselineEndTime=t0+baselineEnd*dt;
    out.baselineNoise=noise;out.baselineSlope=baselineSlope;
    if(out.amplitude<=0){flags.push('ejp-nonpositive-local-amplitude');out.accepted=false;}
    return out;
  }
  function trackEJPBaseline(filtered, fs, trigger) {
    // Centered one-second medians resist brief positive responses. Evaluate
    // every 50 ms and interpolate in source coordinates, independently of the
    // requested search range, stimulus timing, count, or configured voltage.
    // This offline estimate is for detection only; it never alters the trace
    // or the pre-onset baseline used to measure event amplitudes.
    const n=filtered.length, radius=Math.max(1,Math.round(.5*fs));
    const step=Math.max(1,Math.round(.05*fs)), knots=[];
    const addKnot=index=>{
      const values=filtered.slice(Math.max(0,index-radius),Math.min(n,index+radius+1));
      values.sort();
      const middle=values.length>>1;
      knots.push({index,baseline:values.length%2?values[middle]:(values[middle-1]+values[middle])/2});
    };
    for(let i=0;i<n;i+=step)addKnot(i);
    if(knots[knots.length-1].index!==n-1)addKnot(n-1);
    const baselineTrace=new Float64Array(n),rapidChanges=[];
    for(let k=0;k<knots.length-1;k++){
      const a=knots[k],b=knots[k+1],change=b.baseline-a.baseline;
      if(Math.abs(change)>trigger)rapidChanges.push({startIndex:a.index,endIndex:b.index,change_mV:change});
      for(let i=a.index;i<b.index;i++)baselineTrace[i]=a.baseline+change*(i-a.index)/(b.index-a.index);
    }
    baselineTrace[n-1]=knots[knots.length-1].baseline;
    return {baselineTrace,diagnostics:{method:'centered-median-interpolated-v1',windowMs:1000,
      stepMs:step/fs*1000,rapidChanges,edgeContext:'truncated-centered-window'}};
  }
  function findElectrodeRemoval({y, fs, dt, t0, n}) {
    // Work in raw sample coordinates, independent of the trigger, stimulus
    // count, search range, or the centered baseline (which follows a step).
    const highLevel = -20, minimumRise = 30, onsetMargin = 1; // mV
    const rise = Math.ceil(.1 * fs), hold = Math.ceil(.5 * fs);
    const block = Math.max(1, Math.round(.05 * fs));
    const level = (start, end) => median(y.subarray ? y.subarray(start, end) : y.slice(start, end));
    for (let i = rise + block; i + hold <= n; i++) {
      if (y[i - 1] >= highLevel || y[i] < highLevel) continue;
      // A crossing in noise near -20 mV cannot qualify without a large step.
      // Check the possible voltage span before sorting a baseline window.
      let low = y[i-1], high = y[i];
      for (let j = i-rise-1; j<i; j++) low = Math.min(low, y[j]);
      for (let j = i+1; j<i+block; j++) high = Math.max(high, y[j]);
      if (high-low < minimumRise-onsetMargin) continue;
      // Leave room for the rise, and use up to 400 ms of preceding data
      // so a large last EJP doesn't dominate the holding level estimate.
      const before = level(Math.max(0, i - hold), i - rise);
      // Find the last departure from the local holding level within 100 ms.
      let onset = i;
      while (onset > i - rise && y[onset - 1] > before + onsetMargin) onset--;
      if (y[onset - 1] > before + onsetMargin) continue;
      const minimum = Math.max(highLevel, before + minimumRise);
      let sustained = true;
      for (let j = 0; j < 10; j++) {
        const start = i + Math.round(j * hold / 10);
        const end = i + Math.round((j + 1) * hold / 10);
        if (level(start, end) < minimum) { sustained = false; break; }
      }
      if (!sustained) continue;
      // If the trace settles back below -20 mV or near its old baseline
      // even after a long response, keep looking. Ignore brief dips.
      let recoveryBlocks = 0;
      for (let j = i + hold; j + block <= n; j += block) {
        const later = level(j, j + block);
        recoveryBlocks = (later < highLevel || later <= before + 10) ? recoveryBlocks + 1 : 0;
        if (recoveryBlocks === 2) {
          i = j + block - 1;
          break;
        }
      }
      if (recoveryBlocks < 2) return {index:onset, time:t0 + onset * dt, baseline_mV:before,
        postLevel_mV:level(i, i + hold), method:'sustained-voltage-step-v1'};
    }
    return null;
  }
  function analyzeEJP(recording, options) {
    const info = recordingInfo(recording), { y, fs, dt, t0, n, end } = info;
    const settings = Object.assign({}, EJP_DEFAULTS, options || {});
    finite(settings.baseline, 'EJP baseline'); positive(settings.trigger, 'EJP trigger');
    positive(settings.expectedCount, 'Expected EJP count'); positive(settings.stimulusInterval, 'Stimulus interval');
    positive(settings.pretriggerMs, 'Pretrigger', true); positive(settings.posttriggerMs, 'Posttrigger', true);
    if(settings.amplitudeMode!==0&&settings.amplitudeMode!==1)throw new Error('Unsupported EJP amplitude mode.');
    if(settings.detectionMode!==0&&settings.detectionMode!==1)throw new Error('Unsupported EJP detection mode.');
    if(![0,1].includes(settings.excludeElectrodeRemoval))throw new Error('Unsupported electrode removal mode.');
    if(![0,1].includes(settings.rejectHighDetectionBaseline))throw new Error('Unsupported EJP detection baseline limit mode.');
    const start = settings.rangeStart == null ? t0 : finite(settings.rangeStart, 'EJP range start');
    const stop = settings.rangeEnd == null ? end : finite(settings.rangeEnd, 'EJP range end');
    if (start < t0 - dt / 10 || stop > end + dt / 10 || stop <= start) throw new Error('EJP search range lies outside the recording.');
    const electrodeRemoval = settings.excludeElectrodeRemoval ? findElectrodeRemoval(info) : null;
    const validEnd = electrodeRemoval?.index ?? n;
    const first = clamp(Math.ceil((start - t0) * fs - 1e-7), 0, n - 1);
    const last = Math.min(validEnd, clamp(Math.ceil((stop - t0) * fs - 1e-7), first + 1, n));
    const filtered = gaussianFilter(y, fs, settings.cutoffHz, validEnd);
    const tracking=settings.detectionMode===1?trackEJPBaseline(filtered.subarray(0,validEnd),fs,settings.trigger):null;
    const baselineTrace=tracking?.baselineTrace||null;
    const threshold = baselineTrace?null:settings.baseline + settings.trigger, warnings = [], events = [];
    const thresholdAt=i=>baselineTrace?baselineTrace[i]+settings.trigger:threshold;
    const baselineAt=i=>baselineTrace?baselineTrace[i]:settings.baseline;
    const eligibleAt=i=>!exceedsEJPBaselineLimit(baselineAt(i),settings);
    if(baselineTrace&&validEnd<fs)warnings.push('기록이 baseline 추적 창(1초)보다 짧습니다. 검출선과 이벤트를 직접 확인하세요.');
    let begun = null, peakIndex = null;
    // A crossing already underway at the search boundary has no observed start.
    let armed = first >= last || filtered[first] <= thresholdAt(first);
    if (!armed && eligibleAt(first)) warnings.push('검색 구간 시작에 이미 threshold를 넘은 파형은 시작점이 없어 제외했습니다.');
    for (let i = first; i < last; i++) {
      const above = filtered[i] > thresholdAt(i);
      if (!armed) { if (!above) armed = true; continue; }
      if (begun == null && above) { begun = i; peakIndex = i; }
      if (begun != null && above && filtered[i] > filtered[peakIndex]) peakIndex = i;
      if (begun != null && !above) {
        // Discard ineligible candidates before measurement, count, interval,
        // or artifact diagnostics. The filtered trace remains unchanged.
        if (!eligibleAt(peakIndex)) { begun = null; peakIndex = null; continue; }
        const flags = [], durationMs = (i - begun) * dt * 1000;
        if (durationMs < 2) flags.push('brief-transient-check-artifact');
        const traceStartIndex = Math.max(first, begun - Math.round(settings.pretriggerMs * fs / 1000));
        const traceEndIndex = Math.min(last, i + Math.round(settings.posttriggerMs * fs / 1000));
        events.push({
          id: 'ejp-' + peakIndex, index: peakIndex, peakIndex,
          time: t0 + peakIndex * dt, peak: filtered[peakIndex], baseline: settings.baseline,
          amplitude: filtered[peakIndex] - settings.baseline, amplitudeSource: 'filtered',
          filteredPeak: filtered[peakIndex], filteredPeakIndex: peakIndex,
          detectionBaseline: baselineAt(peakIndex),
          detectionTime: t0 + begun * dt, detectionPeakTime: t0 + peakIndex * dt,
          startTime: t0 + begun * dt, endTime: t0 + i * dt,
          startIndex: begun, endIndex: i, triggerTime: t0 + begun * dt,
          durationMs, traceStartIndex, traceEndIndex,
          accepted: true, source: 'auto', flags,
        });
        begun = null; peakIndex = null;
      }
    }
    if (begun != null && eligibleAt(peakIndex)) warnings.push('검색 구간 끝까지 threshold 아래로 돌아오지 않은 미완료 파형을 제외했습니다. 끝부분 artifact 여부를 확인하세요.');
    // Ignore transitions before/after the retained series (e.g. withdrawal).
    // Keep warnings for unstable baselines within or between actual EJP sweeps.
    if (events.length && tracking?.diagnostics.rapidChanges.some(change =>
        change.endIndex >= events[0].traceStartIndex && change.startIndex < events[events.length-1].traceEndIndex &&
        eligibleAt(change.startIndex) && eligibleAt(change.endIndex)))
      warnings.push('Baseline이 급격히 변하는 구간이 있습니다. 추적 검출선 주변의 큰 전압 변화·artifact를 확인하고 필요하면 EJP 검색 구간을 지정하세요.');
    for(let i=0;i<events.length;i++)events[i]=measureEJP(recording,events[i],settings,{filtered});
    if (events.length !== settings.expectedCount) warnings.push('EJP가 ' + events.length + '개 검출되었습니다. 예상 ' + settings.expectedCount + '개와 다르며, 개수를 강제로 맞추지 않았습니다.');
    const intervalErrors = [];
    for (let i = 1; i < events.length; i++) {
      const interval = events[i].time - events[i - 1].time;
      if (Math.abs(interval - settings.stimulusInterval) > Math.max(0.02, settings.stimulusInterval * 0.05)) {
        intervalErrors.push({ previousId: events[i - 1].id, id: events[i].id, interval });
        events[i].flags.push('stimulus-interval-mismatch');
      }
    }
    if (intervalErrors.length) warnings.push('일부 EJP 간격이 예상 자극 간격(' + settings.stimulusInterval + '초)과 다릅니다. 중복·누락·artifact를 확인하세요.');
    if (events.some(e => e.flags.includes('brief-transient-check-artifact'))) warnings.push('매우 짧은 threshold 통과가 있습니다. artifact인지 확인하세요.');
    if(events.some(e=>e.flags.some(f=>['ejp-onset-ambiguous','ejp-onset-search-clipped','ejp-baseline-context-clipped','ejp-baseline-not-flat','ejp-nonpositive-local-amplitude'].includes(f))))warnings.push('일부 EJP의 시작점 또는 개별 baseline이 불확실합니다. 표시된 구간을 확인하고 필요하면 baseline을 직접 수정하세요.');
    return { events, filtered, mean: mean(events.filter(e=>e.accepted!==false).map(e => e.amplitude)), count: events.length,
      warnings, settings, kernel: gaussianKernel(fs, settings.cutoffHz), threshold, baselineTrace,
      baselineTracking:tracking?.diagnostics||null, intervalErrors, electrodeRemoval,
      version: VERSION, method: settings.detectionMode===1?'gaussian-adaptive-threshold-filtered-amplitude-'+(settings.amplitudeMode===0?'global-baseline':'local-onset-baseline')
        :settings.amplitudeMode===0?'gaussian-positive-threshold-filtered-amplitude-global-baseline':'gaussian-positive-threshold-filtered-amplitude-local-onset-baseline' };
  }
  function miniSettings(options) {
    const s = Object.assign({}, MINI_DEFAULTS, options || {});
    if (s.detectorVersion !== 1 && s.detectorVersion !== 2) throw new Error('Unsupported mEJP detector version.');
    for (const field of ['minRiseCoherence', 'minRiseContrast']) {
      finite(s[field], field);
      if (s[field] < 0 || s[field] > 1) throw new Error(field + ' must be between 0 and 1.');
    }
    positive(s.minRiseSNR, 'Minimum rise SNR', true);
    for (const field of ['baselineLookbackMs', 'baselineAverageMs', 'localMaximumMs', 'decaySearchMs', 'shapeBeforeMs', 'shapeAfterMs']) positive(s[field], field);
    for (const field of ['minAmplitude', 'minArea', 'peakRadiusMs', 'snapMs', 'minRiseMs', 'maxRiseMs']) positive(s[field], field, true);
    finite(s.minShapeScore, 'minShapeScore');
    if (s.minShapeScore < -1 || s.minShapeScore > 1) throw new Error('Morphology score must be between -1 and 1.');
    if (s.decayFraction <= 0 || s.decayFraction >= 1) throw new Error('Decay fraction must be between 0 and 1.');
    if (s.baselineAverageMs > s.baselineLookbackMs) throw new Error('Baseline averaging window must end before the peak.');
    return s;
  }
  function signalSliceMean(y, start, end) {
    let total = 0;
    for (let i = start; i < end; i++) total += y[i];
    return total / (end - start);
  }
  function measureAt(info, peakIndex, settings, source) {
    const { y, fs, dt, t0, n } = info;
    const lookback = Math.max(1, Math.round(settings.baselineLookbackMs * fs / 1000));
    const averageSamples = Math.max(1, Math.round(settings.baselineAverageMs * fs / 1000));
    const flags = [];
    let baselineStartIndex = peakIndex - lookback;
    if (Number.isFinite(settings.manualBaselineTime)) baselineStartIndex = Math.round((settings.manualBaselineTime - t0) * fs);
    if (baselineStartIndex < 0) { baselineStartIndex = 0; flags.push('baseline-context-clipped'); }
    baselineStartIndex = clamp(baselineStartIndex, 0, n - 1);
    const baselineEndIndex = Math.min(peakIndex, baselineStartIndex + averageSamples);
    if (baselineEndIndex <= baselineStartIndex) throw new Error('Not enough data before the peak to measure a baseline.');
    const baseline = Number.isFinite(settings.baselineOverride) ? settings.baselineOverride : signalSliceMean(y, baselineStartIndex, baselineEndIndex);
    const peak = y[peakIndex], amplitude = peak - baseline;
    const riseLo = Math.max(0, peakIndex - Math.round(Math.max(settings.baselineLookbackMs, settings.maxRiseMs + 5) * fs / 1000));
    let riseStart = riseLo, rise90 = peakIndex;
    for (let j = peakIndex - 1; j >= riseLo; j--) { if (y[j] <= baseline + 0.1 * amplitude) { riseStart = j; break; } }
    for (let j = riseStart; j < peakIndex; j++) { if (y[j] >= baseline + 0.9 * amplitude) { rise90 = j; break; } }
    const riseMs = (rise90 - riseStart) * dt * 1000;
    const decayLast = Math.min(n - 1, peakIndex + Math.round(settings.decaySearchMs * fs / 1000));
    let decayIndex = null, minimumAfter = peak;
    for (let j = peakIndex + 1; j <= decayLast; j++) {
      minimumAfter = Math.min(minimumAfter, y[j]);
      if (decayIndex == null && y[j] <= baseline + amplitude * settings.decayFraction) decayIndex = j;
    }
    const decayMs = decayIndex == null ? null : (decayIndex - peakIndex) * dt * 1000;
    if (decayIndex == null) flags.push('decay-not-reached-in-search-window');
    // Area is the positive baseline-subtracted integral over the observed rise and
    // the configured decay search. It is not a MiniAnalysis proprietary area clone.
    const areaEnd = decayIndex == null ? decayLast : decayIndex;
    let area = 0;
    for (let j = riseStart; j < areaEnd; j++) area += (Math.max(0, y[j] - baseline) + Math.max(0, y[j + 1] - baseline)) * 0.5 * dt * 1000;
    const diffs = [], noiseLo = Math.max(0, peakIndex - Math.round(50 * fs / 1000)), noiseHi = Math.max(noiseLo + 1, peakIndex - Math.round(10 * fs / 1000));
    for (let j = noiseLo + 1; j < noiseHi; j++) diffs.push(y[j] - y[j - 1]);
    const noiseMedian = median(diffs), noise = median(diffs.map(v => Math.abs(v - noiseMedian))) / (0.67448975 * Math.sqrt(2));
    if (amplitude < settings.minAmplitude - 1e-9) flags.push('below-minimum-amplitude');
    if (area < settings.minArea) flags.push('below-area-threshold');
    if (riseMs < settings.minRiseMs || riseMs > settings.maxRiseMs) flags.push('rise-shape-review');
    if (Number.isFinite(settings.baselineOverride) || Number.isFinite(settings.manualBaselineTime)) flags.push('manual-baseline');
    return {
      id: 'mini-' + peakIndex, index: peakIndex, peakIndex, time: t0 + peakIndex * dt,
      peak, baseline, amplitude, baselineStartIndex, baselineEndIndex, baselineIndex: baselineStartIndex,
      riseMs, riseStartIndex: riseStart, decayMs, decayIndex, decaySearchEndIndex: decayLast,
      area, noise, drop: peak - minimumAfter,
      accepted: true, source, flags,
      manualOverride: source === 'manual' && (amplitude < settings.minAmplitude || flags.includes('manual-baseline')),
    };
  }
  function measureMini(recording, timeSeconds, options) {
    const info = recordingInfo(recording), settings = miniSettings(options);
    finite(timeSeconds, 'Event time');
    if (timeSeconds < info.t0 || timeSeconds >= info.end) throw new Error('The event time lies outside the recording.');
    let peakIndex = clamp(Math.round((timeSeconds - info.t0) * info.fs), 0, info.n - 1);
    const radius = Math.round(settings.snapMs * info.fs / 1000);
    if (radius > 0) {
      const lo = Math.max(0, peakIndex - radius), hi = Math.min(info.n - 1, peakIndex + radius);
      let best = lo;
      for (let j = lo + 1; j <= hi; j++) if (info.y[j] > info.y[best]) best = j;
      peakIndex = best;
    }
    return measureAt(info, peakIndex, settings, 'manual');
  }
  // Remove a constant and a linear trend. This is used ONLY to compare shapes,
  // never to alter voltage measurements or the exported raw recording.
  function detrend(values) {
    const n = values.length, c = (n - 1) / 2;
    let sum = 0, dot = 0, xx = 0;
    for (let j = 0; j < n; j++) { const x = j - c; sum += values[j]; dot += values[j] * x; xx += x * x; }
    const avg = sum / n, slope = xx ? dot / xx : 0, out = new Float64Array(n);
    let norm = 0;
    for (let j = 0; j < n; j++) { out[j] = values[j] - avg - slope * (j - c); norm += out[j] * out[j]; }
    return { values: out, norm: Math.sqrt(norm) };
  }
  function templateBank(fs, settings) {
    const before = Math.round(settings.shapeBeforeMs * fs / 1000), after = Math.round(settings.shapeAfterMs * fs / 1000), count = before + after + 1;
    const templates = [];
    for (const rise of [3, 6, 10]) for (const decay of [15, 25, 40]) {
      const latency = Math.log(decay / rise) / (1 / rise - 1 / decay), h = new Float64Array(count);
      for (let j = 0; j < count; j++) { const u = Math.max(0, (j - before) * 1000 / fs + latency); h[j] = Math.exp(-u / decay) - Math.exp(-u / rise); }
      const d = detrend(h);
      for (let j = 0; j < count; j++) d.values[j] /= d.norm;
      templates.push(d.values);
    }
    return { before, after, templates };
  }
  function shapeScore(y, i, bank) {
    if (i < bank.before || i + bank.after >= y.length) return null;
    const seg = detrend(y.subarray ? y.subarray(i - bank.before, i + bank.after + 1) : y.slice(i - bank.before, i + bank.after + 1));
    if (seg.norm < 1e-12) return -1;
    let best = -1;
    for (const template of bank.templates) {
      let dot = 0;
      for (let j = 0; j < template.length; j++) dot += seg.values[j] * template[j];
      best = Math.max(best, dot / seg.norm);
    }
    return clamp(best, -1, 1);
  }
  // Local rise evidence supplements the long template window. A gradual drift
  // or a rough fluctuation can correlate with a template after detrending, but
  // lacks a coherent, sufficiently fast rise above the measured local noise.
  // Local averages are shape features ONLY: event peak/baseline/amplitude and
  // the displayed/exported trace remain the original unfiltered measurements.
  function localRiseEvidence(info, event) {
    const { y, fs, n } = info, i = event.peakIndex;
    const sample = ms => i + Math.round(ms * fs / 1000);
    const footRadius = Math.max(1, Math.round(0.5 * fs / 1000));
    if (sample(-23) < 0 || sample(-20) - footRadius < 0 || sample(1) >= n || sample(-4) + footRadius >= n) return null;
    const avg = (startMs, endMs) => {
      const first = sample(startMs), last = Math.max(first + 1, sample(endMs));
      return signalSliceMean(y, first, last);
    };
    let minimum = event.peak, foot = sample(-20);
    for (let j = sample(-20); j <= sample(-4); j++) {
      const value = signalSliceMean(y, j - footRadius, j + footRadius + 1);
      if (value < minimum) { minimum = value; foot = j; }
    }
    let variation = 0;
    for (let j = foot + 1; j <= i; j++) variation += Math.abs(y[j] - y[j - 1]);
    let jump4 = 0, jump6 = 0;
    for (let ms = -16; ms <= 0; ms += 0.5) {
      const value = avg(ms - 0.75, ms + 0.75);
      jump4 = Math.max(jump4, value - avg(ms - 4.75, ms - 3.25));
      jump6 = Math.max(jump6, value - avg(ms - 6.75, ms - 5.25));
    }
    return {
      riseCoherence: clamp((event.peak - minimum) / Math.max(variation, 1e-12), 0, 1),
      riseSNR: jump4 / Math.max(event.noise, 1e-6),
      riseContrast: jump6 / Math.max(event.amplitude, 1e-12),
    };
  }
  function analyzeMini(recording, options) {
    const info = recordingInfo(recording), { y, fs, dt, t0, n, end: recordingEnd } = info, settings = miniSettings(options);
    const start = finite(settings.start, 'mEJP start'), end = finite(settings.end, 'mEJP end');
    if (end <= start || start < t0 - dt / 10 || end > recordingEnd + dt / 10) throw new Error('Select an mEJP interval inside the recording with end greater than start.');
    const first = Math.max(1, Math.ceil((start - t0) * fs - 1e-7)), last = Math.min(n - 1, Math.ceil((end - t0) * fs - 1e-7));
    const warnings = [], candidates = [], events = [], bank = templateBank(fs, settings);
    // LocalMaximumMs is an upper search bound, not a 120-ms refractory period.
    // A smaller explicit radius merges noise peaks on one event; the user may
    // reduce it for close/compound events and add events manually at any interval.
    const radius = Math.max(1, Math.round(Math.min(settings.peakRadiusMs, settings.localMaximumMs / 2) * fs / 1000));
    const contextBefore = Math.round(settings.baselineLookbackMs * fs / 1000);
    for (let i = first; i < last; i++) {
      if (!Number.isFinite(y[i])) throw new Error('The recording contains non-finite voltage values.');
      if (!(y[i] > y[i - 1] && y[i] >= y[i + 1])) continue;
      let localMax = true;
      for (let k = 1; k <= radius; k++) {
        if ((i - k >= 0 && y[i] <= y[i - k]) || (i + k < n && y[i] < y[i + k])) { localMax = false; break; }
      }
      if (!localMax || i < contextBefore) continue;
      const event = measureAt(info, i, settings, 'auto');
      if (event.amplitude < settings.minAmplitude - 1e-9) continue;
      event.shapeScore = shapeScore(y, i, bank);
      const reasons = [];
      if (event.area < settings.minArea) reasons.push('below-area-threshold');
      if (event.riseMs < settings.minRiseMs || event.riseMs > settings.maxRiseMs) reasons.push('rise-shape-review');
      if (event.shapeScore != null && event.shapeScore < settings.minShapeScore) reasons.push('low-shape-score');
      if (event.drop < Math.max(0.05, event.noise)) reasons.push('no-clear-decay');
      if (event.shapeScore == null) event.flags.push('shape-context-clipped');
      if (settings.detectorVersion === 2) {
        const rise = localRiseEvidence(info, event);
        if (!rise) { reasons.push('rise-context-clipped'); event.flags.push('rise-context-clipped'); }
        else {
          Object.assign(event, rise);
          const failed = [];
          if (rise.riseCoherence < settings.minRiseCoherence) failed.push('low-rise-coherence');
          if (rise.riseSNR < settings.minRiseSNR) failed.push('weak-rise-vs-noise');
          if (rise.riseContrast < settings.minRiseContrast) failed.push('slow-rise-review');
          // A single weak characteristic is insufficient to reject a small or
          // overlapping event. Keep it for review; reject only corroborated
          // weakness in at least two distinct local-rise characteristics.
          if (failed.length >= 2) reasons.push(...failed);
          else if (failed.length) event.flags.push(...failed);
        }
      }
      event.rejectionReasons = reasons;
      candidates.push(event);
      if (!reasons.length) events.push(event);
    }
    const duration = end - start;
    if (Math.abs(duration - 60) > dt / 2) warnings.push('선택 구간은 ' + duration.toFixed(3) + '초입니다. 빈도는 60이 아닌 실제 구간 길이로 나눕니다.');
    if (events.some(e => e.flags.includes('shape-context-clipped'))) warnings.push('기록 경계의 일부 후보는 모양 판정용 구간이 부족합니다. 파형을 확인하세요.');
    warnings.push('mEJP 자동 검출은 후보 제안입니다. 겹친 이벤트·baseline·noise를 확인하고 추가 또는 제외하세요.');
    return { events, candidates, mean: mean(events.map(e => e.amplitude)), frequency: events.length / duration,
      count: events.length, duration, warnings, settings, version: VERSION,
      method: settings.detectorVersion === 1 ? 'unfiltered-fixed-baseline-and-template-shape-screen' : 'unfiltered-fixed-baseline-template-and-local-rise-screen-v2',
      detectionNotes: { peakRadiusMs: radius * dt * 1000, minShapeScore: settings.minShapeScore,
        detectorVersion: settings.detectorVersion,
        localRiseScreen: settings.detectorVersion === 2 ? {
          minRiseCoherence: settings.minRiseCoherence, minRiseSNR: settings.minRiseSNR,
          minRiseContrast: settings.minRiseContrast, fastRiseWindowsMs: [4, 6], rejectWhenFailedChecksAtLeast: 2,
          explanation: 'Reject only when at least two of three checks fail: coherent local rise, noise-relative 4 ms rise, and 6 ms rise relative to raw amplitude. A single failed check is a review flag. No amplitude minimum above the configured 0.25 mV is substituted.',
        } : null,
        amplitudeSource: 'unfiltered', baselineWindow: '[peak-lookback, peak-lookback+average)',
        areaMethod: 'positive trapezoid from 10-percent rise crossing to observed decay or decay-search end',
        templateRiseMs: [3, 6, 10], templateDecayMs: [15, 25, 40] } };
  }
  function acceptedEvents(events) { return (events || []).filter(e => e.accepted !== false && Number.isFinite(e.amplitude)); }
  function summarize(ejpEvents, miniEvents, duration) {
    duration = duration == null ? 60 : duration; positive(duration, 'Analysis duration');
    const e = acceptedEvents(ejpEvents), m = acceptedEvents(miniEvents);
    const ejp = mean(e.map(e => e.amplitude)), mejp = mean(m.map(e => e.amplitude));
    return { ejp, mejp, frequency: m.length / duration, quantalContent: ejp != null && mejp != null && mejp > 0 ? ejp / mejp : null,
      ejpCount: e.length, miniCount: m.length, duration };
  }
  function compareEvents(autoEvents, referenceEvents, options) {
    const toleranceMs = options && options.toleranceMs != null ? options.toleranceMs : 5;
    positive(toleranceMs, 'Matching tolerance', true);
    const a = acceptedEvents(autoEvents).filter(e => Number.isFinite(e.time)).slice().sort((x, y) => x.time - y.time);
    const r = acceptedEvents(referenceEvents).filter(e => Number.isFinite(e.time)).slice().sort((x, y) => x.time - y.time);
    const pairs = [], n = a.length, m = r.length;
    let matchingStrategy = 'ordered-optimal-count-then-time';
    if ((n + 1) * (m + 1) <= 4000000) {
      const steps = new Uint8Array((n + 1) * (m + 1));
      let previousCount = new Int32Array(m + 1), previousCost = new Float64Array(m + 1);
      for (let i = 1; i <= n; i++) {
        const count = new Int32Array(m + 1), cost = new Float64Array(m + 1);
        for (let j = 1; j <= m; j++) {
          let bc = previousCount[j], bv = previousCost[j], step = 1;
          if (count[j - 1] > bc || (count[j - 1] === bc && cost[j - 1] < bv)) { bc = count[j - 1]; bv = cost[j - 1]; step = 2; }
          const error = Math.abs(a[i - 1].time - r[j - 1].time) * 1000;
          if (error <= toleranceMs + 1e-8) {
            const mc = previousCount[j - 1] + 1, mv = previousCost[j - 1] + error;
            if (mc > bc || (mc === bc && mv <= bv)) { bc = mc; bv = mv; step = 3; }
          }
          count[j] = bc; cost[j] = bv; steps[i * (m + 1) + j] = step;
        }
        previousCount = count; previousCost = cost;
      }
      let i = n, j = m;
      while (i > 0 && j > 0) { const step = steps[i * (m + 1) + j]; if (step === 3) { pairs.push([--i, --j]); } else if (step === 1) i--; else j--; }
      pairs.reverse();
    } else {
      // Bounded-memory, maximum-cardinality ordered matching for very long lists.
      matchingStrategy = 'ordered-bounded-memory';
      let i = 0, j = 0;
      while (i < n && j < m) {
        const error = (a[i].time - r[j].time) * 1000;
        if (Math.abs(error) <= toleranceMs + 1e-8) pairs.push([i++, j++]);
        else if (error < 0) i++; else j++;
      }
    }
    const usedA = new Set(), usedR = new Set();
    const matched = pairs.map(([i, j]) => {
      usedA.add(i); usedR.add(j);
      return { autoId: a[i].id, referenceId: r[j].id, timeErrorMs: (a[i].time - r[j].time) * 1000,
        amplitudeError: a[i].amplitude - r[j].amplitude, auto: a[i], reference: r[j] };
    });
    const precision = n ? matched.length / n : null, recall = m ? matched.length / m : null;
    const f1 = precision == null || recall == null ? null : precision + recall ? 2 * precision * recall / (precision + recall) : 0;
    return { matched, unmatchedAuto: a.filter((_, i) => !usedA.has(i)), unmatchedReference: r.filter((_, i) => !usedR.has(i)),
      precision, recall, f1, truePositive: matched.length, autoCount: n, referenceCount: m,
      meanAmplitudeError: mean(matched.map(x => x.amplitudeError)), mae: mean(matched.map(x => Math.abs(x.amplitudeError))),
      rmse: matched.length ? Math.sqrt(mean(matched.map(x => x.amplitudeError * x.amplitudeError))) : null,
      meanAbsoluteTimeErrorMs: mean(matched.map(x => Math.abs(x.timeErrorMs))), toleranceMs, matchingStrategy };
  }
  return { VERSION, MINI_DEFAULTS, EJP_DEFAULTS, gaussianKernel, gaussianFilter, analyzeEJP, measureEJP, exceedsEJPBaselineLimit,
    analyzeMini, measureMini, summarize, compareEvents };
});
