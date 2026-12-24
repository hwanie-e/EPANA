'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ZIP = require('../zip.js');
const text = value => new TextEncoder().encode(value);
function inspect(archive) {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength), entries = [];
  const end = archive.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  const count = view.getUint16(end + 10, true), centralSize = view.getUint32(end + 12, true), centralStart = view.getUint32(end + 16, true);
  assert.equal(centralStart + centralSize, end);
  let p = centralStart;
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(p, true), 0x02014b50);
    assert.equal(view.getUint16(p + 8, true), 0x0800);
    assert.equal(view.getUint16(p + 10, true), 0);
    const n = view.getUint32(p + 24, true), nameLength = view.getUint16(p + 28, true), offset = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(archive.slice(p + 46, p + 46 + nameLength));
    assert.equal(view.getUint32(offset, true), 0x04034b50);
    assert.equal(view.getUint16(offset + 6, true), 0x0800);
    assert.equal(view.getUint32(offset + 18, true), n);
    assert.equal(view.getUint16(offset + 26, true), nameLength);
    assert.equal(new TextDecoder().decode(archive.slice(offset + 30, offset + 30 + nameLength)), name);
    const bytes = archive.slice(offset + 30 + nameLength, offset + 30 + nameLength + n);
    assert.equal(ZIP.crc32(bytes), view.getUint32(p + 16, true));
    assert.equal(view.getUint32(offset + 14, true), view.getUint32(p + 16, true));
    entries.push({name, bytes}); p += 46 + nameLength;
  }
  assert.equal(p, end); return entries;
}
test('CRC32 matches the published check vector and empty bytes', () => {
  assert.equal(ZIP.crc32(text('123456789')), 0xcbf43926);
  assert.equal(ZIP.crc32(new Uint8Array()), 0);
});
test('Stored ZIP preserves Korean/space names, strings, ArrayBuffers, and sliced views', () => {
  const backing = Uint8Array.from([90, 91, 0, 255, 7, 92]), sliced = backing.subarray(2, 5);
  const entries = [{name:'검토 결과/샘플 1.abf', data:sliced}, {name:'README.txt', data:'원본 전압\n필터 미적용'}, {name:'empty.abf', data:new ArrayBuffer(0)}];
  const expected = [Uint8Array.from([0, 255, 7]), text('원본 전압\n필터 미적용'), new Uint8Array()];
  const actual = inspect(ZIP.pack(entries));
  assert.deepEqual(actual.map(e => e.name), entries.map(e => e.name));
  for (let i = 0; i < expected.length; i++) assert.deepEqual(actual[i].bytes, expected[i]);
  assert.deepEqual(backing, Uint8Array.from([90, 91, 0, 255, 7, 92]));
});
test('Empty file list is a valid 22-byte empty ZIP and default timestamp is deterministic', () => {
  assert.equal(ZIP.pack([]).length, 22); assert.deepEqual(inspect(ZIP.pack([])), []);
  const entries = [{name:'a.abf', data:Uint8Array.from([1,2,3])}];
  assert.deepEqual(ZIP.pack(entries), ZIP.pack(entries));
  const zip = ZIP.pack(entries), view = new DataView(zip.buffer);
  assert.equal(view.getUint16(10, true), 0); assert.equal(view.getUint16(12, true), 33);
});
test('Explicit UTC date is recorded in DOS format and unsupported dates are rejected', () => {
  const zip = ZIP.pack([{name:'a',data:''}], {date:new Date('2026-12-07T11:23:45Z')}), view = new DataView(zip.buffer);
  assert.equal(view.getUint16(10, true), (11 << 11) | (23 << 5) | 22);
  assert.equal(view.getUint16(12, true), ((2026-1980) << 9) | (12 << 5) | 7);
  for (const date of [new Date('1979-12-31Z'),new Date('2108-01-01Z'),new Date('invalid'),'2026-12-07']) assert.throws(() => ZIP.pack([], {date}));
});
test('Unsafe extraction paths, invalid Unicode and duplicate Windows names are rejected', () => {
  const invalid = ['', '../x.abf', 'a/../b', '/a.abf', 'C:/a.abf', 'a\\b.abf', 'a//b', 'folder/', './a', 'a\0b', 'a?.abf', 'CON.abf', 'Lpt1.txt', 'folder/NUL', 'a. ', 'a.', 'a\ud800b'];
  for (const name of invalid) assert.throws(() => ZIP.pack([{name,data:''}]), name);
  assert.throws(() => ZIP.pack([{name:'sample.abf',data:''},{name:'SAMPLE.ABF',data:''}]));
  assert.throws(() => ZIP.pack([{name:'ABF',data:''},{name:'abf/a.abf',data:''}]));
  assert.throws(() => ZIP.pack([{name:'abf/a.abf',data:''},{name:'ABF',data:''}]));
});
test('Classic ZIP count/name limits and unsupported payloads fail before writing', () => {
  assert.throws(() => ZIP.pack(new Array(65535)), /파일 수/);
  assert.throws(() => ZIP.pack([{name:'a'.repeat(65536),data:''}]), /이름이 너무/);
  assert.throws(() => ZIP.pack([{name:'x',data:123}]));
  assert.throws(() => ZIP.pack([{name:'x',data:new DataView(new ArrayBuffer(4))}]));
  assert.throws(() => ZIP.pack(null));
});
test('uniqueName reserves case-insensitive filenames and suffixes before the extension', () => {
  const used = new Set();
  assert.equal(ZIP.uniqueName('ABF/샘플 1.abf', used), 'ABF/샘플 1.abf');
  assert.equal(ZIP.uniqueName('abf/샘플 1.ABF', used), 'abf/샘플 1 (2).ABF');
  assert.equal(ZIP.uniqueName('ABF/샘플 1.abf', used), 'ABF/샘플 1 (3).abf');
  assert.equal(ZIP.uniqueName('README', used), 'README');
  assert.equal(ZIP.uniqueName('readme', used), 'readme (2)');
  assert.throws(() => ZIP.uniqueName('../x', used));
});

