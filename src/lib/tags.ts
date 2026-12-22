/**
 * One interface over MP3 and M4A.
 *
 * The UI should not care which container it is looking at: the same six fields,
 * the same cover, the same promise that untouched metadata survives. The two
 * formats reach that promise very differently, and the difference is worth
 * knowing:
 *
 *  - MP3: id3.ts copies every frame the editor does not own, byte for byte.
 *  - M4A: mp4.ts does the same with items, and corrects the audio offsets.
 *
 * Only a change of format translates anything, and what has no counterpart is
 * shown before saving.
 */

import {
  readTags as readId3,
  writeTags as writeId3,
  textFrame,
  languageFrame,
  customFrame,
  pictureFrame,
  type EditableTags,
  type CoverArt,
  type Frame,
} from './id3';
import { imageMime } from './image';
import { isCompleteMp4, readMp4Tags, writeMp4Tags, type IlstItem, type Mp4Cover } from './mp4';
import { m4aToMp3, DEFAULT_BITRATE } from './transcode';

export type { EditableTags, CoverArt } from './id3';

export type AudioFormat = 'mp3' | 'm4a';

/** What the editor does not show. An MP3's is copied from the file itself when it is written. */
export type Carried =
  | { format: 'mp3' }
  | { format: 'm4a'; items: IlstItem[] };

export interface FileTags {
  format: AudioFormat;
  editable: EditableTags;
  cover: CoverArt | null;
  carried: Carried;
  /** Names of preserved fields, for display. */
  carriedNames: string[];
  /** Fields that cannot be written back — shown before saving, never dropped quietly. */
  unsupported: string[];
  /** e.g. "ID3v2.3" or "MP4 (iTunes)". */
  sourceVersion: string;
  durationSec: number | null;
}

const MP4_BRANDS = ['ftyp'];

/**
 * Detect by content, not by extension. A file named .mp3 that is really an
 * MPEG-4 container is common enough (downloads, careless converters) that
 * trusting the name would fail on exactly the files people need help with.
 */
export function sniffFormat(buffer: ArrayBuffer): AudioFormat | null {
  const b = new Uint8Array(buffer);
  if (b.length < 12) return null;

  // MP4: a 'ftyp' box at offset 4.
  const tag = String.fromCharCode(b[4], b[5], b[6], b[7]);
  if (MP4_BRANDS.includes(tag)) return 'm4a';

  // MP3: an ID3 tag, or a raw MPEG frame sync.
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'mp3';
  // The two layer bits are 0 in raw AAC, which starts with the same sync but is not an MP3.
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return 'mp3';

  return null;
}

export function acceptsFile(name: string): boolean {
  return /\.(mp3|m4a|m4b|mp4)$/i.test(name);
}

/**
 * A file that could not be read, with a message meant for the person who
 * picked it. The parsers' own errors ("ID3v2 tag size 813 exceeds…") say
 * nothing to them, so they are replaced, not passed on.
 */
export class ReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReadError';
  }
}

const DAMAGED = 'Filen er beskadiget eller ufuldstændig og kan ikke læses.';

export async function readFileTags(buffer: ArrayBuffer): Promise<FileTags> {
  try {
    return await readKnownFormat(buffer);
  } catch (e) {
    throw e instanceof ReadError ? e : new ReadError(DAMAGED);
  }
}

async function readKnownFormat(buffer: ArrayBuffer): Promise<FileTags> {
  const format = sniffFormat(buffer);
  if (!format) throw new ReadError('Ukendt filformat. Kun MP3 og M4A understøttes.');

  if (format === 'mp3') {
    // Rejects damaged files, and knows the duration. The tags are read by our own code.
    const md = await (await import('music-metadata')).parseBuffer(new Uint8Array(buffer), { mimeType: 'audio/mpeg' });
    const r = readId3(buffer);
    return {
      format,
      editable: r.editable,
      cover: r.cover,
      carried: { format: 'mp3' },
      carriedNames: r.carriedNames,
      unsupported: r.unsupported,
      sourceVersion: r.sourceVersion,
      durationSec: md.format.duration ?? null,
    };
  }

  if (!isCompleteMp4(buffer)) throw new ReadError('Filen er ikke hel. Hent eller kopiér den igen, og prøv så.');
  const r = readMp4Tags(buffer);
  // Duration is not in ilst; ask the parser that already knows every container.
  let durationSec: number | null = null;
  try {
    const md = await (await import('music-metadata')).parseBuffer(new Uint8Array(buffer), { mimeType: 'audio/mp4' });
    durationSec = md.format.duration ?? null;
  } catch {
    // A duration we cannot read is cosmetic; never fail the whole read for it.
  }

  return {
    format,
    editable: { ...r.tags, album: r.tags.album },
    cover: r.cover ? { mime: r.cover.mime, data: r.cover.data } : null,
    carried: { format: 'm4a', items: r.carried },
    carriedNames: r.carriedNames,
    // Nothing is translated on this path, so nothing can fail to translate.
    unsupported: [],
    sourceVersion: r.hasIlst ? 'MP4 (iTunes-tags)' : 'MP4 (ingen tags)',
    durationSec,
  };
}

export interface WriteInput {
  buffer: ArrayBuffer;
  format: AudioFormat;
  editable: EditableTags;
  cover: CoverArt | null;
  carried: Carried;
}

export interface WriteOutput {
  blob: Blob;
  /** Fields that failed to write despite being mapped. Always empty for M4A. */
  failed: string[];
}

