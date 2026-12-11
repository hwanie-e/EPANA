'use strict';
// Compare the two EJP detection modes without modifying the input recording.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {parseArgs} = require('node:util');
const IO = require('../io.js');
const Analysis = require('../analysis.js');
const Baseline = require('../baseline.js');

const usage = 'Usage: node validation/ejp-adaptive.cjs INPUT.txt [--start SECONDS --end SECONDS] [--out REPORT.json]';

function extent(values) {
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const value of values) {
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
  }
  return values.length ? [minimum, maximum] : null;
}

function summarize(result, recording, range) {
  const events = result.events;
  const first = Math.max(0, Math.ceil((range.start - recording.startTime) * recording.sampleRate));
  const last = Math.min(recording.voltage.length, Math.ceil((range.end - recording.startTime) * recording.sampleRate));
  const longest = events.reduce((best, event) => !best || event.durationMs > best.durationMs ? event : best, null);
  return {
    detectionMode: result.settings.detectionMode,
    count: events.length,
    acceptedCount: events.filter(event => event.accepted !== false).length,
    meanAcceptedAmplitude_mV: result.mean,
    amplitudeRange_mV: extent(events.map(event => event.amplitude)),
    localAmplitudeBelow1mVCount: events.filter(event => event.amplitude < 1).length,
    durationRange_ms: extent(events.map(event => event.durationMs)),
    longestThresholdSegment: longest ? {
      start_s: longest.startTime,
      end_s: longest.endTime,
      peak_s: longest.time,
      duration_ms: longest.durationMs,
    } : null,
    detectionBaselineRange_mV: result.baselineTrace
      ? extent(result.baselineTrace.subarray(first, last))
      : [result.settings.baseline, result.settings.baseline],
    threshold_mV: result.threshold,
    baselineTracking: result.baselineTracking ? {
      method: result.baselineTracking.method,
      window_ms: result.baselineTracking.windowMs,
      step_ms: result.baselineTracking.stepMs,
      edgeContext: result.baselineTracking.edgeContext,
      rapidChangeCount: result.baselineTracking.rapidChanges.filter(change => change.endIndex >= first && change.startIndex < last).length,
    } : null,
    peakTimes_s: events.map(event => event.time),
    warnings: result.warnings,
  };
}

function compareScope(recording, filtered, range, name) {
  const options = {...Analysis.EJP_DEFAULTS, rangeStart:range.start, rangeEnd:range.end};
  const estimate = Baseline.estimate(recording, options, filtered);
  options.baseline = Math.round(estimate.baseline * 100) / 100;
  const fixed = Analysis.analyzeEJP(recording, {...options, detectionMode:0});
  const adaptive = Analysis.analyzeEJP(recording, {...options, detectionMode:1});
  const fixedByPeak = new Map(fixed.events.map(event => [event.peakIndex, event]));
  const adaptiveByPeak = new Map(adaptive.events.map(event => [event.peakIndex, event]));
  const shared = adaptive.events.filter(event => fixedByPeak.has(event.peakIndex));
  return {
    name,
    range_s: range,
    fixedBaselineEstimate: {
      baseline_mV: estimate.baseline,
      roundedBaseline_mV: options.baseline,
      method: estimate.method,
      confidence: estimate.confidence,
      baselineRange_mV: estimate.baselineRange,
      baselineWindowCount: estimate.eventCount,
      warnings: estimate.warnings,
    },
    fixed: summarize(fixed, recording, range),
    adaptive: summarize(adaptive, recording, range),
    comparison: {
      matching: 'Identical peak sample index',
      sharedPeakCount: shared.length,
      maximumSharedAmplitudeDifference_mV: shared.length
        ? shared.reduce((maximum, event) => Math.max(maximum, Math.abs(event.amplitude - fixedByPeak.get(event.peakIndex).amplitude)), 0)
        : null,
      fixedOnlyPeakTimes_s: fixed.events.filter(event => !adaptiveByPeak.has(event.peakIndex)).map(event => event.time),
      adaptiveOnlyPeakTimes_s: adaptive.events.filter(event => !fixedByPeak.has(event.peakIndex)).map(event => event.time),
    },
  };
}

function main() {
  const {values, positionals} = parseArgs({
    options: {
      start: {type:'string'},
      end: {type:'string'},
      out: {type:'string'},
      help: {type:'boolean', short:'h'},
    },
    allowPositionals: true,
  });
  if (values.help) {
    process.stdout.write(usage + '\nInput times must be in seconds. The whole recording is always compared.\n');
    return;
  }
  if (positionals.length !== 1) throw new Error(usage);
  if ((values.start === undefined) !== (values.end === undefined)) throw new Error('Supply both --start and --end.');
  let requestedRange = null;
  if (values.start !== undefined) {
    const start = Number(values.start);
    const end = Number(values.end);
    if (!values.start.trim() || !values.end.trim() || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new Error('The requested range requires finite seconds with end greater than start.');
    }
    requestedRange = {start, end};
  }
  const input = fs.realpathSync(positionals[0]);
  if (values.out !== undefined) {
    if (!values.out.trim()) throw new Error('--out requires a file path.');
    const destination = fs.existsSync(values.out) ? fs.realpathSync(values.out) : path.resolve(values.out);
    if (destination === input) throw new Error('The output path must differ from the input recording.');
    if (fs.existsSync(destination)) {
      const sourceInfo = fs.statSync(input);
      const destinationInfo = fs.statSync(destination);
      if (sourceInfo.dev === destinationInfo.dev && sourceInfo.ino === destinationInfo.ino) {
        throw new Error('The output path refers to the input recording.');
      }
    }
  }
  const bytes = fs.readFileSync(input);
  const recording = IO.parseText(bytes.toString('utf8'), {name:path.basename(input), timeUnit:'s'});
  const wholeRange = {start:recording.startTime, end:recording.startTime + recording.duration};
  if (requestedRange && (requestedRange.start < wholeRange.start || requestedRange.end > wholeRange.end)) {
    throw new Error('The requested range lies outside the retained continuous recording.');
  }
  const filtered = Analysis.gaussianFilter(recording.voltage, recording.sampleRate, Analysis.EJP_DEFAULTS.cutoffHz);
  const scopes = [compareScope(recording, filtered, wholeRange, 'whole-recording')];
  if (requestedRange) scopes.push(compareScope(recording, filtered, requestedRange, 'requested-range'));
  const report = {
    engineVersion: Analysis.VERSION,
    source: {
      filename: path.basename(input),
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      sampleRate_Hz: recording.sampleRate,
      retainedSamples: recording.voltage.length,
      duration_s: recording.duration,
      continuity: recording.continuity,
    },
    settings: {
      cutoff_Hz: Analysis.EJP_DEFAULTS.cutoffHz,
      trigger_mV: Analysis.EJP_DEFAULTS.trigger,
      amplitudeMode: Analysis.EJP_DEFAULTS.amplitudeMode,
      expectedCount: Analysis.EJP_DEFAULTS.expectedCount,
      stimulusInterval_s: Analysis.EJP_DEFAULTS.stimulusInterval,
      stimulusTimingGate: false,
    },
    interpretation: 'Comparison of candidate detection on the supplied recording. No labeled ground truth was supplied. A requested range is an explicit user restriction. Counts and stimulus intervals are diagnostic checks.',
    scopes,
  };
  const output = JSON.stringify(report, null, 2) + '\n';
  if (values.out !== undefined) fs.writeFileSync(values.out, output);
  else process.stdout.write(output);
}

try {
  main();
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
