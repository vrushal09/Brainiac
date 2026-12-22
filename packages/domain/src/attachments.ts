import { z } from 'zod';
import { idSchema } from './model.js';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_ISSUE_ATTACHMENTS = 50;
export const RASTER_ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
const OFFICE_ATTACHMENT_TYPES = [
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
] as const;
const attachmentTypes = [
  ...RASTER_ATTACHMENT_TYPES, ...OFFICE_ATTACHMENT_TYPES,
  'video/mp4', 'video/quicktime', 'video/webm',
  'application/pdf', 'text/plain', 'text/csv', 'text/markdown', 'application/json',
] as const;

export type AttachmentContentType = (typeof attachmentTypes)[number];
export const isRasterAttachment = (type: string): boolean =>
  RASTER_ATTACHMENT_TYPES.some((raster) => raster === type);

export const attachmentSchema = z.object({
  id: idSchema,
  issueId: idSchema,
  name: z.string().min(1).max(180),
  size: z.number().int().positive().max(MAX_ATTACHMENT_BYTES),
  contentType: z.enum(attachmentTypes).nullable(),
  kind: z.enum(['image', 'file']),
  uploadedBy: z.string().min(1).max(128),
  createdAt: z.number().int().nonnegative(),
  state: z.enum(['pending', 'ready', 'rejected']),
  rejectReason: z.enum(['unsupported-type', 'quota-exceeded', 'invalid-upload', 'access-revoked']).optional(),
  /** A copied file's original URL: Markdown images with this address render from the copy. */
  sourceUrl: z.string().max(2048).optional(),
});
export type Attachment = z.output<typeof attachmentSchema>;

const starts = (bytes: Uint8Array, signature: number[]) => signature.every((value, i) => bytes[i] === value);
const ascii = (bytes: Uint8Array, offset: number, length: number) =>
  String.fromCharCode(...bytes.subarray(offset, offset + length));

// Inspect ZIP directory entries without decompressing attacker-controlled data. Match the
// required OOXML parts, and exclude macro projects and ambiguous mixed Office containers.
function officeType(bytes: Uint8Array): AttachmentContentType | null {
  if (bytes.length < 22) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65_557)) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
    end--;
  }
  if (end < Math.max(0, bytes.length - 65_557)) return null;
  const count = view.getUint16(end + 10, true);
  const start = view.getUint32(end + 16, true);
  if (view.getUint32(end + 4, true) !== 0 || view.getUint16(end + 8, true) !== count
    || count > 10_000 || start + view.getUint32(end + 12, true) !== end) return null;

  const names = new Set<string>();
  const expected = ['word/document.xml', 'xl/workbook.xml', 'ppt/presentation.xml'];
  let entry = start;
  for (let i = 0; i < count; i++) {
    if (entry + 46 > end || view.getUint32(entry, true) !== 0x02014b50) return null;
    const length = view.getUint16(entry + 28, true);
    const next = entry + 46 + length + view.getUint16(entry + 30, true) + view.getUint16(entry + 32, true);
    if (next > end || length > 1024 || (view.getUint16(entry + 8, true) & 1)) return null;
    const local = view.getUint32(entry + 42, true);
    if (local + 30 + length > start || view.getUint32(local, true) !== 0x04034b50
      || view.getUint16(local + 26, true) !== length) return null;
    const name = ascii(bytes, entry + 46, length);
    if (name !== ascii(bytes, local + 30, length) || /(?:^|\/)vbaProject\.bin$/i.test(name)) return null;
    names.add(name);
    entry = next;
  }
  const matches = expected.filter((name) => names.has(name));
  if (entry !== end || !names.has('[Content_Types].xml') || !names.has('_rels/.rels') || matches.length !== 1) return null;
  return OFFICE_ATTACHMENT_TYPES[expected.findIndex((name) => names.has(name))] ?? null;
}

export function sniffAttachment(bytes: Uint8Array, name: string): AttachmentContentType | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  // Text, scripts and markup can share the same UTF-8 encoding. Accept the explicit
  // text formats below, reject active extensions and signatures, and serve as downloads.
  if (ext && /^(?:svgz?|html?|xhtml|xml|xsl|xslt|js|mjs|cjs|jsx|ts|tsx|exe|com|dll|msi|bat|cmd|ps1|sh|bash|zsh|py|rb|php|pl|jar|apk|app|dmg|scr|vbs|wsf|hta|wasm|docm|xlsm|pptm)$/.test(ext)) return null;
  if (starts(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) return 'image/png';
  if (starts(bytes, [255, 216, 255])) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(ascii(bytes, 0, 6))) return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  // Video containers are matched by both extension and signature: `ftyp` alone also starts HEIC and AVIF.
  if ((ext === 'mp4' || ext === 'm4v' || ext === 'mov') && ascii(bytes, 4, 4) === 'ftyp') return ext === 'mov' ? 'video/quicktime' : 'video/mp4';
  if (ext === 'webm' && starts(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm';
  if (ascii(bytes, 0, 5) === '%PDF-') return 'application/pdf';
  if (starts(bytes, [80, 75, 3, 4])) return officeType(bytes);
  if (bytes.includes(0)) return null;
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const trimmed = content.trimStart();
  if (ext === 'json' || /^(?:\{|\[)/.test(trimmed)) {
    try {
      JSON.parse(content);
      return 'application/json';
    } catch {
      if (ext === 'json') return null;
    }
  }
  if (/^\s*</.test(content) || /<\s*\/?(?:svg|html|head|body|script|iframe|object|embed)\b|<\?xml\b|<!doctype\s+html\b/i.test(content)
    || /^(?:#!|MZ|\s*(?:@echo\s+off\b|(?:import|export)\s+[\w{|*]|(?:const|let|var|function|class)\s+[\w$]|(?:alert|eval|require|fetch)\s*\(|(?:window|document|console)\.))/i.test(content)) return null;
  if (ext === 'csv') return 'text/csv';
  if (ext === 'md' || ext === 'markdown') return 'text/markdown';
  return !ext || ext === 'txt' ? 'text/plain' : null;
}
