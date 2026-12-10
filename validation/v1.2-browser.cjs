'use strict';
// Real, isolated headless Edge interaction with the distributable HTML.
// No application functions are exposed or replaced; actions use the rendered UI.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const crypto = require('node:crypto'), {pathToFileURL} = require('node:url'), {execFileSync} = require('node:child_process');
const runtime = process.env.EPHYS_RUNTIME || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1205-1369-0_26.1205.1369.0_x64__3k8sg7r9htsxt/dependencies';
const {chromium} = require(path.join(runtime, 'node/node_modules/playwright'));
const IO = require('../io.js');
const root = path.resolve(__dirname, '../..'), program = path.resolve(__dirname, '..');
const output = path.join(root, 'tmp/v12-browser'), html = path.join(program, 'Ephys-Review.html');
fs.mkdirSync(output, {recursive:true});
const reportPath = path.join(__dirname, 'v1.2-browser-report.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const config = json(path.join(root, 'analysis-2026-12-07-0min/analysis-config.json'));
const inputs = config.records.map(r => ({...r, file:path.join(root, 'comparison-2026-12-07-0min/inputs', path.basename(r.sourcePath))}));
const report = {status:'running', checkedAt:new Date().toISOString(), mode:'real headless Microsoft Edge; rendered UI only',
  html:{path:html, sha256:hash(fs.readFileSync(html))}, inputs:inputs.map(r => ({id:r.id, path:r.file, sha256:hash(fs.readFileSync(r.file))})),
  checks:[], records:[], consoleErrors:[], pageErrors:[], unexpectedNetwork:[], dialogs:[], screenshots:[]};
function check(name, details = {}) { report.checks.push({name, passed:true, ...details}); console.log('PASS ' + name); }
function unpack(bytes) {
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  const count = bytes.readUInt16LE(end + 10), entries = new Map();
  let p = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(p), 0x02014b50);
    const size = bytes.readUInt32LE(p + 24), names = bytes.readUInt16LE(p + 28);
    const local = bytes.readUInt32LE(p + 42), name = bytes.toString('utf8', p + 46, p + 46 + names);
    assert.equal(bytes.readUInt16LE(p + 10), 0); assert.ok(bytes.readUInt16LE(p + 8) & 0x800);
    assert.equal(bytes.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    assert.equal(entries.has(name), false); entries.set(name, bytes.subarray(start, start + size));
    p += 46 + names + bytes.readUInt16LE(p + 30) + bytes.readUInt16LE(p + 32);
  }
  assert.equal(p, end); return entries;
}
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, ''); const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { if (quoted && text[i+1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (c === ',' && !quoted) { row.push(cell); cell = ''; }
    else if (c === '\n' && !quoted) { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  const header = rows.shift(); return rows.map(values => Object.fromEntries(header.map((k, i) => [k, values[i]])));
}
async function main() {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  report.browserVersion = browser.version();
  const context = await browser.newContext({acceptDownloads:true, viewport:{width:1560, height:1080}, deviceScaleFactor:1, serviceWorkers:'block'});
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', err => report.pageErrors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()); });
  page.on('dialog', async dialog => { report.dialogs.push({type:dialog.type(), message:dialog.message()}); await dialog.accept(); });
  await page.route(/^https?:/, route => { report.unexpectedNetwork.push(route.request().url()); return route.abort(); });
  async function idle() {
    await page.waitForFunction(() => !document.querySelector('#status').classList.contains('busy') && !document.querySelector('#recording-select').disabled);
    assert.equal(await page.locator('#error').isVisible(), false, await page.locator('#error').textContent());
  }
  async function run() { await page.locator('#run-analysis').click(); await idle(); }
  async function snapshot() {
    return page.evaluate(() => ({
      fields:Object.fromEntries(['recording-select','ejp-baseline','ejp-start','ejp-end','mini-detector','view-start','view-width'].map(id => [id, document.getElementById(id).value])),
      text:Object.fromEntries(['metric-ejp','metric-mini','metric-frequency','metric-quantal','metric-mini-count','review-badge','selected-time','selected-amplitude'].map(id => [id, document.getElementById(id).textContent])),
      accepted:[...document.querySelectorAll('#event-rows input')].map(input => input.checked)
    }));
  }
  async function screenshot(name, fullPage = false) {
    const file = path.join(output, name); await page.screenshot({path:file, fullPage}); report.screenshots.push(file);
  }
  try {
    await page.goto(pathToFileURL(html).href);
    assert.match(await page.locator('.brand').innerText(), /v1\.2/);
    assert.equal(await page.locator('#recording-file').getAttribute('multiple'), '');
    assert.equal(await page.locator('#mini-detector').inputValue(), '2');
    assert.equal(await page.locator('#batch-abf').isDisabled(), true);
    report.engineVersion = await page.evaluate(() => EphysAnalysis.VERSION);
    await page.locator('#recording-file').setInputFiles(inputs.map(r => r.file));
    await page.waitForFunction(() => document.querySelector('#recording-select').options.length === 6);
    await idle();
    assert.match(await page.locator('#batch-progress').innerText(), /분석 완료 6개/);
    const options = await page.locator('#recording-select option').evaluateAll(nodes => nodes.map(n => ({value:n.value, label:n.textContent})));
    check('six actual TXT files imported by a single multi-file action', {count:options.length, firstInput:'continuous prefix before the known 175 ms gap'});
    for (let i = 0; i < inputs.length; i++) {
      await page.locator('#recording-select').selectOption(options[i].value);
      assert.equal(Number(await page.locator('#ejp-baseline').inputValue()), inputs[i].baseline);
      assert.equal(await page.locator('#mini-detector').inputValue(), '2');
      assert.match(await page.locator('#ejp-baseline-note').innerText(), /자동/);
      report.records.push({id:inputs[i].id, baseline:Number(await page.locator('#ejp-baseline').inputValue()),
        ejpCount:await page.locator('#metric-ejp-count').innerText(), miniCount:await page.locator('#metric-mini-count').innerText(),
        ejp:await page.locator('#metric-ejp').innerText(), mini:await page.locator('#metric-mini').innerText(), frequency:await page.locator('#metric-frequency').innerText()});
    }
    check('all six baselines independently equal the previously verified per-recording values', {values:report.records.map(r => r.baseline)});
    await page.locator('#recording-select').selectOption(options[0].value);
    const initialMini = await page.locator('#metric-mini-count').innerText();
    const firstEvent = page.locator('#event-rows tr[data-event-id]').first();
    await firstEvent.click();
    const eventTime = await page.locator('#selected-time').innerText();
    await page.locator('#toggle-selected').click();
    assert.equal(await firstEvent.locator('input').isChecked(), false);
    assert.match(await page.locator('#review-badge').innerText(), /수동 검토 변경/);
    assert.notEqual(await page.locator('#metric-mini-count').innerText(), initialMini);
    await page.locator('#undo').click();
    assert.equal(await firstEvent.locator('input').isChecked(), true);
    assert.equal(await page.locator('#metric-mini-count').innerText(), initialMini);
    check('manual event exclusion and undo update the waveform review and restore the count', {eventTime});
    const manualBaseline = inputs[0].baseline + .5;
    await page.locator('#ejp-baseline').fill(manualBaseline.toFixed(2));
    assert.match(await page.locator('#ejp-baseline-note').innerText(), /지정한 baseline/);
    await run();
    const manualEJP = await page.locator('#metric-ejp').innerText();
    await page.locator('#recording-select').selectOption(options[1].value);
    assert.equal(Number(await page.locator('#ejp-baseline').inputValue()), inputs[1].baseline);
    await page.locator('#recording-select').selectOption(options[0].value);
    assert.equal(Number(await page.locator('#ejp-baseline').inputValue()), manualBaseline);
    assert.equal(await page.locator('#metric-ejp').innerText(), manualEJP);
    check('manual baseline override survives reanalysis and recording switches', {manualBaseline, manualEJP});
    await page.getByText('EJP 검색 구간', {exact:true}).click();
    await page.locator('#ejp-start').fill(String(inputs[0].ejpRangeStart));
    await page.locator('#ejp-end').fill(String(inputs[0].ejpRangeEnd));
    await run();
    assert.match(await page.locator('#metric-ejp-count').innerText(), /^30 \/ 30개 채택$/);
    await page.locator('#recording-select').selectOption(options[1].value);
    assert.equal(await page.locator('#ejp-start').inputValue(), '');
    await page.locator('#recording-select').selectOption(options[0].value);
    assert.equal(Number(await page.locator('#ejp-start').inputValue()), inputs[0].ejpRangeStart);
    assert.equal(Number(await page.locator('#ejp-end').inputValue()), inputs[0].ejpRangeEnd);
    check('visible EJP search range restricts the train to 30 events and stays specific to its recording');
    await page.locator('#mini-detector').selectOption('1'); await run();
    const legacyCount = await page.locator('#metric-mini-count').innerText();
    await page.locator('#mini-detector').selectOption('2'); await run();
    const improvedCount = await page.locator('#metric-mini-count').innerText();
    assert.equal(improvedCount, initialMini);
    assert.ok(parseInt(improvedCount, 10) < parseInt(legacyCount, 10));
    check('legacy and improved detection are selectable and improved candidate count is reproducible', {legacyCount, improvedCount});
    await page.locator('#event-rows tr[data-event-id]').first().click();
    await page.locator('#toggle-selected').click();
    await page.locator('#recording-title').scrollIntoViewIfNeeded();
    await screenshot('review-and-file-baseline.png', true);
    const beforeZIP = await snapshot();
    const zipEvent = page.waitForEvent('download'); await page.locator('#batch-abf').click();
    const download = await zipEvent, zipPath = path.join(output, download.suggestedFilename());
    await download.saveAs(zipPath); await idle();
    assert.deepEqual(await snapshot(), beforeZIP, 'Downloading must not modify reviewed events or settings');
    const zipBytes = fs.readFileSync(zipPath), entries = unpack(zipBytes);
    assert.equal(entries.size, 8);
    assert.ok(entries.has('manifest.csv') && entries.has('README.txt'));
    const manifest = parseCSV(entries.get('manifest.csv').toString('utf8'));
    assert.equal(manifest.length, 6); assert.ok(manifest.every(row => row.Status === 'saved'));
    report.abfFiles = [];
    for (let i = 0; i < inputs.length; i++) {
      const row = manifest[i], bytes = entries.get(row['ABF file']);
      assert.equal(row['Input recording'], path.basename(inputs[i].file));
      assert.ok(bytes);
      const source = IO.parseText(fs.readFileSync(inputs[i].file, 'utf8'), {name:path.basename(inputs[i].file), timeUnit:'s'});
      const restored = IO.parseABF(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
      assert.equal(restored.voltage.length, source.voltage.length); assert.equal(restored.sampleRate, source.sampleRate);
      let maxError = 0;
      for (let j = 0; j < source.voltage.length; j++) maxError = Math.max(maxError, Math.abs(source.voltage[j] - restored.voltage[j]));
      assert.ok(maxError <= restored.quantizationStep / 2 + 1e-9);
      report.abfFiles.push({name:row['ABF file'], sha256:hash(bytes), samples:restored.voltage.length, sampleRate:restored.sampleRate,
        maximumRawVoltageError_mV:maxError, halfQuantizationStep_mV:restored.quantizationStep / 2});
    }
    const python = path.join(runtime, 'python/python.exe');
    const independent = JSON.parse(execFileSync(python, ['-c',
      'import zipfile,sys,json,hashlib\np=sys.argv[1]\nwith zipfile.ZipFile(p) as z:\n assert z.testzip() is None\n assert len(z.infolist())==8\n assert sum(i.filename.lower().endswith(".abf") for i in z.infolist())==6\n print(json.dumps({"status":"passed","validator":"Python zipfile.testzip CRC and independent extraction","entries":[{"name":i.filename,"CRC32":hex(i.CRC),"sha256":hashlib.sha256(z.read(i)).hexdigest(),"size":i.file_size,"utf8":bool(i.flag_bits&0x800)} for i in z.infolist()]},ensure_ascii=False))', zipPath],
      {encoding:'utf8', windowsHide:true}));
    fs.writeFileSync(path.join(output, 'independent-zip-validation.json'), JSON.stringify(independent, null, 2) + '\n');
    report.archive = {path:zipPath, sha256:hash(zipBytes), bytes:zipBytes.length, independent};
    check('one real browser download contains all six raw ABFs plus manifest and README', {files:6, entries:8, independentCRC:'passed', sourceVoltageRoundTrip:'within half an int16 quantization step'});
    check('ZIP download preserves the current manual exclusion, baseline, range and displayed metrics');
    await page.locator('#recording-file').setInputFiles(inputs[0].file);
    await page.waitForFunction(() => document.querySelector('#recording-select').options.length === 7); await idle();
    assert.equal(await page.locator('#recording-select').inputValue(), options[0].value);
    assert.equal(Number(await page.locator('#ejp-baseline').inputValue()), manualBaseline);
    const newID = await page.locator('#recording-select option').last().getAttribute('value');
    await page.locator('#recording-select').selectOption(newID);
    assert.equal(Number(await page.locator('#ejp-baseline').inputValue()), inputs[0].baseline);
    assert.equal(await page.locator('#ejp-start').inputValue(), ''); assert.equal(await page.locator('#ejp-end').inputValue(), '');
    assert.equal(await page.locator('#mini-detector').inputValue(), '2');
    check('a new import independently resets its baseline/range and retains the previously edited recording');
    await page.locator('#recording-title').scrollIntoViewIfNeeded();
    await screenshot('new-file-independent-baseline.png');
    assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.consoleErrors, []); assert.deepEqual(report.unexpectedNetwork, []);
    check('standalone file works offline without console errors, page errors, or remote requests');
    report.status = 'passed';
  } catch (err) {
    report.status = 'failed'; report.failure = {message:err.message, stack:err.stack};
    try { await screenshot('failure.png', true); report.visibleError = await page.locator('#error').textContent(); } catch (_) {}
    throw err;
  } finally {
    report.finishedAt = new Date().toISOString();
    const serialized = JSON.stringify(report, null, 2) + '\n';
    fs.writeFileSync(reportPath, serialized); fs.writeFileSync(path.join(output, 'v1.2-browser-report.json'), serialized);
    await context.close(); await browser.close();
  }
}
main().then(() => console.log(JSON.stringify({status:report.status, checks:report.checks.length, report:reportPath}))).catch(err => {console.error(err); process.exitCode = 1;});
