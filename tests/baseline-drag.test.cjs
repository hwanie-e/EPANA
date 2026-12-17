'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {harness, syntheticRecording, save, asFile, clone} = require('./app-harness.cjs');

function overlap() {
  const h = harness({recording:false, expose:['plotGeometry','drawWaveform','startBaselineDrag',
    'moveBaselineDrag','finishBaselineDrag','cancelBaselineDrag','handleWaveformClick','B']});
  const {app, element} = h;
  app.installRecording(syntheticRecording({miniTimes:[5,5.06,5.08]}));
  app.analyze();
  const {S} = app;
  assert.equal(S.mini.events.length,2);
  S.selectedId = S.mini.events[1].id;
  S.viewStart = 4.95;
  S.viewWidth = .25;
  const canvas = element('waveform');
  let capture;
  canvas.setPointerCapture = id => {capture = id;};
  canvas.hasPointerCapture = id => capture === id;
  canvas.releasePointerCapture = () => {capture = null;};
  canvas.getContext = () => new Proxy({}, {get:() => () => {}});
  canvas.getBoundingClientRect = () => ({left:80,top:100,width:800,height:304});
  const point = (x,y) => ({clientX:80+x,clientY:100+y,button:0,isPrimary:true,pointerId:1});
  app.drawWaveform();
  const geometry = app.plotGeometry.waveform;
  // This x is a missed, addable peak, so a synthetic click after drag would edit the recording.
  const atLine = dy => point(geometry.x(5.06),geometry.baselineY+dy);
  return {...h,canvas,point,atLine,geometry};
}

test('one baseline drag edits only the selected overlapping mEJP and survives save, undo and reload', async () => {
  const h = overlap();
  const {app,atLine,canvas} = h;
  const {S} = app;
  const before = clone(S.mini.events);
  const ejp = clone(S.ejp.events);
  app.startBaselineDrag(atLine(2));
  assert.ok(canvas.hasPointerCapture(1));
  for (const dy of [6,10,17]) app.moveBaselineDrag(atLine(dy));
  assert.deepEqual(clone(S.mini.events),before);
  assert.equal(S.undo.length,0);
  assert.equal(S.unsaved,false);
  app.finishBaselineDrag(atLine(17));
  app.handleWaveformClick(atLine(17));
  assert.equal(canvas.hasPointerCapture(1),false);
  assert.equal(S.mini.events.length,2);
  assert.deepEqual(clone(S.mini.events[0]),before[0]);
  assert.deepEqual(clone(S.ejp.events),ejp);
  const edited = S.mini.events[1];
  for(const key of ['peakIndex','time','peak','accepted','id','source']) assert.equal(edited[key],before[1][key]);
  // 15 CSS pixels over 250 pixels at 5 mV full scale.
  assert.ok(Math.abs(edited.baseline-before[1].baseline+.3)<1e-9);
  assert.equal(edited.amplitude,edited.peak-edited.baseline);
  assert.equal(edited.baselineOverridden,true);
  assert.equal(S.unsaved,true);
  assert.equal(S.undo.length,1);
  assert.equal(S.audit.length,1);
  assert.equal(S.audit[0].action,'baseline_change');
  const session = save(h);
  app.undo();
  assert.deepEqual(clone(S.mini.events),before);
  await app.loadSession(asFile(session));
  assert.deepEqual(clone(S.mini.events),session.events.mini);
});

test('invalid or cancelled drags leave no partial edit or extra click, and the next click still adds', () => {
  const {app,atLine,canvas} = overlap();
  const before = clone(app.S.mini.events);
  for (const cancel of [true,false]) {
    app.startBaselineDrag(atLine(0));
    app.moveBaselineDrag(atLine(10));
    if (cancel) app.cancelBaselineDrag();
    else app.finishBaselineDrag(atLine(-60));
    app.handleWaveformClick(atLine(10));
    assert.equal(canvas.hasPointerCapture(1),false);
    assert.deepEqual(clone(app.S.mini.events),before);
    assert.equal(app.S.audit.length,0);
  }
  const tap = atLine(0);
  app.startBaselineDrag(tap);
  app.finishBaselineDrag(tap);
  app.handleWaveformClick(tap);
  assert.equal(app.S.mini.events.length,3);
  assert.equal(app.S.audit[0].action,'manual_add');
});

test('dragging a rejected mEJP keeps it excluded and respects the shifted Y axis', () => {
  const {app,geometry,point} = overlap();
  const selected = app.S.mini.events[1];
  app.toggleEvent(selected.id,false);
  app.S.voltageOffsets.mini = .5;
  app.drawWaveform();
  const y = app.plotGeometry.waveform.baselineY;
  assert.ok(y>geometry.baselineY);
  const before = selected.baseline;
  app.startBaselineDrag(point(400,y));
  app.finishBaselineDrag(point(400,y-5));
  assert.ok(Math.abs(selected.baseline-before-.1)<1e-9);
  assert.equal(selected.accepted,false);
});

test('only visible mEJP lines in an active review can be dragged', () => {
  const {app,atLine,canvas,point} = overlap();
  const {S,B} = app;
  function blocked(event) {
    app.startBaselineDrag(event);
    assert.equal(canvas.hasPointerCapture(1),false);
  }
  blocked(atLine(15));
  S.busy = true;
  blocked(atLine(0));
  S.busy = false;
  B.importing = true;
  blocked(atLine(0));
  B.importing = false;
  S.viewStart = 10;
  app.drawWaveform();
  blocked(atLine(0));
  S.mode = 'ejp';
  S.viewStart = 63.9;
  S.selectedId = S.ejp.events[0].id;
  app.drawWaveform();
  blocked(point(400,app.plotGeometry.waveform.y(S.ejp.events[0].baseline)));
});
