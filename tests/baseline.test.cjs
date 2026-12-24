'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Baseline = require('../baseline.js');
const Analysis = require('../analysis.js');

function makeRecording({ seconds = 74, fs = 2000, baseline = -80, startTime = 0, drift = 0, peaks = null } = {}) {
  const values = new Float64Array(Math.round(seconds * fs));
  for (let i = 0; i < values.length; i++) values[i] = baseline + drift * i / fs + 0.006 * Math.sin(i * .69);
  for (const relativeTime of peaks || Array.from({ length: 30 }, (_, i) => 8 + 2 * i)) {
    const first = Math.max(0, Math.floor((relativeTime - .12) * fs));
    const last = Math.min(values.length, Math.ceil((relativeTime + .12) * fs));
    for (let i = first; i < last; i++) values[i] += 24 * Math.exp(-Math.pow((i / fs - relativeTime) / .01, 2) / 2);
  }
  return { voltage: values, sampleRate: fs, dt: 1 / fs, startTime, duration: seconds, units: 'mV', isContinuous: true };
}
function estimate(rec, options = {}) {
  return Baseline.estimate(rec, options, Analysis.gaussianFilter(rec.voltage, rec.sampleRate, 120));
}
function close(a, b, tol = 0.01) { assert.ok(Math.abs(a - b) <= tol, `${a} differs from ${b} by more than ${tol}`); }

test('automatic baseline estimation remains independent of the EJP voltage limit', () => {
  for (const value of [-90, -55, -45]) {
    const rec = makeRecording({ baseline: value });
    const before = rec.voltage.slice();
    const result = estimate(rec);
    assert.equal(result.eventCount, 30);
    assert.equal(result.method, 'median-of-pre-stimulus-means');
    assert.equal(result.confidence, 'high');
    close(result.baseline, value);
    assert.equal(Analysis.analyzeEJP(rec, { baseline: result.baseline, trigger: 13.91 }).count, value < -50 ? 30 : 0);
    assert.deepEqual(rec.voltage, before);
    if (value === -90) assert.equal(Analysis.analyzeEJP(rec, { baseline: -67.06, trigger: 13.91, detectionMode:0 }).count, 0);
  }
});

test('baseline estimation is voltage-offset invariant and independent between calls', () => {
  const rec = makeRecording({ drift: .025 });
  const a = estimate(rec);
  const shifted = { ...rec, voltage: Float64Array.from(rec.voltage, v => v + 117.25) };
  const b = estimate(shifted), again = estimate(rec);
  close(b.baseline - a.baseline, 117.25, 1e-9);
  assert.deepEqual(b.eventBaselines.map(e => e.peakIndex), a.eventBaselines.map(e => e.peakIndex));
  close(again.baseline, a.baseline, 1e-12);
});

test('initial/end electrode artifacts and isolated large waveform do not select the wrong baseline', () => {
  const rec = makeRecording({ seconds: 94, baseline: -73, peaks: Array.from({ length: 30 }, (_, i) => 30 + 2 * i) });
  rec.voltage.fill(-110, 0, 500);
  rec.voltage.fill(5, rec.voltage.length - 2000);
  const i = Math.round(12.3 * rec.sampleRate);
  for (let j = -100; j <= 100; j++) rec.voltage[i + j] += 60 * Math.exp(-j * j / 300);
  const result = estimate(rec);
  assert.equal(result.eventCount, 30);
  assert.ok(result.eventBaselines.every(e => e.peakTime >= 29.99 && e.peakTime <= 88.01));
  close(result.baseline, -73);
});

test('uses actual sampling rate and nonzero recording start', () => {
  for (const fs of [500, 1000, 4000]) {
    const rec = makeRecording({ fs, baseline: -62.3, startTime: 11.5, seconds: 16, peaks: [2, 4, 6, 8, 10, 12] });
    const result = estimate(rec);
    assert.equal(result.eventCount, 6);
    assert.equal(result.confidence, 'medium');
    close(result.baseline, -62.3);
    close(result.eventBaselines[0].peakTime, 13.5, 1 / fs);
    assert.deepEqual(result.searchRange, { start: 11.5, end: 27.5 });
  }
});

test('one representative common baseline is returned for drifting recordings, with diagnostics', () => {
  const rec = makeRecording({ drift: .05 });
  const result = estimate(rec);
  assert.equal(result.eventCount, 30);
  const middlePeak = (8 + 66) / 2;
  close(result.baseline, -80 + .05 * (middlePeak - .075), .01);
  assert.ok(result.baselineRange[1] - result.baselineRange[0] > 2);
  assert.ok(result.warnings.some(message => message.includes('변동')));
  for (const e of result.eventBaselines) {
    assert.equal(e.endIndex - e.startIndex, 180);
    assert.equal(e.peakIndex - e.startIndex, 240);
  }
});

test('honors a supplied search range and does not include another train outside it', () => {
  const rec = makeRecording({ seconds: 40, baseline: -80, peaks: [2, 4, 6, 8, 10, 22, 24, 26, 28, 30] });
  for (let i = 20 * rec.sampleRate; i < rec.voltage.length; i++) rec.voltage[i] += 20;
  const result = estimate(rec, { rangeStart: 21, rangeEnd: 32 });
  assert.equal(result.eventCount, 5);
  close(result.baseline, -60);
  assert.ok(result.eventBaselines.every(e => e.peakTime >= 22 && e.peakTime <= 30));
  assert.deepEqual(result.searchRange, { start: 21, end: 32 });
});

test('flat/no-event recordings return a low-confidence robust fallback rather than a fixed voltage', () => {
  for (const baseline of [-85, 0, 15]) {
    const rec = makeRecording({ seconds: 4, baseline, peaks: [] });
    const result = estimate(rec);
    close(result.baseline, baseline, .005);
    assert.equal(result.eventCount, 0);
    assert.equal(result.confidence, 'low');
    assert.equal(result.method, 'median-of-block-medians-fallback');
    assert.ok(result.warnings.length > 0);
  }
});

test('does not force the expected count and describes whether filtered or raw data was supplied', () => {
  const rec = makeRecording({ seconds: 12, peaks: [2, 4, 6, 8] });
  const result = Baseline.estimate(rec, { expectedCount: 30 });
  assert.equal(result.eventCount, 4);
  assert.equal(result.source, 'raw');
  assert.equal(estimate(rec).source, 'filtered');
  close(result.baseline, -80);
});

test('validates malformed input and does not invent a clipped pre-event window', () => {
  assert.throws(() => Baseline.estimate(null));
  assert.throws(() => Baseline.estimate({ voltage: [1], sampleRate: 2000 }));
  const rec = makeRecording({ seconds: 10, peaks: [.08, 2.08, 4.08, 6.08] });
  assert.throws(() => Baseline.estimate({ ...rec, isContinuous: false }));
  assert.throws(() => Baseline.estimate(rec, { rangeStart: -1 }));
  assert.throws(() => Baseline.estimate(rec, { rangeEnd: 20 }));
  assert.throws(() => Baseline.estimate(rec, { stimulusInterval: 0 }));
  assert.throws(() => Baseline.estimate(rec, {}, new Float64Array(2)));
  const bad = { ...rec, voltage: rec.voltage.slice() }; bad.voltage[400] = NaN;
  assert.throws(() => Baseline.estimate(bad));
  const result = estimate(rec);
  assert.ok(result.eventBaselines.every(e => e.startIndex >= 0 && e.endIndex > e.startIndex));
});
