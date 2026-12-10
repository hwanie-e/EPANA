/* Dependency-free ZIP (stored/uncompressed entries), for local ABF batch export.
 * pack([{name, data}], {date?}) -> Uint8Array. data accepts UTF-8 text,
 * ArrayBuffer or Uint8Array (including a view with a nonzero byteOffset).
 * A fixed 1980-01-01 UTC DOS timestamp is used unless a Date is supplied.
 * ZIP64 is deliberately unsupported; names are checked for safe extraction on
 * Windows, and case-insensitive collisions are rejected rather than overwritten.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.EphysZip = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MAX_U32 = 0xffffffff, MAX_ENTRIES = 0xfffe;
  const encoder = new TextEncoder();
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  function fail(message) { throw new Error(message); }
  function crc32(bytes) {
    if (!(bytes instanceof Uint8Array)) fail('CRC 계산에는 바이트 데이터가 필요합니다.');
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function unicodeIsValid(text) {
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = text.charCodeAt(++i);
        if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      } else if (c >= 0xdc00 && c <= 0xdfff) return false;
    }
    return true;
  }
  function validateName(name) {
    if (typeof name !== 'string' || !name || !unicodeIsValid(name)) fail('ZIP 파일 이름이 비어 있거나 올바르지 않습니다.');
    if (/[\\<>:"|?*\x00-\x1f\x7f]/.test(name) || name.startsWith('/') || name.endsWith('/'))
      fail('ZIP 파일 이름에 사용할 수 없는 문자나 절대 경로가 있습니다.');
    for (const part of name.split('/')) {
      if (!part || part === '.' || part === '..' || /[ .]$/.test(part))
        fail('ZIP 파일 이름에 안전하지 않은 경로가 있습니다.');
      if (/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)(?:\.|$)/i.test(part))
        fail('Windows에서 사용할 수 없는 ZIP 파일 이름입니다.');
    }
    const bytes = encoder.encode(name);
    if (bytes.length > 0xffff) fail('ZIP 파일 이름이 너무 깁니다.');
    return bytes;
  }
  function bytesOf(data) {
    if (typeof data === 'string') return encoder.encode(data);
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    fail('ZIP에 저장할 데이터는 텍스트 또는 바이트 배열이어야 합니다.');
  }
  function dosTimestamp(options) {
    const date = options && options.date !== undefined ? options.date : new Date('1980-01-01T00:00:00Z');
    if (!(date instanceof Date) || !Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1980 || date.getUTCFullYear() > 2107)
      fail('ZIP 날짜는 1980년부터 2107년 사이여야 합니다.');
    return { time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
      date: ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate() };
  }
  function checkedSize(value) {
    // 0xffffffff is the ZIP64 sentinel, so it is not an allowed classic ZIP size.
    if (!Number.isSafeInteger(value) || value < 0 || value >= MAX_U32)
      fail('ZIP 파일이 너무 큽니다. 4 GB 미만으로 나누어 저장하세요.');
    return value;
  }
  function pack(entries, options) {
    if (!Array.isArray(entries)) fail('ZIP에 넣을 파일 목록이 필요합니다.');
    if (entries.length > MAX_ENTRIES) fail('한 ZIP에 담을 파일 수가 너무 많습니다. 목록을 나누어 저장하세요.');
    const stamp = dosTimestamp(options), names = new Set(), directories = new Set(), files = [];
    let localSize = 0, centralSize = 0;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') fail('ZIP 파일 항목이 올바르지 않습니다.');
      const name = validateName(entry.name), key = entry.name.toLowerCase();
      if (names.has(key)) fail('ZIP 안에 같은 이름의 파일이 있습니다: ' + entry.name);
      if (directories.has(key)) fail('ZIP 안의 파일과 폴더 이름이 충돌합니다: ' + entry.name);
      const parts = key.split('/');
      for (let j = 1; j < parts.length; j++) {
        const directory = parts.slice(0, j).join('/');
        if (names.has(directory)) fail('ZIP 안의 파일과 폴더 이름이 충돌합니다: ' + entry.name);
        directories.add(directory);
      }
      names.add(key);
      const data = bytesOf(entry.data); checkedSize(data.byteLength);
      files.push({name, data, offset: localSize});
      localSize = checkedSize(localSize + 30 + name.byteLength + data.byteLength);
      centralSize = checkedSize(centralSize + 46 + name.byteLength);
    }
    const size = checkedSize(localSize + centralSize + 22);
    let result;
    try { result = new Uint8Array(size); }
    catch (_) { fail('ZIP을 만들 메모리가 부족합니다. 기록을 적은 수로 나누어 저장하세요.'); }
    const view = new DataView(result.buffer);
    const u16 = (p, n) => view.setUint16(p, n, true), u32 = (p, n) => view.setUint32(p, n, true);
    let central = localSize;
    for (const file of files) {
      const {name, data, offset} = file, crc = crc32(data), n = data.byteLength;
      u32(offset, 0x04034b50); u16(offset + 4, 20); u16(offset + 6, 0x0800); // UTF-8
      u16(offset + 8, 0); u16(offset + 10, stamp.time); u16(offset + 12, stamp.date);
      u32(offset + 14, crc); u32(offset + 18, n); u32(offset + 22, n);
      u16(offset + 26, name.byteLength); u16(offset + 28, 0);
      result.set(name, offset + 30); result.set(data, offset + 30 + name.byteLength);
      u32(central, 0x02014b50); u16(central + 4, 20); u16(central + 6, 20); u16(central + 8, 0x0800);
      u16(central + 10, 0); u16(central + 12, stamp.time); u16(central + 14, stamp.date);
      u32(central + 16, crc); u32(central + 20, n); u32(central + 24, n);
      u16(central + 28, name.byteLength); u16(central + 30, 0); u16(central + 32, 0);
      u16(central + 34, 0); u16(central + 36, 0); u32(central + 38, 0); u32(central + 42, offset);
      result.set(name, central + 46); central += 46 + name.byteLength;
    }
    u32(central, 0x06054b50); u16(central + 4, 0); u16(central + 6, 0);
    u16(central + 8, files.length); u16(central + 10, files.length);
    u32(central + 12, centralSize); u32(central + 16, localSize); u16(central + 20, 0);
    return result;
  }
  // The Set stores lowercase reservation keys. Do not add unnormalized names to it.
  function uniqueName(name, usedNames) {
    validateName(name);
    if (!(usedNames instanceof Set)) fail('파일 이름 중복을 확인할 목록이 필요합니다.');
    const slash = name.lastIndexOf('/'), base = name.slice(slash + 1), dot = base.lastIndexOf('.');
    const prefix = name.slice(0, slash + 1), stem = dot > 0 ? base.slice(0, dot) : base, extension = dot > 0 ? base.slice(dot) : '';
    let candidate = name, count = 1;
    while (usedNames.has(candidate.toLowerCase())) candidate = prefix + stem + ' (' + (++count) + ')' + extension;
    validateName(candidate); usedNames.add(candidate.toLowerCase());
    return candidate;
  }
  return {pack, crc32, uniqueName};
});
