'use strict';
// Reproducible fixture for independent pyABF verification. Source files are read-only.
const fs=require('node:fs'),path=require('node:path');
const io=require('../io.js'),analysis=require('../analysis.js');
const sourcePath=process.argv[2]||'G:/@PHPind/@EP, Live imaging Raw data/Fig 0. PlexB mutant/261121 PlexBKG_KG, KG_B, B_B/261121 PlexBKG_KG 0.4mMCa PhTx_10min_4.txt';
const rec=io.parseText(fs.readFileSync(sourcePath,'utf8'),{name:path.basename(sourcePath),timeUnit:'s'});
const ejp=analysis.analyzeEJP(rec,{trigger:5,amplitudeMode:0});
const result=io.writeEventABF(rec,ejp.filtered,ejp.events,{cutoffHz:ejp.settings.cutoffHz});
fs.writeFileSync(path.join(__dirname,'v1.3-events-abf.abf'),Buffer.from(result.buffer));
fs.writeFileSync(path.join(__dirname,'v1.3-events-abf-expected.json'),JSON.stringify({
  metadata:result.metadata,sweeps:result.sweeps,settings:ejp.settings,
  expectedSweeps:result.sweeps.map(s=>Array.from(ejp.filtered.subarray(s.sourceStartIndex,s.sourceEndIndex),y=>y-s.zeroOffset_mV)),
},null,2));
console.log(JSON.stringify(result.metadata,null,2));
