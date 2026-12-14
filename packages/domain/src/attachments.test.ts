import { describe, expect, it } from 'vitest';
import { sniffAttachment } from './attachments.js';

const text = (value: string) => new TextEncoder().encode(value);

function zipWithEntries(names: string[]) {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const name of names) {
    const bytes = text(name);
    const entry = new Uint8Array(30);
    new DataView(entry.buffer).setUint32(0, 0x04034b50, true);
    new DataView(entry.buffer).setUint16(26, bytes.length, true);
    local.push(entry, bytes);
    const directory = new Uint8Array(46);
    new DataView(directory.buffer).setUint32(0, 0x02014b50, true);
    new DataView(directory.buffer).setUint16(28, bytes.length, true);
    new DataView(directory.buffer).setUint32(42, offset, true);
    central.push(directory, bytes);
    offset += entry.length + bytes.length;
  }
  const end = new Uint8Array(22);
  new DataView(end.buffer).setUint32(0, 0x06054b50, true);
  new DataView(end.buffer).setUint16(8, names.length, true);
  new DataView(end.buffer).setUint16(10, names.length, true);
  new DataView(end.buffer).setUint32(12, central.reduce((sum, part) => sum + part.length, 0), true);
  new DataView(end.buffer).setUint32(16, offset, true);
  const parts = [...local, ...central, end];
  const zip = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let position = 0;
  for (const part of parts) {
    zip.set(part, position);
    position += part.length;
  }
  return zip;
}

describe('attachment content detection', () => {
  it.each([
    ['image/png', Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)],
    ['image/jpeg', Uint8Array.of(255, 216, 255)],
    ['image/gif', text('GIF89a')],
    ['image/webp', text('RIFFxxxxWEBP')],
    ['application/pdf', text('%PDF-1.7')],
  ])('identifies %s by content', (mime, bytes) => {
    expect(sniffAttachment(bytes, 'wrong.txt')).toBe(mime);
  });

  it.each([
    ['word/document.xml', 'wordprocessingml.document'],
    ['xl/workbook.xml', 'spreadsheetml.sheet'],
    ['ppt/presentation.xml', 'presentationml.presentation'],
  ])('recognizes the OOXML root %s', (root, suffix) => {
    expect(sniffAttachment(zipWithEntries(['[Content_Types].xml', '_rels/.rels', root]), 'office.bin'))
      .toBe('application/vnd.openxmlformats-officedocument.' + suffix);
  });

  it('rejects arbitrary ZIPs, malformed directories, and Office macro projects', () => {
    expect(sniffAttachment(zipWithEntries(['notes.txt']), 'notes.docx')).toBeNull();
    const office = zipWithEntries(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
    expect(sniffAttachment(office.subarray(0, office.length - 1), 'office.docx')).toBeNull();
    expect(sniffAttachment(zipWithEntries(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/vbaProject.bin']), 'office.docx'))
      .toBeNull();
  });

  it.each([
    ['readme.txt', 'नमस्ते', 'text/plain'],
    ['data.csv', 'one,two\nthree,four', 'text/csv'],
    ['readme.md', '# A heading', 'text/markdown'],
    ['data.json', '{"hello":"world"}', 'application/json'],
  ])('classifies UTF-8 %s', (name, value, mime) => {
    expect(sniffAttachment(text(value), name)).toBe(mime);
  });

  it.each([
    ['photo.png', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['photo.png', '<!DOCTYPE html><html><script>alert(1)</script></html>'],
    ['data.txt', '<?xml version="1.0"?><record />'],
    ['notes.txt', 'console.log("script")'],
    ['script.js', 'doSomething()'],
    ['notes.txt', 'MZ'],
    ['notes.txt', '#!/bin/sh'],
    ['notes.txt', 'hello\0world'],
    ['data.json', 'invalid JSON'],
  ])('rejects disallowed content in %s', (name, value) => {
    expect(sniffAttachment(text(value), name)).toBeNull();
  });

  it('accepts videos only when the extension and the container agree', () => {
    const mp4 = new Uint8Array([0, 0, 0, 24, ...text('ftypmp42'), 0, 0, 0, 0]);
    expect(sniffAttachment(mp4, 'ref.mp4')).toBe('video/mp4');
    expect(sniffAttachment(mp4, 'ref.MOV')).toBe('video/quicktime');
    expect(sniffAttachment(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0]), 'ref.webm')).toBe('video/webm');
    expect(sniffAttachment(mp4, 'photo.heic')).toBeNull();
    expect(sniffAttachment(new Uint8Array([0, 1, 2, 3, 0, 0, 0, 0]), 'ref.mp4')).toBeNull();
  });

  it('rejects invalid UTF-8', () => {
    expect(sniffAttachment(Uint8Array.of(0xc3, 0x28), 'text.txt')).toBeNull();
  });
});
