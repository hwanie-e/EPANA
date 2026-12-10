'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const A = require('../analysis.js');
const options = {start: .1, end: 1.8};
function recording() { return {voltage: new Float64Array(4000).fill(-67), sampleRate: 2000, dt: .0005, startTime: 0, isContinuous: true}; }
function addMini(rec, time, amplitude, rise = 6, decay = 25) {
  const latency = Math.log(decay / rise) / (1 / rise - 1 / decay), peak = Math.exp(-latency / decay) - Math.exp(-latency / rise);
  for (let i = 0; i < rec.voltage.length; i++) {
    const u = (i / rec.sampleRate - time) * 1000 + latency;
    if (u > 0) rec.voltage[i] += amplitude * (Math.exp(-u / decay) - Math.exp(-u / rise)) / peak;
  }
}
function close(a, b, tolerance = 1e-10) { assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`); }

test('v2 retains clean sharp-rise/decay events near 0.25 mV without increasing the amplitude cutoff', () => {
  const rec = recording(); addMini(rec, .5, .26); addMini(rec, 1.2, 1.1);
  const original = rec.voltage.slice(), result = A.analyzeMini(rec, options);
  assert.equal(result.settings.detectorVersion, 2); assert.equal(result.settings.minAmplitude, .25);
  assert.equal(result.count, 2); close(result.events[0].amplitude, .26);
  assert.deepEqual(rec.voltage, original);
  for (const e of result.events) {
    assert.ok(Number.isFinite(e.riseCoherence)); assert.ok(Number.isFinite(e.riseSNR)); assert.ok(Number.isFinite(e.riseContrast));
  }
});

test('v2 screens rough fluctuations that passed the original long-window shape check', () => {
  const rec = recording(); addMini(rec, .8, .5);
  // Deterministic broadband-like alternating measurement noise; independent of references.
  for (let i = 0; i < rec.voltage.length; i++) rec.voltage[i] += .055 * Math.sin(i * 2.31) + .035 * Math.sin(i * 1.27);
  const old = A.analyzeMini(rec, {...options, detectorVersion: 1}), current = A.analyzeMini(rec, options);
  assert.ok(old.count >= 1, 'Synthetic fluctuation must expose the original behavior.');
  assert.equal(current.count, 0);
  assert.ok(current.candidates.some(e => e.rejectionReasons.includes('low-rise-coherence') || e.rejectionReasons.includes('weak-rise-vs-noise')));
});

test('slow baseline motion is rejected and a clean event on a modest drift is retained', () => {
  const rec = recording();
  for (let i = 0; i < rec.voltage.length; i++) rec.voltage[i] += .2 * i / rec.sampleRate + .4 * Math.sin(2 * Math.PI * .7 * i / rec.sampleRate);
  assert.equal(A.analyzeMini(rec, options).count, 0);
  addMini(rec, .8, .6);
  const result = A.analyzeMini(rec, options);
  assert.equal(result.count, 1); assert.ok(Math.abs(result.events[0].time - .8) <= .001);
});

test('shared accepted events retain the exact raw measurements across detector versions', () => {
  const rec = recording(); addMini(rec, .5, .7); addMini(rec, 1.2, 1.3);
  const old = A.analyzeMini(rec, {...options, detectorVersion: 1}), current = A.analyzeMini(rec, options);
  assert.equal(current.count, 2); assert.equal(old.count, 2);
  for (let j = 0; j < 2; j++) {
    for (const key of ['id', 'peakIndex', 'time', 'peak', 'baseline', 'amplitude', 'area', 'riseMs']) assert.equal(current.events[j][key], old.events[j][key]);
    const measured = A.measureMini(rec, current.events[j].time, {...options, snapMs: 0});
    assert.equal(measured.amplitude, current.events[j].amplitude);
  }
  const shifted = {...rec, voltage: Float64Array.from(rec.voltage, v => v + 24)};
  const shiftedResult = A.analyzeMini(shifted, options);
  assert.equal(shiftedResult.count, current.count);
  for (let j = 0; j < 2; j++) { close(shiftedResult.events[j].amplitude, current.events[j].amplitude); close(shiftedResult.events[j].time, current.events[j].time); }
});

test('close/overlapping peaks remain individually measurable and manual baseline override bypasses automatic screening', () => {
  const rec = recording(); addMini(rec, .8, .8, 3, 25); addMini(rec, .813, .55, 3, 25);
  const result = A.analyzeMini(rec, options);
  // The 15 ms automatic maximum radius is intentionally conservative; it is not a manual refractory period.
  assert.ok(result.events.filter(e => Math.abs(e.time - .8) < .04).length <= 1);
  const first = A.measureMini(rec, .8, {...options, snapMs: 1, baselineOverride: -67});
  const second = A.measureMini(rec, .813, {...options, snapMs: 1, baselineOverride: -67});
  assert.notEqual(first.peakIndex, second.peakIndex);
  for (const e of [first, second]) { assert.equal(e.accepted, true); assert.equal(e.source, 'manual'); assert.equal(e.baseline, -67); assert.equal(e.manualOverride, true); assert.ok(e.flags.includes('manual-baseline')); }
  assert.equal(second.amplitude, rec.voltage[second.peakIndex] + 67);
});

test('manual addition can recover a screened candidate without altering its peak or amplitude', () => {
  const rec = recording(); addMini(rec, .8, .5);
  for (let i = 0; i < rec.voltage.length; i++) rec.voltage[i] += .055 * Math.sin(i * 2.31) + .035 * Math.sin(i * 1.27);
  const result = A.analyzeMini(rec, options), candidate = result.candidates.find(e => e.rejectionReasons.length);
  assert.ok(candidate);
  const manual = A.measureMini(rec, candidate.time, {...options, snapMs: 0});
  assert.equal(manual.accepted, true); assert.equal(manual.amplitude, candidate.amplitude); assert.equal(manual.peak, candidate.peak); assert.equal(manual.baseline, candidate.baseline);
});

test('new screening parameters reject unsupported or nonfinite values and legacy selection bypasses them', () => {
  const rec = recording(); addMini(rec, .8, .5);
  for (const bad of [{detectorVersion: 3}, {detectorVersion: '2'}, {minRiseCoherence: NaN}, {minRiseCoherence: -1}, {minRiseContrast: Infinity}, {minRiseContrast: 2}, {minRiseSNR: -1}, {minRiseSNR: NaN}]) assert.throws(() => A.analyzeMini(rec, {...options, ...bad}));
  const legacy = A.analyzeMini(rec, {...options, detectorVersion: 1, minRiseCoherence: 1, minRiseSNR: 1e9, minRiseContrast: 1});
  assert.equal(legacy.count, 1); assert.equal(legacy.method, 'unfiltered-fixed-baseline-and-template-shape-screen');
  assert.equal(legacy.events[0].riseSNR, undefined);
});

test('one weak rise characteristic remains reviewable; prior small-event example retains at least 80% reference recall', () => {
  const rec = recording(); addMini(rec, .8, .26);
  const oneWeakCheck = A.analyzeMini(rec, {...options, minRiseSNR: 1e9});
  assert.equal(oneWeakCheck.count, 1, 'One weak noise-relative rise must not be enough to discard an otherwise clean event.');
  assert.ok(oneWeakCheck.events[0].flags.includes('weak-rise-vs-noise'));
  assert.deepEqual(oneWeakCheck.events[0].rejectionReasons, []);
  globalThis.EphysIO = require('../io.js'); require('../validation/example-data.js');
  const example = globalThis.EphysExample;
  const result = A.analyzeMini(example.recording, {...example.settings.mini, detectorVersion: 2});
  const reference = example.referenceEvents.filter(e => e.time >= 3 && e.time < 63 && e.amplitude >= .25);
  const compared = A.compareEvents(result.events, reference, {toleranceMs: 5});
  // This known example is a regression guardrail, not evidence of independent generalization.
  assert.ok(compared.recall >= .8, 'Do not regain specificity by reverting to the excessive small-event loss of the strict trial.');
  assert.ok(compared.precision >= .8);
});
