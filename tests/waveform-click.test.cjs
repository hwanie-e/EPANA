'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {harness, syntheticRecording, save, asFile, clone} = require('./app-harness.cjs');

function review() {
  const h = harness({expose:['handleWaveformClick', 'plotGeometry', 'selectEvent', 'B']});
  h.app.installRecording(syntheticRecording({miniTimes:[5, 5.08, 8]}));
  h.element('mini-amplitude').value = '1';
  h.app.analyze();
  assert.equal(h.app.S.mini.events.length, 0);
  h.element('waveform').getBoundingClientRect = () => ({left:100, top:200});
  view(h);
  return h;
}

function view(h, start = 4.5) {
  h.app.S.viewStart = start;
  h.app.S.viewWidth = 1;
  h.app.plotGeometry.waveform = {
    left:60, right:14, top:20, bottom:34, w:674, h:315,
    start, end:start + 1,
    x:time => 60 + (time - start) * 600,
    y:voltage => 160 - (voltage + 67.06) * 100,
  };
}

function click(h, time, y = 150) {
  h.app.handleWaveformClick({
    clientX:100 + h.app.plotGeometry.waveform.x(time),
    clientY:200 + y,
  });
}

test('waveform clicks add directly after session restore and survive save, reload and undo', async () => {
  const h = review();
  await h.app.loadSession(asFile(save(h)));
  click(h, 5.003);
  const event = h.app.S.mini.events[0];
  assert.equal(h.app.S.mini.events.length, 1);
  assert.equal(event.source, 'manual');
  assert.equal(event.accepted, true);
  assert.ok(Math.abs(event.time - 5) < .001);
  assert.ok(event.amplitude > 0);
  assert.equal(h.app.S.unsaved, true);
  const session = save(h);
  h.app.undo();
  assert.equal(h.app.S.mini.events.length, 0);
  await h.app.loadSession(asFile(session));
  assert.deepEqual(clone(h.app.S.mini.events), session.events.mini);
});

test('accepted and excluded marker clicks select without adding or changing acceptance', () => {
  const h = review();
  click(h, 5);
  const event = h.app.S.mini.events[0];
  for (const accepted of [true, false]) {
    h.app.toggleEvent(event.id, accepted);
    save(h);
    const before = clone(h.app.S.mini.events);
    const auditLength = h.app.S.audit.length;
    h.app.S.selectedId = null;
    click(h, event.time + .003, h.app.plotGeometry.waveform.y(event.peak) - 2);
    assert.equal(h.app.S.selectedId, event.id);
    assert.deepEqual(clone(h.app.S.mini.events), before);
    assert.equal(h.app.S.audit.length, auditLength);
    assert.equal(h.app.S.unsaved, false);
  }
});

test('adding nearby peaks and reselecting a duplicate keep the waveform window fixed', () => {
  const h = review();
  const {S} = h.app;
  for (const [time, count, index] of [[5, 1, 0], [5.08, 2, 1], [5, 2, 0]]) {
    // Click below the marker so repeat clicks go through peak snapping.
    click(h, time, 220);
    assert.equal(S.mini.events.length, count);
    assert.ok(Math.abs(S.mini.events[index].time - time) < .001);
    assert.equal(S.selectedId, S.mini.events[index].id);
    assert.equal(S.viewStart, 4.5);
    assert.equal(S.viewWidth, 1);
  }
  assert.equal(S.undo.length, 2);
  assert.equal(h.confirms.length, 0, 'manual peaks below the automatic minimum are accepted directly');
});

test('typed times and event list selections still navigate to their peaks', () => {
  const h = review();
  const {S} = h.app;
  click(h, 5);
  h.app.addMini(8);
  assert.equal(S.viewStart, S.mini.events[1].time - .35);
  h.app.selectEvent(S.mini.events[0].id);
  assert.equal(S.viewStart, S.mini.events[0].time - .35);
  h.app.addMini(8);
  assert.equal(S.viewStart, S.mini.events[1].time - .35);
});

test('EJP waveform clicks select existing events without adding mEJPs', () => {
  const h = review();
  h.app.S.mode = 'ejp';
  view(h, 63.5);
  h.app.S.selectedId = null;
  const before = clone(h.app.S.ejp.events);
  click(h, 64.003);
  assert.equal(h.app.S.selectedId, h.app.S.ejp.events[0].id);
  click(h, 64.3);
  assert.deepEqual(clone(h.app.S.ejp.events), before);
  assert.equal(h.app.S.mini.events.length, 0);
});

test('axis and canvas margin clicks have no editing side effects', () => {
  const h = review();
  view(h, 5);
  for (const [x, y] of [[59, 150], [661, 150], [60, 19], [60, 282]]) {
    h.app.handleWaveformClick({clientX:100 + x, clientY:200 + y});
  }
  assert.equal(h.app.S.mini.events.length, 0);
  assert.equal(h.app.S.audit.length, 0);
  assert.equal(h.element('error').textContent, '');
});

test('busy, importing and failed analysis states cannot add through the waveform', () => {
  const h = review();
  h.app.S.busy = true;
  click(h, 5);
  h.app.S.busy = false;
  h.app.B.importing = true;
  click(h, 5);
  h.app.B.importing = false;
  h.app.B.currentId = 'failed';
  h.app.B.records.push({id:'failed', stage:'analysis-failed'});
  click(h, 5);
  assert.equal(h.app.S.mini.events.length, 0);
  assert.equal(h.app.S.audit.length, 0);
  h.app.B.records[0].stage = 'ready';
  h.app.S.mini = null;
  click(h, 5);
  assert.equal(h.app.S.audit.length, 0);
});

test('direct clicks retain the mEJP analysis interval restriction', () => {
  const h = review();
  view(h, 2.5);
  click(h, 2.99);
  assert.equal(h.app.S.mini.events.length, 0);
  assert.match(h.element('error').textContent, /분석 구간 안/);
});
