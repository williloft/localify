/**
 * ID3v2 reading and writing for MP3.
 *
 * Every frame the editor does not own is copied byte for byte, and so is a
 * field that was not edited. Nothing is translated, so nothing can be lost or
 * rewritten on the way: the same promise mp4.ts keeps for M4A. A file keeps
 * its tag version, except v2.2, which is written as v2.3, and a file with no
 * ID3v2 tag, which gets a v2.3 one.
 */

import { imageMime } from './image';

/** The six fields the UI lets you edit. */
export interface EditableTags {
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  year: string;
  track: string;
}

export interface CoverArt {
  mime: string;
  data: Uint8Array;
}

/** One frame: its v2.3/v2.4 id, its flags and its bytes. */
export interface Frame {
  id: string;
  flags: number;
  body: Uint8Array;
}

interface Tag {
  version: 2 | 3 | 4;
  frames: Frame[];
  /** Where the audio starts. */
  end: number;
  /** What could not be understood, and so cannot be written back. */
  lost: string[];
}

const EMPTY: EditableTags = { title: '', artist: '', album: '', albumArtist: '', year: '', track: '' };

const FIELDS: { key: keyof EditableTags; ids: string[] }[] = [
  { key: 'title', ids: ['TIT2'] },
  { key: 'artist', ids: ['TPE1'] },
  { key: 'album', ids: ['TALB'] },
  { key: 'albumArtist', ids: ['TPE2'] },
  // v2.4 has one timestamp. v2.3 splits it: TYER "1998" and TDAT "1705" (day, month).
  { key: 'year', ids: ['TDRC', 'TYER'] },
  { key: 'track', ids: ['TRCK'] },
];

/** v2.2 ids and what v2.3 calls them. The contents are laid out the same, except PIC. */
const V22: Record<string, string> = {
  BUF: 'RBUF', CNT: 'PCNT', COM: 'COMM', EQU: 'EQUA', ETC: 'ETCO', GEO: 'GEOB', IPL: 'IPLS', MCI: 'MCDI', PIC: 'APIC',
  POP: 'POPM', REV: 'RVRB', RVA: 'RVAD', SLT: 'SYLT', STC: 'SYTC', TAL: 'TALB', TBP: 'TBPM', TCM: 'TCOM', TCO: 'TCON',
  TCP: 'TCMP', TCR: 'TCOP', TDA: 'TDAT', TDY: 'TDLY', TEN: 'TENC', TFT: 'TFLT', TIM: 'TIME', TKE: 'TKEY', TLA: 'TLAN',
  TLE: 'TLEN', TMT: 'TMED', TOA: 'TOPE', TOF: 'TOFN', TOL: 'TOLY', TOR: 'TORY', TOT: 'TOAL', TP1: 'TPE1', TP2: 'TPE2',
  TP3: 'TPE3', TP4: 'TPE4', TPA: 'TPOS', TPB: 'TPUB', TRC: 'TSRC', TRD: 'TRDA', TRK: 'TRCK', TS2: 'TSO2', TSA: 'TSOA',
  TSC: 'TSOC', TSI: 'TSIZ', TSP: 'TSOP', TSS: 'TSSE', TST: 'TSOT', TT1: 'TIT1', TT2: 'TIT2', TT3: 'TIT3', TXT: 'TEXT',
  TXX: 'TXXX', TYE: 'TYER', UFI: 'UFID', ULT: 'USLT', WAF: 'WOAF', WAR: 'WOAR', WAS: 'WOAS', WCM: 'WCOM', WCP: 'WCOP',
  WPB: 'WPUB', WXX: 'WXXX',
};

// --- bytes ------------------------------------------------------------------

const latin1 = new TextDecoder('latin1');
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const uint32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
/** ID3's sizes use seven bits per byte, so they never look like an MPEG sync. */
const syncsafe = (b: Uint8Array, o: number) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
const toSyncsafe = (n: number) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
const toUint32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

/** Undo "unsynchronisation": a zero byte put after every 0xFF. */
function resync(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0) i++;
  }
  return out.slice(0, n);
}