const CHUNK = 1024 * 1024;
class ObservedBlob extends Blob {
  constructor(parts, log = {reads:[], active:0, maxActive:0}, base = 0) {
    super(parts); this.log = log; this.base = base;
  }
  slice(start = 0, end = this.size, type) {
    assert.ok(start >= 0 && end >= start && end <= this.size);
    return new ObservedBlob([super.slice(start, end, type)], this.log, this.base + start);
  }
  async arrayBuffer() {
    assert.ok(this.size <= CHUNK, 'ZIP code must not read the whole large payload or archive.');
    this.log.reads.push({offset:this.base, size:this.size});
    this.log.maxActive = Math.max(this.log.maxActive, ++this.log.active);
    await new Promise(resolve => setTimeout(resolve, 0));
    try { return await super.arrayBuffer(); } finally { this.log.active--; }
  }
}
function archiveFixture(entries = [{name:'one.txt', data:'alpha'}, {name:'two.txt', data:'bravo'}]) {
  const bytes = ZIP.pack(entries), view = new DataView(bytes.buffer), end = bytes.length - 22;
  const central = view.getUint32(end + 16, true), members = []; let p = central;
  for (const entry of entries) {
    const local = view.getUint32(p + 42, true), nameLength = view.getUint16(p + 28, true);
    members.push({name:entry.name, local, central:p, data:local + 30 + nameLength, nameLength});
    p += 46 + nameLength;
  }
  return {bytes, view, end, central, members};
}
function renameMember(fixture, index, nameBytes) {
  const member = fixture.members[index];
  assert.equal(nameBytes.length, member.nameLength);
  fixture.bytes.set(nameBytes, member.local + 30);
  fixture.bytes.set(nameBytes, member.central + 46);
}