export function writeFileTags({ buffer, format, editable, cover, carried }: WriteInput): WriteOutput {
  if (format === 'mp3') {
    return writeId3({ buffer, editable, cover });
  }

  if (carried.format !== 'm4a') throw new Error('Formatet og de bevarede felter passer ikke sammen.');
  const mp4Cover: Mp4Cover | null = cover ? { mime: cover.mime, data: cover.data } : null;
  const out = writeMp4Tags({
    buffer,
    tags: {
      title: editable.title,
      artist: editable.artist,
      album: editable.album,
      albumArtist: editable.albumArtist,
      year: editable.year,
      track: editable.track,
    },
    cover: mp4Cover,
    carried: carried.items,
  });
  return { blob: new Blob([out as BlobPart], { type: 'audio/mp4' }), failed: [] };
}


// --- converting between containers ------------------------------------------

/**
 * MP4 items that have a faithful ID3 equivalent.
 *
 * Raw MP4 bytes mean nothing inside an MP3, so a format change is the one case
 * where preserved fields must actually be translated. Anything not on this list
 * cannot survive the crossing, and the UI says which ones before you convert
 * rather than dropping them quietly.
 */
type FrameMaker = (text: string) => Frame;

const asText = (id: string): FrameMaker => (t) => textFrame(id, t);

// Partial: an unknown four-char name has no entry, and the lookup must be
// allowed to come back undefined.
const MP4_TO_ID3: Partial<Record<string, FrameMaker>> = {
  '\u00a9wrt': asText('TCOM'),
  '\u00a9gen': asText('TCON'),
  '\u00a9grp': asText('TIT1'),
  '\u00a9too': asText('TENC'),
  '\u00a9cmt': (t) => languageFrame('COMM', t),
  '\u00a9lyr': (t) => languageFrame('USLT', t),
  // ID3v1's genre list, which MP4 counts from 1.
  gnre: (t) => textFrame('TCON', `(${Number(t) - 1})`),
  cprt: asText('TCOP'),
  disk: asText('TPOS'),
  tmpo: asText('TBPM'),
  cpil: asText('TCMP'),
  sonm: asText('TSOT'),
  soar: asText('TSOP'),
  soal: asText('TSOA'),
  soaa: asText('TSO2'),
  soco: asText('TSOC'),
};

function makerFor(name: string): FrameMaker | undefined {
  // ReplayGain, MusicBrainz ids and the like are named fields in both formats.
  const custom = name.startsWith('----') ? name.split(':').slice(2).join(':') : '';
  return custom ? (t) => customFrame(custom, t) : MP4_TO_ID3[name];
}

export interface CrossFormatMapping {
  frames: Frame[];
  /** MP4 fields with no ID3 equivalent — lost if you convert. */
  dropped: string[];
}

export function mapM4aToId3(items: IlstItem[]): CrossFormatMapping {
  const frames: Frame[] = [];
  const dropped: string[] = [];

  for (const item of items) {
    if (item.name === 'covr') {
      // Past the headers of `covr` and the `data` box in it.
      const data = item.raw.slice(24);
      const mime = imageMime(data);
      if (mime) frames.push(pictureFrame({ mime, data }, 0, `Billede ${frames.length + 1}`));
      else dropped.push(item.name);
      continue;
    }
    const make = makerFor(item.name);
    if (make && item.text) frames.push(make(item.text));
    else dropped.push(item.name.replace('\u00a9', '@'));
  }
  return { frames, dropped };
}

export interface ConvertInput extends WriteInput {
  outputFormat: AudioFormat;
  bitrateKbps?: number;
  onProgress?: (fraction: number) => void;
  /** Stops a conversion between decoding and encoding, or mid-encode. */
  signal?: AbortSignal;
}

export interface ConvertOutput extends WriteOutput {
  /** True when the audio was re-encoded rather than left alone. */
  reencoded: boolean;
  /** Fields lost in the format change. */
  dropped: string[];
  extension: string;
}

/**
 * Save, converting the container if asked.
 *
 * Same-format saves never touch the audio. A conversion re-encodes it, which
 * is lossy — the caller is expected to have made that clear already.
 */
export async function saveFile(input: ConvertInput): Promise<ConvertOutput> {
  const { buffer, format, editable, cover, carried, outputFormat, bitrateKbps, onProgress, signal } = input;

  if (format === outputFormat) {
    const { blob, failed } = writeFileTags({ buffer, format, editable, cover, carried });
    return { blob, failed, reencoded: false, dropped: [], extension: format === 'mp3' ? '.mp3' : '.m4a' };
  }

  if (!(format === 'm4a' && outputFormat === 'mp3')) {
    throw new Error('Den konvertering er ikke understøttet.');
  }
  if (carried.format !== 'm4a') throw new Error('Formatet og de bevarede felter passer ikke sammen.');

  const mp3Audio = await m4aToMp3(buffer, {
    bitrateKbps: bitrateKbps ?? DEFAULT_BITRATE,
    onProgress,
    signal,
  });

  const { frames, dropped } = mapM4aToId3(carried.items);
  const audioBuffer = mp3Audio.buffer.slice(
    mp3Audio.byteOffset,
    mp3Audio.byteOffset + mp3Audio.byteLength
  ) as ArrayBuffer;

  const { blob, failed } = writeId3({ buffer: audioBuffer, editable, cover, extra: frames });
  return { blob, failed, reencoded: true, dropped, extension: '.mp3' };
}