// --- parsing ----------------------------------------------------------------

const FRAME_ID = /^[A-Z][A-Z0-9]{2}[A-Z0-9 ]?$/;

function parseTag(buf: Uint8Array): Tag | null {
  if (buf.length < 10 || latin1.decode(buf.subarray(0, 3)) !== 'ID3' || buf[3] < 2 || buf[3] > 4) return null;
  const version = buf[3] as Tag['version'];
  const flags = buf[5];
  const size = syncsafe(buf, 6);
  const end = 10 + size + (version === 4 && flags & 0x10 ? 10 : 0);

  let b = buf.subarray(10, 10 + size);
  // v2.4 marks this per frame instead, below.
  if (version < 4 && flags & 0x80) b = resync(b);

  let off = 0;
  if (version > 2 && flags & 0x40) off = version === 3 ? 4 + uint32(b, 0) : syncsafe(b, 0);

  const idLen = version === 2 ? 3 : 4;
  const headLen = version === 2 ? 6 : 10;
  const idAt = (o: number) => latin1.decode(b.subarray(o, o + idLen));
  /** Padding, the end of the tag, or another frame. */
  const plausible = (o: number) => o === b.length || (o < b.length && (b[o] === 0 || FRAME_ID.test(idAt(o))));

  const frames: Frame[] = [];
  const lost: string[] = [];
  while (off + headLen <= b.length && b[off] !== 0) {
    const id = idAt(off);
    const body = off + headLen;
    let len = version === 2 ? (b[off + 3] << 16) | (b[off + 4] << 8) | b[off + 5]
      : version === 3 ? uint32(b, off + 4) : syncsafe(b, off + 4);
    // Old iTunes wrote plain sizes in v2.4 tags. They differ from 128 bytes up.
    if (version === 4 && !plausible(body + len) && plausible(body + uint32(b, off + 4))) len = uint32(b, off + 4);
    if (!FRAME_ID.test(id) || body + len > b.length) { lost.push('Ulæselig del af tagget'); break; }

    const data = b.slice(body, body + len);
    off = body + len;

    if (version === 2) {
      if (!V22[id]) lost.push(id);
      else frames.push({ id: V22[id], flags: 0, body: id === 'PIC' ? pictureFromV22(data) : data });
      continue;
    }
    let frameFlags = (b[body - 2] << 8) | b[body - 1];
    // Some writers only set the tag's flag. Say it on the frame, since the tag's is not written back.
    if (version === 4 && flags & 0x80) frameFlags |= 0x02;
    frames.push({ id, flags: frameFlags, body: data });
  }
  return { version, frames, end, lost };
}

/** PIC names its format with three letters where APIC has a MIME type. */
function pictureFromV22(b: Uint8Array): Uint8Array {
  const mime = latin1.decode(b.subarray(1, 4)).toUpperCase() === 'PNG' ? 'image/png' : 'image/jpeg';
  return concat([b.subarray(0, 1), ascii(mime), Uint8Array.of(0), b.subarray(4)]);
}

/** A frame's plain content, or null when it is compressed or encrypted. Such a frame is still copied. */
function contentOf(tag: Tag, f: Frame): Uint8Array | null {
  if (tag.version < 4) return f.flags & 0xc0 ? null : f.flags & 0x20 ? f.body.subarray(1) : f.body;
  if (f.flags & 0x0c) return null;
  let b = f.body;
  if (f.flags & 0x40) b = b.subarray(1);
  if (f.flags & 0x01) b = b.subarray(4);
  return f.flags & 0x02 ? resync(b) : b;
}

// --- text -------------------------------------------------------------------

function decode(encoding: number, b: Uint8Array): string {
  if (encoding === 0) return latin1.decode(b);
  if (encoding === 3) return new TextDecoder().decode(b);
  if (encoding === 2 || (b[0] === 0xfe && b[1] === 0xff)) return new TextDecoder('utf-16be').decode(b);
  return new TextDecoder('utf-16le').decode(b);
}

const values = (b: Uint8Array | null) =>
  b && b.length ? decode(b[0], b.subarray(1)).split('\0').map((s) => s.replace(/^\ufeff/, '')) : [];