test('packBlob accepts files and existing payload types with byte-identical stored ZIP output', async () => {
  const source = Uint8Array.from([90, 0, 255, 7, 91]), view = source.subarray(1, 4);
  const file = new File(['원본 TXT\n'], 'source.txt', {type:'text/plain'});
  const entries = [{name:'기록/샘플 🧪.txt', data:file}, {name:'bytes.abf', data:view},
    {name:'empty', data:new ArrayBuffer(0)}, {name:'review.json', data:'{"검토":true}'},
    {name:'blob', data:new Blob([view])}];
  const options = {date:new Date('2026-12-07T11:23:45Z')};
  const packed = await ZIP.packBlob(entries, options);
  assert.ok(packed instanceof Blob); assert.equal(packed.type, 'application/zip');
  const expected = ZIP.pack(entries.map(entry => ({...entry, data:entry.data instanceof Blob ?
    entry.name === 'blob' ? view : '원본 TXT\n' : entry.data})), options);
  const bytes = new Uint8Array(await packed.arrayBuffer());
  assert.deepEqual(bytes, expected); inspect(bytes);
  const opened = await ZIP.openBlob(packed);
  assert.deepEqual(opened.names, entries.map(entry => entry.name));
  assert.equal(await (await opened.read(entries[0].name)).text(), '원본 TXT\n');
  assert.deepEqual(new Uint8Array(await (await opened.read('bytes.abf')).arrayBuffer()), view);
});

test('packBlob snapshots all mutable inputs before asynchronous file CRC work', async () => {
  const gate = new ObservedBlob(['first file']);
  const bytes = Uint8Array.from([8, 1, 2, 3, 9]), view = bytes.subarray(1, 4);
  const buffer = Uint8Array.from([4, 5, 6]).buffer;
  const pending = ZIP.packBlob([{name:'first', data:gate}, {name:'view', data:view}, {name:'buffer', data:buffer}]);
  bytes.fill(0); new Uint8Array(buffer).fill(0);
  const archive = await ZIP.openBlob(await pending);
  assert.deepEqual(new Uint8Array(await (await archive.read('view')).arrayBuffer()), Uint8Array.of(1, 2, 3));
  assert.deepEqual(new Uint8Array(await (await archive.read('buffer')).arrayBuffer()), Uint8Array.of(4, 5, 6));
});

test('Blob CRC spans chunk boundaries sequentially and matches the existing CRC writer', async () => {
  const log = {reads:[], active:0, maxActive:0}, entries = [], expected = [];
  for (const size of [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK + 17]) {
    const bytes = Uint8Array.from({length:size}, (_, i) => (i * 31 + 17) & 255);
    entries.push({name:String(size), data:new ObservedBlob([bytes], log)});
    expected.push({name:String(size), data:bytes});
  }
  const blob = await ZIP.packBlob(entries);
  assert.equal(log.maxActive, 1);
  assert.equal(log.reads.reduce((sum, read) => sum + read.size, 0), expected.reduce((sum, entry) => sum + entry.data.length, 0));
  assert.ok(log.reads.every(read => read.size <= CHUNK));
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), ZIP.pack(expected));
  const opened = await ZIP.openBlob(blob);
  for (const entry of expected) assert.deepEqual(new Uint8Array(await (await opened.read(entry.name)).arrayBuffer()), entry.data);
});

test('openBlob indexes more than 60 files without reading payloads and reads one file in bounded chunks', async () => {
  const entries = Array.from({length:65}, (_, i) => ({name:`원본/${i}.txt`, data:new Blob([new Uint8Array(i === 37 ? CHUNK + 41 : 100)])}));
  const packed = await ZIP.packBlob(entries), observed = new ObservedBlob([packed]);
  const opened = await ZIP.openBlob(observed);
  assert.deepEqual(opened.names, entries.map(entry => entry.name));
  assert.ok(observed.log.reads.every(read => read.size <= 46), 'Opening reads only fixed headers and short names.');
  assert.ok(observed.log.reads.reduce((sum, read) => sum + read.size, 0) < 12000);
  const before = observed.log.reads.length;
  const selected = await opened.read('원본/37.txt');
  assert.ok(selected instanceof Blob); assert.equal(selected.size, CHUNK + 41);
  assert.deepEqual(observed.log.reads.slice(before).map(read => read.size), [CHUNK, 41]);
  assert.equal(observed.log.maxActive, 1);
  await assert.rejects(opened.read('missing.txt'), /파일이 없습니다/);
});

