'use strict';
// Run from any directory with Node. This is a per-recording baseline check;
// it does not load ASC references or tune parameters to event labels.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const IO = require('../io.js'), A = require('../analysis.js'), B = require('../baseline.js');
const configPath = process.argv[2] || path.resolve(__dirname, '../../analysis-2026-12-07-0min/analysis-config.json');
const results = [];
if (fs.existsSync(configPath)) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  for (const entry of config.records) {
    const bytes = fs.readFileSync(entry.sourcePath);
    const rec = IO.parseText(bytes.toString('utf8'), { name: path.basename(entry.sourcePath), timeUnit: 's' });
    const estimate = B.estimate(rec, { cutoffHz: 120, stimulusInterval: 2 }, A.gaussianFilter(rec.voltage, rec.sampleRate, 120));
    const rounded = Math.round(estimate.baseline * 100) / 100;
    assert.equal(estimate.eventCount, 30);
    assert.equal(rounded, entry.baseline, 'Automatic baseline should reproduce the previously selected value after 0.01-mV rounding.');
    const full = A.analyzeEJP(rec, { baseline: rounded, trigger: entry.trigger });
    const scoped = A.analyzeEJP(rec, { baseline: rounded, trigger: entry.trigger, rangeStart: entry.ejpRangeStart, rangeEnd: entry.ejpRangeEnd });
    assert.equal(scoped.count, 30);
    results.push({ recording: entry.id, name: rec.name,
      inputSHA256: crypto.createHash('sha256').update(bytes).digest('hex'),
      estimatedBaseline: estimate.baseline, roundedBaseline: rounded, previousSelectedBaseline: entry.baseline,
      previousSelectionDescription: config.baselineSelection,
      estimate, wholeTraceEJPCount: full.count, configuredRangeEJPCount: scoped.count,
      configuredRangeEJPMean: scoped.mean, wholeTraceWarnings: full.warnings,
      note: 'The baseline estimator does not set the final EJP search range or trigger.' });
  }
}
globalThis.EphysIO = IO;
require('./example-data.js');
const example = globalThis.EphysExample;
const rec = example.recording;
const estimate = B.estimate(rec, { cutoffHz: 120, stimulusInterval: 2 }, A.gaussianFilter(rec.voltage, rec.sampleRate, 120));
const rounded = Math.round(estimate.baseline * 100) / 100;
const autoEJP = A.analyzeEJP(rec, { ...example.settings.ejp, baseline: rounded });
assert.equal(estimate.eventCount, 30);
assert.equal(autoEJP.count, 30);
results.push({ recording: '10min_4_existing_example', name: rec.name,
  estimatedBaseline: estimate.baseline, roundedBaseline: rounded,
  previousSelectedBaseline: example.settings.ejp.baseline, estimate,
  wholeTraceEJPCount: autoEJP.count, newBaselineEJPMean: autoEJP.mean,
  note: 'Previous -67.06 mV was a manually chosen example baseline. The new automatic estimate is allowed to differ; the user can still override it.' });
const report = { date: '2026-12-07', status: 'passed', ascLabelsUsed: false,
  method: 'Per-recording block-median drift removal, positive peak candidates, longest regular stimulation train, median of pre-event means.',
  sampleWindow: '[estimated peak - 120 ms, estimated peak - 30 ms)',
  expectedCountForced: false, triggerModified: false,
  defaultVoltageBaselineUsed: false, configuredDataPresent: fs.existsSync(configPath),
  records: results };
fs.writeFileSync(path.join(__dirname, 'v1.2-baseline-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ status: report.status, records: results.map(r => ({ recording: r.recording, baseline: r.roundedBaseline,
  estimatedTrainCount: r.estimate.eventCount, wholeTraceEJPCount: r.wholeTraceEJPCount, configuredRangeEJPCount: r.configuredRangeEJPCount })) }));