/** Several values, as v2.4 allows, read as "A/B": how v2.3 writes them, and AC/DC stays AC/DC. */
const textOf = (b: Uint8Array | null) => values(b).filter(Boolean).join('/');

function utf16(s: string): Uint8Array {
  const out = new Uint8Array(2 + s.length * 2);
  out.set([0xff, 0xfe]);
  for (let i = 0; i < s.length; i++) out.set([s.charCodeAt(i) & 0xff, s.charCodeAt(i) >> 8], 2 + i * 2);
  return out;
}

const encodeText = (version: 3 | 4, s: string) =>
  version === 4 ? concat([Uint8Array.of(3), new TextEncoder().encode(s)]) : concat([Uint8Array.of(1), utf16(s)]);

/** New v2.3 frames, for what an M4A brings along when it becomes an MP3. */
export const textFrame = (id: string, value: string): Frame => ({ id, flags: 0, body: encodeText(3, value) });
/** COMM and USLT: a language and a description before the text. */
export const languageFrame = (id: 'COMM' | 'USLT', value: string): Frame =>
  ({ id, flags: 0, body: concat([Uint8Array.of(1), ascii('und'), utf16(''), new Uint8Array(2), utf16(value)]) });
export const customFrame = (description: string, value: string): Frame =>
  ({ id: 'TXXX', flags: 0, body: concat([Uint8Array.of(1), utf16(description), new Uint8Array(2), utf16(value)]) });

/** An APIC frame in Latin-1. Type 3 is the front cover, 0 is "other"; pictures must differ in type or description. */
export const pictureFrame = (cover: CoverArt, type = 3, description = ''): Frame =>
  ({ id: 'APIC', flags: 0, body: concat([Uint8Array.of(0), ascii(cover.mime), Uint8Array.of(0, type), ascii(description), Uint8Array.of(0), cover.data]) });

// --- the fields and the cover -------------------------------------------------

function fieldValue(tag: Tag, ids: string[]): string {
  const frame = ids.map((id) => tag.frames.find((f) => f.id === id)).find(Boolean);
  if (!frame) return '';
  const value = textOf(contentOf(tag, frame));
  if (frame.id !== 'TYER' || !/^\d{4}$/.test(value)) return value;
  const date = tag.frames.find((f) => f.id === 'TDAT');
  const ddmm = date ? textOf(contentOf(tag, date)) : '';
  return /^\d{4}$/.test(ddmm) ? `${value}-${ddmm.slice(2)}-${ddmm.slice(0, 2)}` : value;
}

function yearFrames(version: 3 | 4, value: string): Frame[] {
  if (version === 4) return [{ id: 'TDRC', flags: 0, body: encodeText(4, value) }];
  const full = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return full ? [textFrame('TYER', full[1]), textFrame('TDAT', full[3] + full[2])] : [textFrame('TYER', value)];
}

function pictureOf(tag: Tag, frame: Frame): { type: number; cover: CoverArt } | null {
  const b = contentOf(tag, frame);
  const mimeEnd = b ? b.indexOf(0, 1) : -1;
  if (!b || mimeEnd < 0) return null;
  let off = mimeEnd + 2;
  const wide = b[0] === 1 || b[0] === 2;
  while (off < b.length && (b[off] !== 0 || (wide && b[off + 1] !== 0))) off += wide ? 2 : 1;
  const data = b.slice(off + (wide ? 2 : 1));
  const named = latin1.decode(b.subarray(1, mimeEnd)).toLowerCase();
  const mime = imageMime(data) ?? (named.includes('/') ? named : `image/${named || 'jpeg'}`);
  return { type: b[mimeEnd + 1], cover: { mime, data } };
}

/** The front cover, else the first picture there is. */
function frontCover(tag: Tag): { frame: Frame; cover: CoverArt } | null {
  const all = tag.frames
    .filter((f) => f.id === 'APIC')
    .flatMap((frame) => { const p = pictureOf(tag, frame); return p ? [{ frame, ...p }] : []; });
  return all.find((p) => p.type === 3) ?? all[0] ?? null;
}