test('empty Blob ZIPs and names matching object properties round-trip safely', async () => {
  const empty = await ZIP.packBlob([]);
  assert.equal(empty.size, 22); assert.deepEqual((await ZIP.openBlob(empty)).names, []);
  const entries = ['__proto__', 'constructor', '\uFEFFleading.txt'].map(name => ({name, data:name}));
  const opened = await ZIP.openBlob(new Blob([ZIP.pack(entries)]));
  assert.deepEqual(opened.names, entries.map(entry => entry.name));
  for (const entry of entries) assert.deepEqual(new Uint8Array(await (await opened.read(entry.name)).arrayBuffer()), text(entry.data));
});

test('Blob writer rejects unsafe names, collisions, invalid payloads, counts and dates', async () => {
  for (const entries of [null, new Array(65535), [{name:'../bad', data:''}], [{name:'a\ud800', data:''}],
    [{name:'a', data:''}, {name:'A', data:''}], [{name:'folder', data:''}, {name:'folder/a', data:''}],
    [{name:'file', data:12}], [{name:'file', data:new DataView(new ArrayBuffer(2))}], [null]]) {
    await assert.rejects(ZIP.packBlob(entries));
  }
  await assert.rejects(ZIP.packBlob([], {date:new Date('invalid')}), /ZIP 날짜/);
  await assert.rejects(ZIP.openBlob(new Uint8Array()), /File 또는 Blob/);
  await assert.rejects(ZIP.openBlob(new Blob(['short'])), /ZIP/);
  class OversizedBlob extends Blob { get size() { return 0xffffffff; } }
  await assert.rejects(ZIP.packBlob([{name:'large', data:new OversizedBlob()}]), /4 GB/);
  await assert.rejects(ZIP.openBlob(new OversizedBlob()), /4 GB/);
});

test('openBlob rejects unsafe, ambiguous and malformed UTF-8 names even when headers agree', async () => {
  for (const [initial, renamed, pattern] of [
    ['good', '../x', /안전하지/], ['foo', 'CON', /Windows/], ['foo', 'a\0b', /문자/], ['foo', '/ab', /절대 경로/],
    ['foo', 'a\\b', /문자/], ['foo', 'ab.', /안전하지/]
  ]) {
    const fixture = archiveFixture([{name:initial, data:''}]); renameMember(fixture, 0, text(renamed));
    await assert.rejects(ZIP.openBlob(new Blob([fixture.bytes])), pattern);
  }
  const utf8 = archiveFixture([{name:'foo', data:''}]); renameMember(utf8, 0, Uint8Array.of(0xc0, 0xaf, 0x61));
  await assert.rejects(ZIP.openBlob(new Blob([utf8.bytes])), /UTF-8/);
  const duplicate = archiveFixture(); renameMember(duplicate, 1, text('ONE.TXT'));
  await assert.rejects(ZIP.openBlob(new Blob([duplicate.bytes])), /같은 이름/);
  for (const reverse of [false, true]) {
    const entries = [{name:'folder/a', data:''}, {name:'others', data:''}]; if (reverse) entries.reverse();
    const fixture = archiveFixture(entries); renameMember(fixture, reverse ? 0 : 1, text('folder'));
    await assert.rejects(ZIP.openBlob(new Blob([fixture.bytes])), /충돌/);
  }
});

test('openBlob rejects unsupported compression, flags, ZIP64 and multi-disk archives', async () => {
  for (const [modify, pattern] of [
    [f => f.view.setUint16(f.central + 10, 8, true), /압축된/],
    [f => f.view.setUint16(f.central + 8, 0x0801, true), /암호화/],
    [f => f.view.setUint16(f.central + 8, 0x0808, true), /플래그/],
    [f => f.view.setUint16(f.central + 8, 0, true), /플래그/],
    [f => f.view.setUint16(f.end + 4, 1, true), /분할 ZIP/],
    [f => f.view.setUint16(f.end + 6, 1, true), /분할 ZIP/],
    [f => f.view.setUint16(f.end + 10, 0xffff, true), /ZIP64/],
    [f => f.view.setUint32(f.end + 12, 0xffffffff, true), /ZIP64/],
    [f => f.view.setUint32(f.end + 16, 0xffffffff, true), /ZIP64/],
    [f => f.view.setUint32(f.central + 24, 0xffffffff, true), /ZIP64/],
    [f => f.view.setUint32(f.central + 42, 0xffffffff, true), /ZIP64/]
  ]) {
    const fixture = archiveFixture(); modify(fixture);
    await assert.rejects(ZIP.openBlob(new Blob([fixture.bytes])), pattern);
  }
});

