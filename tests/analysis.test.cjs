'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../analysis.js');

function recording(seconds = 6, baseline = -67, fs = 2000, startTime = 0) {
  return { voltage: new Float64Array(Math.round(seconds * fs)).fill(baseline),
    sampleRate: fs, dt: 1 / fs, startTime, duration: seconds, isContinuous: true };
}
function close(a, b, tolerance = 1e-9) { assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b} (tolerance ${tolerance})`); }
function addMini(rec, peakTime, amplitude, rise = 6, decay = 25) {
  const latency = Math.log(decay / rise) / (1 / rise - 1 / decay);
  const peak = Math.exp(-latency / decay) - Math.exp(-latency / rise);
  for (let i = 0; i < rec.voltage.length; i++) {
    const u = (rec.startTime + i / rec.sampleRate - peakTime) * 1000 + latency;
    if (u > 0) rec.voltage[i] += amplitude * (Math.exp(-u / decay) - Math.exp(-u / rise)) / peak;
  }
}

test('Gaussian has 17 normalized, symmetric nonnegative taps and expected 120-Hz response', () => {
  const k = A.gaussianKernel(2000, 120);
  assert.equal(k.coefficients.length, 17);
  close(k.coefficients.reduce((a, b) => a + b, 0), 1);
  let response = 0;
  for (let j = 0; j < k.coefficients.length; j++) {
    close(k.coefficients[j], k.coefficients[k.coefficients.length - 1 - j]);
    assert.ok(k.coefficients[j] >= 0);
    response += k.coefficients[j] * Math.cos(2 * Math.PI * 120 / 2000 * (j - k.radius));
  }
  close(response, Math.SQRT1_2, 0.001);
  assert.throws(() => A.gaussianKernel(2000, 1000));
});

test('Gaussian preserves DC and does not mutate input', () => {
  const y = new Float64Array(200).fill(-68.25), copy = y.slice();
  const filtered = A.gaussianFilter(y, 2000, 120);
  for (const value of filtered) close(value, -68.25);
  assert.deepEqual(y, copy);
  const pulse = new Float64Array(200); pulse[100] = 1;
  const result = A.gaussianFilter(pulse, 2000, 120);
  close(result.reduce((a, b) => a + b, 0), 1);
  assert.ok(Math.min(...result) >= 0);
});

test('legacy EJP mode preserves configured global baseline, incomplete tail handling and count warnings', () => {
  const rec = recording(7);
  for (const center of [0.8, 2.8, 4.8]) {
    for (let i = 0; i < rec.voltage.length; i++) {
      const t = i / rec.sampleRate - center;
      rec.voltage[i] += 10 * Math.exp(-t * t / (2 * 0.01 * 0.01));
    }
  }
  rec.voltage.fill(-30, Math.round(6.5 * rec.sampleRate));
  const original = rec.voltage.slice();
  const result = A.analyzeEJP(rec, { baseline: -66, trigger: 3, expectedCount: 3, amplitudeMode:0, detectionMode:0 });
  assert.equal(result.events.length, 3);
  for (const e of result.events) {
    assert.equal(e.baseline, -66);
    close(e.amplitude, result.filtered[e.peakIndex] + 66);
  }
  assert.ok(result.warnings.some(x => x.includes('미완료')));
  assert.equal(result.intervalErrors.length, 0);
  assert.deepEqual(rec.voltage, original);
  const mismatch = A.analyzeEJP(rec, { baseline: -66, trigger: 3, expectedCount: 30, detectionMode:0 });
  assert.equal(mismatch.events.length, 3);
  assert.ok(mismatch.warnings.some(x => x.includes('예상 30')));
});

test('EJP ignores a crossing already in progress at the search start', () => {
  const rec = recording(2);
  rec.voltage.fill(-40, 0, 400);
  const result = A.analyzeEJP(rec, { baseline: -67, trigger: 10, expectedCount: 1, detectionMode:0 });
  assert.equal(result.count, 0);
  assert.ok(result.warnings.some(x => x.includes('시작점')));
});

test('EJP reported peaks remain filtered even when the raw peak is sharper', () => {
  const rec = recording(2);
  for (let i = 0; i < rec.voltage.length; i++) {
    const t = i / rec.sampleRate - 1;
    rec.voltage[i] += 12 * Math.exp(-t * t / (2 * .012 * .012));
  }
  rec.voltage[2000] += 0.8;
  const filtered = A.analyzeEJP(rec, { baseline: -67, trigger: 5, expectedCount: 1 });
  assert.equal(filtered.events.length, 1);
  assert.ok(filtered.events[0].amplitude < 12.8);
  close(filtered.events[0].peak, filtered.filtered[filtered.events[0].peakIndex]);
  assert.equal(filtered.events[0].amplitudeSource, 'filtered');
});

test('new EJP analyses discard baseline values at or above -50 mV in both detection modes', () => {
  for (const detectionMode of [0,1]) for (const baseline of [-50.000000001,-50,-49.9]) {
    const rec=recording(3,baseline);
    for(let i=0;i<rec.voltage.length;i++)rec.voltage[i]+=8*Math.exp(-.5*((i/rec.sampleRate-1.5)/.012)**2);
    const options={baseline,detectionMode,expectedCount:1};
    const legacy=A.analyzeEJP(rec,{...options,rejectHighDetectionBaseline:0});
    assert.equal(legacy.count,1);
    const result=A.analyzeEJP(rec,options);
    assert.deepEqual(result.filtered,legacy.filtered);
    if(baseline < -50) {
      assert.equal(result.count,1);
      assert.equal(result.events[0].amplitude,legacy.events[0].amplitude);
      assert.ok(result.events[0].peak > -50,'Peak voltage is not the exclusion criterion');
    } else {
      assert.equal(result.count,0);
      assert.deepEqual(result.events,[]);
      assert.deepEqual(result.intervalErrors,[]);
      assert.equal(result.mean,null);
      assert.ok(!result.warnings.some(w=>/기각|baseline|artifact|자극 간격/.test(w)));
    }
  }
});

test('fixed detection baseline, rather than local amplitude baseline, determines eligibility', () => {
  const rec=recording(3,-60);
  for(let i=0;i<rec.voltage.length;i++)rec.voltage[i]+=20*Math.exp(-.5*((i/rec.sampleRate-1.5)/.012)**2);
  const options={baseline:-50,detectionMode:0,expectedCount:1};
  const legacy=A.analyzeEJP(rec,{...options,rejectHighDetectionBaseline:0});
  assert.equal(legacy.count,1);
  assert.ok(legacy.events[0].baseline < -59);
  assert.equal(A.analyzeEJP(rec,options).count,0);
});

test('excluded baseline regions produce no incomplete-crossing or boundary warnings', () => {
  const rec=recording(3,-45);
  rec.voltage.fill(-35,0,100);
  rec.voltage.fill(-35,rec.voltage.length-100);
  for(const detectionMode of [0,1]) {
    const options={baseline:-45,detectionMode};
    const result=A.analyzeEJP(rec,options);
    assert.equal(result.count,0);
    assert.ok(!result.warnings.some(w=>/시작점|미완료|artifact|기각/.test(w)));
    const legacy=A.analyzeEJP(rec,{...options,rejectHighDetectionBaseline:0});
    assert.ok(legacy.warnings.some(w=>w.includes('시작점')));
    assert.ok(legacy.warnings.some(w=>w.includes('미완료')));
  }
});

test('manual EJP measurement retains the inclusive baseline defense for restored events', () => {
  const rec=recording(3,-50);
  for(let i=0;i<rec.voltage.length;i++)rec.voltage[i]+=8*Math.exp(-.5*((i/rec.sampleRate-1.5)/.012)**2);
  for(const detectionMode of [0,1]) {
    const options={baseline:-50,detectionMode,rejectHighDetectionBaseline:0};
    const legacy=A.analyzeEJP(rec,options),event=legacy.events[0];
    const guarded=A.measureEJP(rec,event,{...options,rejectHighDetectionBaseline:1},{filtered:legacy.filtered,baselineOverride:-70});
    assert.equal(guarded.accepted,false);
    assert.ok(guarded.flags.includes('ejp-high-detection-baseline'));
    assert.equal(guarded.peakIndex,event.peakIndex);
    assert.equal(guarded.baseline,-70);
    assert.equal(A.exceedsEJPBaselineLimit(event.detectionBaseline,options),false);
  }
});

test('manual mini measurement uses the raw peak and exact fixed baseline window', () => {
  const rec = recording(1, -68);
  const i = 1000;
  for (let j = i - 50; j < i - 42; j++) rec.voltage[j] = -67.8 + (j - (i - 50)) * 0.01;
  rec.voltage[i - 1] = -67.2; rec.voltage[i] = -67; rec.voltage[i + 1] = -67.1;
  const e = A.measureMini(rec, 0.5, { snapMs: 0 });
  assert.equal(e.peak, -67);
  assert.equal(e.peakIndex, i);
  assert.equal(e.baselineStartIndex, i - 50);
  assert.equal(e.baselineEndIndex, i - 42);
  close(e.baseline, -67.765);
  close(e.amplitude, 0.765);
  assert.equal(e.source, 'manual');
  const override = A.measureMini(rec, 0.5, { snapMs: 0, baselineOverride: -67.1 });
  close(override.amplitude, 0.1);
  assert.ok(override.flags.includes('below-minimum-amplitude'));
  assert.ok(override.flags.includes('manual-baseline'));
  assert.equal(override.accepted, true); // UI explicitly confirms manual overrides.
  assert.equal(override.manualOverride, true);
});

test('mini detector finds known synaptic shapes, preserves raw voltage, and uses actual duration', () => {
  const rec = recording(2, -68);
  addMini(rec, 0.6, 0.8); addMini(rec, 1.3, 1.1);
  for (let i = 0; i < rec.voltage.length; i++) rec.voltage[i] += 0.008 * Math.sin(i * 0.65);
  const input = rec.voltage.slice();
  const result = A.analyzeMini(rec, { start: 0.3, end: 1.7 });
  assert.equal(result.count, 2);
  close(result.events[0].time, 0.6, 0.002);
  close(result.events[1].time, 1.3, 0.002);
  close(result.frequency, 2 / 1.4);
  for (const e of result.events) close(e.peak, rec.voltage[e.peakIndex]);
  assert.deepEqual(rec.voltage, input);
  assert.ok(result.warnings.some(x => x.includes('실제 구간')));
});

test('manual additions can recover close events without a 120-ms refractory rule', () => {
  const rec = recording(1, -68);
  rec.voltage[1000] = -67.3; rec.voltage[1060] = -67.2;
  const first = A.measureMini(rec, 0.5, { snapMs: 0 });
  const second = A.measureMini(rec, 0.53, { snapMs: 0 });
  close(second.time - first.time, 0.03);
  assert.notEqual(first.id, second.id);
  assert.ok(first.accepted && second.accepted);
});

test('analysis rejects invalid ranges and extracted Events files', () => {
  const rec = recording(2);
  assert.throws(() => A.analyzeMini(rec, { start: 0.2, end: 3 }));
  assert.throws(() => A.analyzeMini(rec, { start: 1, end: 1 }));
  assert.throws(() => A.analyzeMini(rec, { start: 0.2, end: 1, baselineAverageMs: 30 }));
  assert.throws(() => A.analyzeEJP({ ...rec, isContinuous: false }));
  assert.throws(() => A.measureMini(rec, 2));
});

test('summaries use the same accepted mini set for amplitude and frequency', () => {
  const e = [{ amplitude: 20 }, { amplitude: 24 }, { amplitude: 99, accepted: false }];
  const m = [{ amplitude: 0.5 }, { amplitude: 1 }, { amplitude: 4, accepted: false }];
  const s = A.summarize(e, m, 60);
  assert.equal(s.ejp, 22); assert.equal(s.mejp, 0.75); assert.equal(s.ejpCount, 2); assert.equal(s.miniCount, 2);
  close(s.frequency, 2 / 60); close(s.quantalContent, 22 / 0.75);
  assert.equal(A.summarize([], [], 60).quantalContent, null);
  assert.throws(() => A.summarize(e, m, 0));
});

test('event comparison optimizes one-to-one matching rather than stealing the nearest event', () => {
  const a = [{ id: 'a', time: .004, amplitude: .5 }, { id: 'b', time: .009, amplitude: .7 }];
  const r = [{ id: 1, time: 0, amplitude: .4 }, { id: 2, time: .005, amplitude: .8 }];
  const before = JSON.stringify({ a, r });
  const c = A.compareEvents(a, r, { toleranceMs: 5 });
  assert.equal(c.matched.length, 2); assert.equal(c.precision, 1); assert.equal(c.recall, 1);
  assert.deepEqual(c.matched.map(x => [x.autoId, x.referenceId]), [['a', 1], ['b', 2]]);
  close(c.mae, .1); close(c.meanAmplitudeError, 0);
  assert.equal(JSON.stringify({ a, r }), before);
});

test('event comparison handles excluded events, unmatched lists and empty sets honestly', () => {
  const a = [{ id: 'a', time: 1, amplitude: .5 }, { id: 'b', time: 2, amplitude: .7, accepted: false }];
  const r = [{ id: 1, time: 1.02, amplitude: .4 }];
  const c = A.compareEvents(a, r);
  assert.equal(c.matched.length, 0); assert.equal(c.unmatchedAuto.length, 1); assert.equal(c.unmatchedReference.length, 1);
  assert.equal(c.precision, 0); assert.equal(c.recall, 0); assert.equal(c.mae, null);
  const empty = A.compareEvents([], []);
  assert.equal(empty.precision, null); assert.equal(empty.recall, null); assert.equal(empty.f1, null);
});
