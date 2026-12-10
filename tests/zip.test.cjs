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
