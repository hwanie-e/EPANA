/* Ephys Review: per-recording EJP baseline estimate.
 * Pure, deterministic helper. No reference labels, file-name rules, fixed
 * voltage baseline, or target event count enter this calculation.
 * Pass the EJP-filtered voltage as the third argument to use the same signal
 * as the EJP amplitude calculation. Otherwise this helper uses raw voltage.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.EphysBaseline = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function finite(value, label) {
    if (!Number.isFinite(value)) throw new Error(label + ' must be finite.');
    return value;
  }
  function positive(value, label) {
    finite(value, label);
    if (value <= 0) throw new Error(label + ' must be positive.');
    return value;
  }
  function quantile(values, q) {
    if (!values.length) return null;
    const sorted = Array.from(values).sort((a, b) => a - b);
    const position = (sorted.length - 1) * q, lower = Math.floor(position);
    return sorted[lower] + (sorted[Math.min(lower + 1, sorted.length - 1)] - sorted[lower]) * (position - lower);
  }
  function average(values, first, last) {
    let total = 0;
    for (let i = first; i < last; i++) total += values[i];
    return total / (last - first);
  }

  function estimate(recording, options, filteredOptional) {
    const opts = options || {};
    if (!recording || !recording.voltage || recording.voltage.length < 2)
      throw new Error('Baseline estimation requires at least two voltage samples.');
    if (recording.isContinuous === false)
      throw new Error('Baseline estimation requires a continuous recording.');
    const fs = positive(recording.sampleRate || 1 / recording.dt, 'Sampling rate');
    const interval = positive(opts.stimulusInterval == null ? 2 : opts.stimulusInterval, 'Stimulus interval');
    const t0 = finite(recording.startTime == null ? 0 : recording.startTime, 'Recording start');
    const values = filteredOptional == null ? recording.voltage : filteredOptional;
    if (!values || values.length !== recording.voltage.length)
      throw new Error('The filtered signal must have the same sample count as the recording.');
    const end = t0 + values.length / fs;
    const start = opts.rangeStart == null ? t0 : finite(opts.rangeStart, 'Baseline search start');
    const stop = opts.rangeEnd == null ? end : finite(opts.rangeEnd, 'Baseline search end');
    if (start < t0 - 1e-8 / fs || stop > end + 1e-8 / fs || stop <= start)
      throw new Error('Baseline search range lies outside the recording.');
    const first = Math.max(0, Math.ceil((start - t0) * fs - 1e-7));
    const last = Math.min(values.length, Math.ceil((stop - t0) * fs - 1e-7));
    if (last - first < 2) throw new Error('Baseline search range contains too few samples.');
    for (let i = first; i < last; i++) finite(values[i], 'Signal sample');

    // Half-second block medians follow slow drift without using an absolute
    // resting potential. A short EJP occupies much less than half of a block.
    const blockSize = Math.max(2, Math.round(Math.min(0.5, interval / 4) * fs));
    const blocks = [];
    for (let i = first; i < last; i += blockSize) {
      const j = Math.min(last, i + blockSize);
      blocks.push({ center: (i + j - 1) / 2, baseline: quantile(values.slice(i, j), 0.5), first: i, last: j });
    }
    const residual = new Float64Array(last - first);
    let block = 0;
    for (let i = first; i < last; i++) {
      while (block + 1 < blocks.length && blocks[block + 1].center < i) block++;
      const a = blocks[block], b = blocks[Math.min(block + 1, blocks.length - 1)];
      const blend = b.center === a.center ? 0 : Math.max(0, Math.min(1, (i - a.center) / (b.center - a.center)));
      residual[i - first] = values[i] - (a.baseline + blend * (b.baseline - a.baseline));
    }

    // Search maxima in 10-ms bins, then suppress neighbors within 100 ms.
    // The retained index is always a real signal sample, not a bin center.
    const peakBinSize = Math.max(1, Math.round(Math.min(0.01, interval / 50) * fs));
    const peaks = [];
    for (let i = first; i < last; i += peakBinSize) {
      const j = Math.min(last, i + peakBinSize);
      let peakIndex = i;
      for (let k = i + 1; k < j; k++) if (residual[k - first] > residual[peakIndex - first]) peakIndex = k;
      peaks.push({ peakIndex, excursion: residual[peakIndex - first] });
    }
    const radius = Math.max(1, Math.ceil(Math.min(0.1, interval / 8) * fs / peakBinSize));
    const maxima = [];
    for (let i = 0; i < peaks.length; i++) {
      const p = peaks[i];
      if (p.excursion <= 0) continue;
      let keep = true;
      for (let j = Math.max(0, i - radius); j <= Math.min(peaks.length - 1, i + radius); j++) {
        if (j !== i && (peaks[j].excursion > p.excursion || (peaks[j].excursion === p.excursion && j < i))) { keep = false; break; }
      }
      if (keep) maxima.push(p);
    }
    // This internal threshold is used only to find a repeatable stimulation
    // train for baseline estimation. It never replaces the user's EJP trigger.
    const upperExcursion = quantile(maxima.map(p => p.excursion), 0.95) || 0;
    const minimumExcursion = Math.max(0.25, upperExcursion * 0.35);
    const candidates = maxima.filter(p => p.excursion >= minimumExcursion);
    const tolerance = Math.max(0.02, interval * 0.05);
    const lengths = new Int32Array(candidates.length), scores = new Float64Array(candidates.length);
    const previous = new Int32Array(candidates.length).fill(-1);
    let best = -1;
    for (let i = 0; i < candidates.length; i++) {
      lengths[i] = 1; scores[i] = Math.log1p(candidates[i].excursion);
      for (let j = i - 1; j >= 0; j--) {
        const distance = (candidates[i].peakIndex - candidates[j].peakIndex) / fs;
        if (distance > interval + tolerance) break;
        if (distance < interval - tolerance) continue;
        const length = lengths[j] + 1;
        const score = scores[j] + Math.log1p(candidates[i].excursion) - Math.abs(distance - interval) / interval;
        if (length > lengths[i] || (length === lengths[i] && score > scores[i])) {
          lengths[i] = length; scores[i] = score; previous[i] = j;
        }
      }
      if (best < 0 || lengths[i] > lengths[best] || (lengths[i] === lengths[best] && scores[i] > scores[best])) best = i;
    }
    const train = [];
    if (best >= 0 && lengths[best] >= 3) {
      for (let i = best; i >= 0; i = previous[i]) train.push(candidates[i]);
      train.reverse();
    }
    const sampleWindow = { beforePeakMs: 120, endBeforePeakMs: 30 };
    const eventBaselines = [];
    for (const peak of train) {
      const baselineStart = peak.peakIndex - Math.round(0.12 * fs);
      const baselineEnd = peak.peakIndex - Math.round(0.03 * fs);
      // Never invent missing pre-event context at a selected range boundary.
      if (baselineStart < first || baselineEnd <= baselineStart) continue;
      eventBaselines.push({ peakIndex: peak.peakIndex, peakTime: t0 + peak.peakIndex / fs,
        baseline: average(values, baselineStart, baselineEnd), startIndex: baselineStart,
        endIndex: baselineEnd, excursion: peak.excursion });
    }
    const warnings = [];
    let baseline, method, confidence, baselineRange;
    if (eventBaselines.length >= 3) {
      const eventValues = eventBaselines.map(e => e.baseline);
      baseline = quantile(eventValues, 0.5);
      baselineRange = [Math.min(...eventValues), Math.max(...eventValues)];
      method = 'median-of-pre-stimulus-means';
      confidence = eventBaselines.length >= 8 ? 'high' : 'medium';
      if (baselineRange[1] - baselineRange[0] > Math.max(2, 0.1 * quantile(eventBaselines.map(e => e.excursion), 0.5)))
        warnings.push('자극 전 baseline 변동이 큽니다. 자동으로 정한 공통 baseline을 파형에서 확인하세요.');
    } else {
      baseline = quantile(blocks.map(b => b.baseline), 0.5);
      baselineRange = [quantile(blocks.map(b => b.baseline), 0.1), quantile(blocks.map(b => b.baseline), 0.9)];
      method = 'median-of-block-medians-fallback'; confidence = 'low';
      warnings.push('규칙적인 EJP 자극열을 충분히 찾지 못해 구간의 대표 전압으로 baseline을 추정했습니다. 파형에서 확인하고 필요하면 수정하세요.');
    }
    return { baseline, method, confidence, warnings,
      source: filteredOptional == null ? 'raw' : 'filtered', sampleWindow,
      eventCount: eventBaselines.length, eventBaselines, candidateCount: candidates.length,
      trainCandidateCount: train.length, searchRange: { start, end: stop }, baselineRange,
      detectionDiagnostics: { blockDurationMs: blockSize / fs * 1000, peakBinMs: peakBinSize / fs * 1000,
        minimumExcursion, stimulusInterval: interval, intervalTolerance: tolerance },
      note: 'One baseline for this recording. Estimated peaks only select baseline windows; final EJP detection still uses the configured trigger.' };
  }
  return { estimate };
});
