'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {harness, syntheticRecording} = require('./app-harness.cjs');

test('arrows move by the displayed width without changing the selected event or review', () => {
  const h = harness({expose:['moveView']});
  const {app} = h;
  const selected = app.S.selectedId;
  const events = app.S.mini.events;
  app.S.viewStart = 3;
  app.S.viewWidth = 10;
  app.moveView(1);
  assert.equal(app.S.viewStart, 13);
  app.moveView(1);
  assert.equal(app.S.viewStart, 23);
  app.moveView(-1);
  assert.equal(app.S.viewStart, 13);
  app.S.viewWidth = .25;
  app.moveView(1);
  assert.equal(app.S.viewStart, 13.25);
  assert.equal(app.S.selectedId, selected);
  assert.equal(app.S.mini.events, events);
  assert.equal(app.S.unsaved, false);
  assert.equal(app.S.undo.length, 0);
});

test('window navigation works before analysis and stops at the actual recording boundaries', () => {
  const h = harness({recording:false, expose:['moveView']});
  const {app, element} = h;
  const recording = syntheticRecording();
  recording.startTime = 10;
  app.installRecording(recording);
  assert.equal(app.S.mini, null);
  app.S.viewWidth = 10;
  app.S.viewStart = 10;
  app.updateButtons();
  assert.equal(element('previous-event').disabled, true);
  assert.equal(element('next-event').disabled, false);
  app.moveView(1);
  assert.equal(app.S.viewStart, 20);
  app.S.viewStart = 68;
  app.moveView(1);
  assert.equal(app.S.viewStart, 70);
  assert.equal(element('next-event').disabled, true);
  app.moveView(1);
  assert.equal(app.S.viewStart, 70);
  app.S.viewStart = 12;
  app.moveView(-1);
  assert.equal(app.S.viewStart, 10);
  assert.equal(element('previous-event').disabled, true);
});

test('loading and importing prevent window navigation', () => {
  const {app} = harness({expose:['moveView', 'B']});
  const start = app.S.viewStart;
  app.S.busy = true;
  app.moveView(1);
  assert.equal(app.S.viewStart, start);
  app.S.busy = false;
  app.B.importing = true;
  app.moveView(-1);
  assert.equal(app.S.viewStart, start);
});