function sameCover(a: CoverArt | null, b: CoverArt | null): boolean {
  if (a === b) return true;
  return !!a && !!b && a.data.length === b.data.length && a.data.every((x, i) => x === b.data[i]);
}

// --- older tags at the end of the file ----------------------------------------

/** Where ID3v1 keeps the fields it has: offset into its 128 bytes, and length. */
const V1_FIELDS = { title: [3, 30], artist: [33, 30], album: [63, 30], year: [93, 4] } as const;

const hasV1 = (b: Uint8Array) => b.length >= 128 && latin1.decode(b.subarray(b.length - 128, b.length - 125)) === 'TAG';

function readV1(buf: Uint8Array): EditableTags | null {
  if (!hasV1(buf)) return null;
  const b = buf.subarray(buf.length - 128);
  const out = { ...EMPTY };
  for (const [key, [off, len]] of Object.entries(V1_FIELDS) as [keyof typeof V1_FIELDS, readonly [number, number]][]) {
    out[key] = latin1.decode(b.subarray(off, off + len)).split('\0')[0].trim();
  }
  // v1.1: a zero, then the track number, at the end of the comment.
  if (b[125] === 0 && b[126]) out.track = String(b[126]);
  return out;
}

/** Keep an ID3v1 tag in step with the edits, or an old player would show the old names. */
function updateV1(audio: Uint8Array, before: EditableTags, after: EditableTags): void {
  if (!hasV1(audio)) return;
  const start = audio.length - 128;
  for (const [key, [off, len]] of Object.entries(V1_FIELDS) as [keyof typeof V1_FIELDS, readonly [number, number]][]) {
    if (after[key] === before[key]) continue;
    // Latin-1 only; anything else becomes "?", as other taggers do.
    const chars = [...after[key]].slice(0, len).map((c) => { const p = c.codePointAt(0)!; return p < 256 ? p : 63; });
    audio.fill(0, start + off, start + off + len);
    audio.set(chars, start + off);
  }
  const track = parseInt(after.track, 10);
  if (after.track !== before.track && audio[start + 125] === 0) audio[start + 126] = track > 0 && track < 256 ? track : 0;
}

/** An APE tag's names and cover, for files that have nothing else. The tag itself is left where it is. */
function readApe(buf: Uint8Array): { editable: EditableTags; cover: CoverArt | null } | null {
  const end = buf.length - (hasV1(buf) ? 128 : 0);
  if (end < 32 || latin1.decode(buf.subarray(end - 32, end - 24)) !== 'APETAGEX') return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = end - view.getUint32(end - 20, true);
  if (off < 0) return null;
  const editable = { ...EMPTY };
  let cover: CoverArt | null = null;
  const KEYS: Record<string, keyof EditableTags> = { title: 'title', artist: 'artist', album: 'album', 'album artist': 'albumArtist', year: 'year', track: 'track' };
  for (let left = view.getUint32(end - 16, true); left > 0 && off + 8 < end - 32; left--) {
    const len = view.getUint32(off, true);
    const keyEnd = buf.indexOf(0, off + 8);
    const start = keyEnd + 1;
    if (keyEnd < 0 || start + len > end - 32) break;
    const key = latin1.decode(buf.subarray(off + 8, keyEnd)).toLowerCase();
    const value = buf.subarray(start, start + len);
    if (KEYS[key]) editable[KEYS[key]] = new TextDecoder().decode(value).split('\0').join('/');
    if (key === 'cover art (front)') {
      const data = value.slice(value.indexOf(0) + 1);
      const mime = imageMime(data);
      if (mime) cover = { mime, data };
    }
    off = start + len;
  }
  return { editable, cover };
}

// --- the two entry points -----------------------------------------------------

export interface ReadResult {
  editable: EditableTags;
  cover: CoverArt | null;
  /** Names of the frames that ride along untouched, for display. */
  carriedNames: string[];
  /** What cannot be written back. Nearly always empty. */
  unsupported: string[];
  /** Which tag the values came from, for display. */
  sourceVersion: string;
}