test('openBlob rejects corrupt counts, offsets, overlapping entries and local/central inconsistencies', async () => {
  const mutations = [
    f => f.view.setUint32(f.end, 0, true),
    f => f.view.setUint16(f.end + 20, 1, true),
    f => f.view.setUint16(f.end + 8, 1, true),
    f => { f.view.setUint16(f.end + 8, 1, true); f.view.setUint16(f.end + 10, 1, true); },
    f => { f.view.setUint16(f.end + 8, 3, true); f.view.setUint16(f.end + 10, 3, true); },
    f => f.view.setUint32(f.end + 16, f.central + 1, true),
    f => f.view.setUint32(f.end + 12, 1, true),
    f => f.view.setUint32(f.central, 0, true),
    f => f.view.setUint32(f.central + 20, 0, true),
    f => f.view.setUint16(f.central + 28, 0xffff, true),
    f => f.view.setUint16(f.central + 28, 0, true),
    f => f.view.setUint16(f.central + 30, 1, true),
    f => f.view.setUint16(f.central + 32, 1, true),
    f => f.view.setUint16(f.central + 34, 1, true),
    f => f.view.setUint16(f.central + 36, 1, true),
    f => f.view.setUint32(f.central + 38, 0xa0000000, true),
    f => f.view.setUint16(f.central + 6, 45, true),
    f => f.view.setUint32(f.central + 42, 1, true),
    f => f.view.setUint32(f.members[1].central + 42, 0, true),
    f => f.view.setUint32(f.central + 24, f.central, true),
    f => f.view.setUint32(0, 0, true),
    f => f.view.setUint16(4, 45, true),
    f => f.view.setUint16(6, 0, true),
    f => f.view.setUint16(8, 8, true),
    f => f.view.setUint16(10, 1, true),
    f => f.view.setUint16(12, 1, true),
    f => f.view.setUint32(14, 0, true),
    f => f.view.setUint32(18, 0, true),
    f => f.view.setUint32(22, 0, true),
    f => f.view.setUint16(26, 1, true),
    f => f.view.setUint16(28, 1, true),
    f => { f.bytes[30] = 'z'.charCodeAt(0); }
  ];
  for (const modify of mutations) {
    const fixture = archiveFixture(); modify(fixture);
    await assert.rejects(ZIP.openBlob(new Blob([fixture.bytes])), /손상|지원하지/);
  }
  const complete = ZIP.pack([{name:'a', data:'data'}]);
  for (const length of [0, 21, 30, complete.length - 1]) {
    await assert.rejects(ZIP.openBlob(new Blob([complete.subarray(0, length)])), /ZIP/);
  }
  await assert.rejects(ZIP.openBlob(new Blob([complete, Uint8Array.of(0)])), /ZIP/);
});

test('entry CRC is checked lazily before returning its Blob and unrelated entries remain readable', async () => {
  const fixture = archiveFixture(); fixture.bytes[fixture.members[1].data] ^= 1;
  const opened = await ZIP.openBlob(new Blob([fixture.bytes]));
  assert.equal(await (await opened.read('one.txt')).text(), 'alpha');
  await assert.rejects(opened.read('two.txt'), /CRC.*손상/);
  const wrongCRC = archiveFixture(); wrongCRC.view.setUint32(14, 0, true); wrongCRC.view.setUint32(wrongCRC.central + 16, 0, true);
  const sameHeaders = await ZIP.openBlob(new Blob([wrongCRC.bytes]));
  await assert.rejects(sameHeaders.read('one.txt'), /CRC.*손상/);
});
