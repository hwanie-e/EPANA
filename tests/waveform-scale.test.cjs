'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {harness, syntheticRecording} = require('./app-harness.cjs');

function plotHarness(options = {}) {
  const h = harness({...options, expose:['drawWaveform', 'plotGeometry', 'moveView']});
  const ticks = [];
  const context = new Proxy({
    clearRect() { ticks.length = 0; },
    fillText(value, x) { if (x === 52) ticks.push(Number(value)); },
  }, {get:(target, key) => target[key] || (() => {})});
  h.element('waveform').getBoundingClientRect = () => ({left:0, top:0, width:800, height:315});
  h.element('waveform').getContext = () => context;
  return {...h, ticks};
}

function checkScale(h, baseline, span) {
  h.app.drawWaveform();
  const geometry = h.app.plotGeometry.waveform;
  assert.equal(h.ticks.length, 5);
  assert.ok(Math.abs(h.ticks[4] - h.ticks[0] - span) < 1e-9);
  assert.ok(Math.abs(geometry.y(baseline + span * .8) - geometry.top) < 1e-9);
  assert.ok(Math.abs(geometry.y(baseline - span * .2) - geometry.h + geometry.bottom) < 1e-9);
}

test('the default window is five seconds and mEJP scale stays at five mV while panning', () => {
  const h = plotHarness();
  assert.equal(h.app.S.viewWidth, 5);
  assert.equal(h.element('view-width').value, '5');
  const baseline = h.app.S.settings.ejp.baseline;
  checkScale(h, baseline, 5);
  h.app.moveView(1);
  checkScale(h, baseline, 5);
  h.app.S.viewStart = 63.5;
  h.app.S.viewWidth = 1;
  checkScale(h, baseline, 5);
  assert.ok(h.app.plotGeometry.waveform.y(h.app.S.recording.voltage[128000]) < 20,
    'Large signals are clipped instead of expanding the fixed mEJP scale');
});

test('EJP scale is forty mV and event selection or individual baseline edits cannot resize it', () => {
  const h = plotHarness();
  const {app, element} = h;
  app.S.mode = 'ejp';
  app.S.viewStart = 63.5;
  app.S.selectedId = app.S.ejp.events[0].id;
  const baseline = app.S.settings.ejp.baseline;
  checkScale(h, baseline, 40);
  element('baseline-value').value = app.S.ejp.events[0].baseline + .1;
  app.applyBaseline();
  checkScale(h, baseline, 40);
  app.S.selectedId = app.S.ejp.events[1].id;
  checkScale(h, baseline, 40);
  app.S.mode = 'mini';
  checkScale(h, baseline, 5);
});

test('recordings awaiting analysis use the estimated baseline and a finite fallback', () => {
  const h = plotHarness({recording:false});
  h.app.installRecording(syntheticRecording());
  assert.equal(h.app.S.settings, null);
  checkScale(h, h.app.S.baselineEstimate.baseline, 5);
  h.app.S.baselineEstimate = null;
  checkScale(h, h.app.S.recording.voltage[0], 5);
});