export function readTags(buffer: ArrayBuffer): ReadResult {
  const buf = new Uint8Array(buffer);
  const tag = parseTag(buf);
  let editable = { ...EMPTY };
  if (tag) for (const { key, ids } of FIELDS) editable[key] = fieldValue(tag, ids);
  const front = tag && frontCover(tag);
  let cover = front?.cover ?? null;
  let sourceVersion = tag ? `ID3v2.${tag.version}` : 'ingen tag';

  // No names in ID3v2, or only the encoder's: an older tag at the end may have them.
  if (Object.values(editable).every((v) => !v)) {
    const ape = readApe(buf);
    const v1 = readV1(buf);
    if (ape || v1) {
      editable = ape?.editable ?? v1!;
      cover ??= ape?.cover ?? null;
      sourceVersion = ape ? 'APE' : 'ID3v1';
    }
  }
  if (!tag) return { editable, cover, carriedNames: [], unsupported: [], sourceVersion };

  const shown = new Set(FIELDS.flatMap((f) => f.ids));
  if (tag.version < 4) shown.add('TDAT');
  const carriedNames = tag.frames
    .filter((f) => !shown.has(f.id) && f !== front?.frame)
    .map((f) => {
      const description = f.id === 'TXXX' ? values(contentOf(tag, f))[0] : '';
      return description ? `TXXX:${description}` : f.id;
    });

  return { editable, cover, carriedNames, unsupported: tag.lost, sourceVersion };
}

export interface WriteInput {
  /** The ORIGINAL file bytes. What is not edited is copied from here. */
  buffer: ArrayBuffer;
  editable: EditableTags;
  cover: CoverArt | null;
  /** Frames to add, from the M4A this MP3 was made from. */
  extra?: Frame[];
}

export interface WriteResult {
  blob: Blob;
  /** What could not be written: surfaced, not swallowed. */
  failed: string[];
}

/** Room for a player or tagger to change a few letters without moving the audio. */
const PADDING = 1024;

export function writeTags({ buffer, editable, cover, extra = [] }: WriteInput): WriteResult {
  const buf = new Uint8Array(buffer);
  const tag = parseTag(buf);
  const before = readTags(buffer);
  const version = tag?.version === 4 ? 4 : 3;
  const failed: string[] = [];
  let frames = [...(tag?.frames ?? []), ...extra];

  for (const { key, ids } of FIELDS) {
    // Not edited: the original frame stays, down to its encoding.
    if (tag && editable[key] === fieldValue(tag, ids)) continue;
    const old = new Set(key === 'year' && version === 3 ? [...ids, 'TDAT'] : ids);
    const at = frames.findIndex((f) => old.has(f.id));
    frames = frames.filter((f) => !old.has(f.id));
    if (!editable[key]) continue;
    const next = key === 'year' ? yearFrames(version, editable.year) : [{ id: ids[0], flags: 0, body: encodeText(version, editable[key]) }];
    frames.splice(at < 0 ? frames.length : at, 0, ...next);
  }

  const old = tag && frontCover(tag);
  if (!sameCover(cover, old?.cover ?? null)) {
    const mime = cover && imageMime(cover.data);
    if (cover && !mime) {
      failed.push('Coverbillede'); // and the cover already there stays
    } else {
      if (old) frames = frames.filter((f) => f !== old.frame);
      if (cover && mime) {
        frames.push(pictureFrame({ mime, data: cover.data }));
      }
    }
  }

  const parts = frames.flatMap((f) => [
    Uint8Array.of(...ascii(f.id), ...(version === 4 ? toSyncsafe : toUint32)(f.body.length), f.flags >> 8, f.flags & 255),
    f.body,
  ]);
  const size = parts.reduce((n, p) => n + p.length, 0) + PADDING;
  const header = Uint8Array.of(...ascii('ID3'), version, 0, 0, ...toSyncsafe(size));

  const audio = buf.slice(tag?.end ?? 0);
  updateV1(audio, before.editable, editable);
  return { blob: new Blob([header, ...parts, new Uint8Array(PADDING), audio] as BlobPart[], { type: 'audio/mpeg' }), failed };
}
