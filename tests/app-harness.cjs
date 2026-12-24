'use strict';
// Runs the real app state functions in a VM with minimal form/download stubs.
// It does not automate a browser or verify visual rendering.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const IO = require('../io.js');
const Analysis = require('../analysis.js');
const Baseline = require('../baseline.js');
const Zip = require('../zip.js');

function syntheticRecording(options = {}) {
  const sampleRate = 2000, dt = 1 / sampleRate, duration = options.duration || 70;
  const voltage = new Float64Array(duration * sampleRate).fill(-67.06);
  for (const time of options.miniTimes || [5, 8, 12]) {
    const rise = .006, decay = .025;
    const latency = Math.log(decay / rise) / (1 / rise - 1 / decay);
    const peak = Math.exp(-latency / decay) - Math.exp(-latency / rise);
    for (let i = Math.max(0, Math.floor((time - latency) * sampleRate)); i < Math.min(voltage.length, (time + .4) * sampleRate); i++) {
      const u = i / sampleRate - time + latency;
      if (u > 0) voltage[i] += (options.miniAmplitude || .8) * (Math.exp(-u / decay) - Math.exp(-u / rise)) / peak;
    }
  }
  for (const time of options.ejpTimes || [64, 66, 68]) {
    for (let i = Math.max(0, Math.round((time - .1) * sampleRate)); i < Math.min(voltage.length, (time + .1) * sampleRate); i++) {
      const d = i / sampleRate - time;
      voltage[i] += 20 * Math.exp(-d * d / (2 * .01 * .01));
    }
  }
  return {name:options.name || 'session-fixture.txt', voltage, sampleRate, dt, startTime:0,
    duration, units:'mV', isContinuous:true, warnings:[]};
}

function harness(options = {}) {
  const elements = new Map(), downloads = [], messages = [], confirms = [], windowEvents = {};
  function makeElement() {
    let value = '';
    return {get value(){return value;}, set value(v){value=String(v);},
      textContent:'', type:'text', checked:false, style:{}, labels:[], handlers:{}, dataset:{}, children:[], options:[],
      classList:{toggle(){}, add(){}, remove(){}}, parentElement:{classList:{toggle(){},add(){},remove(){}}},
      addEventListener(type, fn){this.handlers[type]=fn;}, setAttribute(){}, scrollIntoView(){},
      replaceChildren(...children){this.children=children;this.options=children;}, append(...children){this.children.push(...children);this.options=this.children;},
      appendChild(child){this.children.push(child);return child;}};
  }
  const element = id => {if(!elements.has(id)){const el=makeElement();elements.set(id,el);}return elements.get(id);};
  const context = {console, document:{getElementById:element,createElement:makeElement},
    window:{confirm:text=>{confirms.push(text);return options.confirm===undefined?true:options.confirm;},addEventListener:(type,fn)=>{windowEvents[type]=fn;}},
    EphysAnalysis:Analysis, EphysIO:IO, EphysBaseline:Baseline, EphysZip:Zip, Blob, Float64Array, Set, setTimeout,
    captureDownload:(name,content,type)=>downloads.push({name,content,type}),
    captureMessage:text=>messages.push(text)};
  vm.createContext(context);
  const source=fs.readFileSync(path.join(__dirname,'../app.js'),'utf8');
  const boundary=source.indexOf("  $('recording-file').addEventListener");
  assert.ok(boundary>0,'Update test harness: app listener initialization boundary changed.');
  const exportBindings=['export-analysis-files','batch-analysis-files'].map(id=>{
    const binding=source.split('\n').find(line=>line.trim().startsWith(`$('${id}').addEventListener`));
    assert.ok(binding,`Update test harness: ${id} handler binding changed.`);
    return binding;
  }).join('\n');
  const unloadBinding=source.match(/^\s*window\.addEventListener\('beforeunload'.*$/m)?.[0];
  assert.ok(unloadBinding,'Update test harness: beforeunload handler binding changed.');
  const exposed=['S','installRecording','setInputs','analyze','saveSession','loadSession',
    'applyBaseline','toggleEvent','undo','addMini','exportAnalysisBundle','updateButtons',
    ...(options.expose || [])];
  const expose=exposed.map(name=>`${name}:typeof ${name}==='undefined'?undefined:${name}`).join(',');
  vm.runInContext(source.slice(0,boundary)+`
    renderAll=()=>{}; renderEventList=()=>{}; renderSelected=()=>{}; drawPlots=()=>{};
    updateDuration=()=>{};
    message=globalThis.captureMessage; download=globalThis.captureDownload;
    setMode=mode=>{S.mode=mode;};
    ${exportBindings}
    ${unloadBinding}
    globalThis.api={${expose}};
  })();`,context,{filename:'app.js (state-test harness)'});
  const app=context.api;
  element('event-filter').value='all';
  element('view-width').value='5';
  app.setInputs({ejp:Analysis.EJP_DEFAULTS,mini:Analysis.MINI_DEFAULTS});
  if(options.recording!==false){app.installRecording(syntheticRecording());if(options.analyze!==false)app.analyze();}
  return {app,element,downloads,messages,confirms,windowEvents};
}
function save(h){h.app.saveSession();return JSON.parse(h.downloads.at(-1).content);}
// Read actual ZIP central-directory offsets independently of the ZIP writer.
function archiveEntries(download) {
  assert.equal(download.type, 'application/zip');
  assert.match(download.name, /\.zip$/i);
  const bytes = Buffer.from(download.content), eocd = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(eocd), 0x06054b50);
  let position = bytes.readUInt32LE(eocd + 16);
  const count = bytes.readUInt16LE(eocd + 10), entries = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(position), 0x02014b50);
    assert.equal(bytes.readUInt16LE(position + 10), 0, 'Analysis archive uses stored entries');
    assert.ok(bytes.readUInt16LE(position + 8) & 0x800, 'Korean filenames require UTF-8');
    const size = bytes.readUInt32LE(position + 24), nameLength = bytes.readUInt16LE(position + 28);
    const extraLength = bytes.readUInt16LE(position + 30), commentLength = bytes.readUInt16LE(position + 32);
    const name = bytes.toString('utf8', position + 46, position + 46 + nameLength);
    const local = bytes.readUInt32LE(position + 42);
    assert.equal(bytes.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    assert.ok(start + size <= bytes.length);
    assert.equal(entries.has(name), false, `Duplicate ZIP entry: ${name}`);
    entries.set(name, bytes.subarray(start, start + size));
    position += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(position, eocd);
  return entries;
}
const asFile=object=>({text:async()=>JSON.stringify(object)});
const clone=object=>JSON.parse(JSON.stringify(object));
module.exports={harness,syntheticRecording,save,asFile,clone,archiveEntries};
