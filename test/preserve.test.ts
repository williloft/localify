/**
 * Nothing in a file may be lost or changed except what was edited. Each case
 * is a kind of real file that once came out wrong: the tags are built by hand
 * here, byte for byte, so the test does not trust the code it checks.
 */
import { execFileSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { readFileTags, saveFile, mapM4aToId3, sniffFormat, ReadError, type FileTags } from '../src/lib/tags';
import { readTags, writeTags, type CoverArt } from '../src/lib/id3';
import { isCompleteMp4, parseBoxes, readMp4Tags, writeMp4Tags } from '../src/lib/mp4';

let failures = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}`);
  if (!cond) failures++;
};

const load = (name: string) => new Uint8Array(readFileSync(`test/fixtures/${name}`));
const buffer = (b: Uint8Array) => b.slice().buffer as ArrayBuffer;

const bytes = (...parts: (string | number[] | Uint8Array)[]) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p])));
const plain = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
/** ffmpeg puts a small ID3 tag in front; the cases here bring their own. */
const whole = load('base.mp3');
const audio = whole.slice(10 + whole.subarray(6, 10).reduce((n, x) => n * 128 + x, 0));
const safe = (n: number) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
const text = (s: string) => bytes([0], s);

type Raw = [id: string, body: Uint8Array];
function mp3(version: 2 | 3 | 4, frames: Raw[], { flags = 0, size = version === 4 ? safe : plain, tail = new Uint8Array() } = {}): ArrayBuffer {
  const body = bytes(...frames.flatMap(([id, b]) => (version === 2 ? [id, plain(b.length).slice(1), b] : [id, size(b.length), [0, 0], b])));
  return buffer(bytes('ID3', [version, 0, flags], safe(body.length), body, audio, tail));
}
/** The frames of a written v2.3/v2.4 tag, read without the app's own parser. */
function framesOf(b: Uint8Array): Raw[] {
  const out: Raw[] = [];
  const num = (o: number, bits: number) => b.subarray(o, o + 4).reduce((n, x) => n * 2 ** bits + x, 0);
  for (let o = 10; b[o] !== 0;) {
    const len = num(o + 4, b[3] === 4 ? 7 : 8);
    out.push([String.fromCharCode(...b.subarray(o, o + 4)), b.slice(o + 10, o + 10 + len)]);
    o += 10 + len;
  }
  return out;
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

async function retitle(input: ArrayBuffer, patch = {}) {
  const read = readTags(input);
  const { blob } = writeTags({ buffer: input, editable: { ...read.editable, title: 'Ny', ...patch }, cover: read.cover });
  const out = new Uint8Array(await blob.arrayBuffer());
  return { read, out, again: readTags(buffer(out)) };
}

const picture = (type: number, name: string, fill: number) =>
  bytes([0], 'image/jpeg', [0, type], name, [0], [0xff, 0xd8, 0xff, fill, fill, fill]);

console.log('\n--- alle felter, der ikke rettes, er de samme bytes ---');
for (const version of [3, 4] as const) {
  const frames: Raw[] = [
    ['TIT2', text('Gammel')], ['TPE1', text('AC/DC')], ['UFID', bytes('http://x', [0], 'id')], ['POPM', bytes('a@b', [0, 196, 0, 0, 0, 7])],
    ['TSOP', text('Sort')], ['TENC', text('LAME')], ['WXXX', bytes([0], 'l', [0], 'http://x')], ['XYZW', bytes([1, 2, 3])],
    ['TXXX', bytes([0], 'replaygain_track_gain', [0], '-7.5 dB')], ['APIC', picture(4, 'Bagside', 4)], ['APIC', picture(3, 'Forside', 3)],
  ];
  const { read, out, again } = await retitle(mp3(version, frames));
  const kept = framesOf(out);
  ok(out[3] === version, `v2.${version}: taggets version er bevaret`);
  ok(frames.slice(1).every(([id, b]) => kept.some(([i, x]) => i === id && same(x, b))), `v2.${version}: alle ${frames.length - 1} andre felter er uændret`);
  ok(kept.length === frames.length && again.editable.title === 'Ny', `v2.${version}: kun titlen er skiftet`);
  ok(read.editable.artist === 'AC/DC' && again.editable.artist === 'AC/DC', `v2.${version}: AC/DC bliver ikke til DC`);
  ok(read.cover?.data[3] === 3, `v2.${version}: forsiden vælges, også når bagsiden ligger først`);
  ok(same(out.slice(-audio.length), audio), `v2.${version}: lyden er de samme bytes`);

  const next: CoverArt = { mime: 'image/jpeg', data: bytes([0xff, 0xd8, 0xff, 9]) };
  const swapped = writeTags({ buffer: mp3(version, frames), editable: read.editable, cover: next });
  const pics = framesOf(new Uint8Array(await swapped.blob.arrayBuffer())).filter(([id]) => id === 'APIC');
  ok(pics.length === 2 && pics.some(([, b]) => same(b, picture(4, 'Bagside', 4))), `v2.${version}: et nyt cover lader bagsiden være`);
}

console.log('\n--- flere kunstnere og datoer ---');
{
  const { read, out } = await retitle(mp3(4, [['TIT2', text('T')], ['TPE1', bytes([3], 'A', [0], 'B')], ['TDOR', text('1971')], ['TDRC', text('1998-05-17')], ['TSST', text('Disk')]]));
  ok(read.editable.artist === 'A/B', 'to kunstnere læses begge');
  ok(read.editable.year === '1998-05-17', 'original udgivelse bliver ikke til året');
  ok(framesOf(out).some(([id, b]) => id === 'TPE1' && same(b, bytes([3], 'A', [0], 'B'))), 'og de er stadig to værdier efter gem');
  ok(['TDOR', 'TSST'].every((id) => framesOf(out).some(([i]) => i === id)), 'TDOR og TSST er bevaret som sig selv');

  const v3 = mp3(3, [['TYER', text('1998')], ['TDAT', text('1705')]]);
  ok(readTags(v3).editable.year === '1998-05-17', 'v2.3: år og dato læses samlet');
  ok((await retitle(v3, { year: '2001-02-03' })).again.editable.year === '2001-02-03', 'v2.3: en ny dato kan læses igen');
  const cleared = framesOf((await retitle(v3, { year: '2001' })).out);
  ok(!cleared.some(([id]) => id === 'TDAT'), 'v2.3: et nyt år efterlader ikke den gamle dato');
  ok((await retitle(v3, { year: 'ca. 1998', track: 'A3' })).again.editable.year === 'ca. 1998', 'et skævt årstal gemmes, som det blev skrevet');
}

console.log('\n--- ældre tags ---');
{
  const v22 = mp3(2, [['TT2', text('Gammel')], ['TP1', text('Kunstner')], ['TYE', text('1999')], ['TCM', text('Komponist')], ['PIC', bytes([0], 'JPG', [3, 0], [0xff, 0xd8, 0xff, 7])], ['ZZZ', bytes([1])]]);
  const { read, again } = await retitle(v22);
  ok(read.editable.title === 'Gammel' && read.editable.artist === 'Kunstner' && read.editable.year === '1999' && read.cover?.data[3] === 7, 'v2.2 læses');
  ok(again.editable.artist === 'Kunstner' && again.carriedNames.includes('TCOM') && again.cover?.data[3] === 7, 'v2.2: komponist og cover kommer med');
  ok(read.unsupported.join() === 'ZZZ', 'v2.2: et ukendt felt meldes som tabt');

  const v1 = bytes('TAG', 'Gammel titel'.padEnd(30, '\0'), 'Kunstner'.padEnd(30, '\0'), 'Album'.padEnd(30, '\0'), '1987', new Uint8Array(29), [5, 17]);
  const one = await retitle(buffer(bytes(audio, v1)));
  ok(one.read.editable.title === 'Gammel titel' && one.read.editable.track === '5' && one.read.sourceVersion === 'ID3v1', 'ID3v1 læses');
  ok(one.again.editable.artist === 'Kunstner' && one.again.editable.year === '1987', 'ID3v1: resten følger med over i det nye tag');
  ok(String.fromCharCode(...one.out.slice(-125, -122)) === 'Ny\0', 'ID3v1 i slutningen får også den nye titel');

  const shell = await retitle(mp3(3, [['TSSE', text('Lavf60')]], { tail: v1 }));
  ok(shell.read.editable.artist === 'Kunstner' && shell.again.editable.artist === 'Kunstner', 'ID3v1 læses også, når ID3v2 kun har encoderens navn');

  const item = (k: string, v: string) => bytes([v.length, 0, 0, 0], [0, 0, 0, 0], k, [0], v);
  const items = bytes(item('Title', 'Ape'), item('Artist', 'Abe'));
  const footer = bytes('APETAGEX', [208, 7, 0, 0], [items.length + 32, 0, 0, 0], [2, 0, 0, 0], new Uint8Array(12));
  ok((await retitle(buffer(bytes(audio, items, footer)))).again.editable.artist === 'Abe', 'APE læses og følger med over');
}

console.log('\n--- særlige måder at skrive tags på ---');
{
  const long = text('x'.repeat(300));
  const itunes = await retitle(mp3(4, [['TCOM', long], ['TPE1', text('Efter')]], { size: plain }));
  ok(itunes.read.editable.artist === 'Efter' && same(framesOf(itunes.out).find(([id]) => id === 'TCOM')![1], long), 'v2.4 med gamle iTunes-størrelser');

  // Unsynchronised: every 0xFF is followed by an extra zero.
  const stuffed = bytes([0], 'image/jpeg', [0, 3, 0], [0xff, 0, 0xd8, 0xff, 0, 1]);
  for (const v of [3, 4] as const) {
    // v2.4 counts the extra zeros in the frame's size, v2.3 does not.
    const input = new Uint8Array(mp3(v, [['APIC', stuffed]], { flags: 0x80 }));
    if (v === 3) input[17] -= 2;
    const r = await retitle(buffer(input));
    ok([r.read, r.again].every((x) => !!x.cover && same(x.cover.data, bytes([0xff, 0xd8, 0xff, 1]))), `v2.${v}: "unsynchronisation" læses og overlever`);
  }
  const cut = readTags(mp3(3, [['TIT2', text('T')], ['\u0001bad', text('x')]]));
  ok(cut.unsupported.length === 1, 'en ulæselig del af tagget meldes, i stedet for at forsvinde stille');
}

console.log('\n--- M4A ---');
{
  const hash = (path: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-map', '0:a', '-f', 'md5', '-'], { encoding: 'utf-8' });
  const box = (type: string, ...p: Uint8Array[]) => { const b = bytes(...p); return bytes(plain(b.length + 8), type, b); };
  const data = (type: number, ...p: (string | number[])[]) => box('data', bytes([0, 0, 0, type, 0, 0, 0, 0], ...p));
  const src = buffer(load('faststart.m4a'));
  const base = readMp4Tags(src);
  const rich = writeMp4Tags({
    buffer: src, tags: { ...base.tags, artist: '' }, cover: null,
    carried: [
      ...base.carried,
      { name: 'x', raw: box('covr', data(13, [0xff, 0xd8, 0xff, 1]), data(13, [0xff, 0xd8, 0xff, 2])) },
      { name: 'x', raw: box('\u00a9ART', data(1, 'A'), data(1, 'B')) },
      { name: 'x', raw: box('----', box('mean', bytes([0, 0, 0, 0], 'com.apple.iTunes')), box('name', bytes([0, 0, 0, 0], 'replaygain_track_gain')), data(1, '-7.5 dB')) },
      { name: 'x', raw: box('cpil', data(21, [1])) },
    ],
  });
  const read = await readFileTags(buffer(rich));
  ok(read.editable.artist === 'A/B' && read.cover?.data[3] === 1 && read.carriedNames.includes('covr'), 'begge kunstnere og begge covers læses');

  const save = (t: FileTags, cover = t.cover) => saveFile({ buffer: buffer(rich), format: 'm4a', outputFormat: 'm4a', carried: t.carried, editable: { ...t.editable, title: 'Ny' }, cover });
  const out = new Uint8Array(await (await save(read)).blob.arrayBuffer());
  const again = readMp4Tags(buffer(out));
  ok(again.tags.artist === 'A/B' && again.carriedNames.includes('covr') && again.tags.title === 'Ny', 'og er der stadig efter gem');
  const swapped = await readFileTags(await (await save(read, { mime: 'image/png', data: bytes([0x89, 0x50, 0x4e, 0x47]) })).blob.arrayBuffer());
  ok(swapped.cover?.mime === 'image/png' && swapped.carriedNames.includes('covr'), 'et nyt cover lader det andet være');
  writeFileSync('test/fixtures/out-rich.m4a', out);
  ok(hash('test/fixtures/out-rich.m4a') === hash('test/fixtures/faststart.m4a'), 'lyden er bit for bit den samme');

  if (read.carried.format !== 'm4a') throw new Error('forkert format');
  const { frames, dropped } = mapM4aToId3(read.carried.items);
  const mp3Out = writeTags({ buffer: buffer(audio), editable: read.editable, cover: read.cover, extra: frames });
  const converted = readTags(await mp3Out.blob.arrayBuffer());
  ok(['TXXX:replaygain_track_gain', 'TCMP', 'TCOM', 'TCON', 'TPOS', 'COMM'].every((n) => converted.carriedNames.includes(n)), 'til MP3: ReplayGain og de andre felter oversættes');
  ok(converted.editable.artist === 'A/B' && dropped.length === 0 && converted.cover?.data[3] === 1 && converted.carriedNames.includes('APIC'), 'til MP3: det ekstra cover følger med, og forsiden er stadig forsiden');

  const m4a = load('faststart.m4a');
  ok(isCompleteMp4(buffer(m4a)) && !isCompleteMp4(buffer(m4a.slice(0, m4a.length * 0.6))), 'en afkortet M4A opdages');
  const cut = await readFileTags(buffer(m4a.slice(0, m4a.length * 0.6))).catch((e: unknown) => e);
  ok(cut instanceof ReadError && /ikke hel/.test(cut.message), 'og afvises, før nogen kan gemme den uden lyd');

  // Audio on both sides of moov: only what comes after it moves.
  const top = parseBoxes(m4a);
  const part = (t: string) => { const b = top.find((x) => x.type === t)!; return m4a.slice(b.start, b.end); };
  const [ftyp, moov, mdat] = [part('ftyp'), part('moov'), part('mdat')];
  const shifted = moov.slice();
  const at = Buffer.from(shifted).indexOf('stco');
  const view = new DataView(shifted.buffer);
  const first = view.getUint32(at + 12);
  const old = top.find((x) => x.type === 'mdat')!.start;
  for (let i = 1; i < view.getUint32(at + 8); i++) view.setUint32(at + 12 + i * 4, view.getUint32(at + 12 + i * 4) - old + ftyp.length + mdat.length + moov.length);
  // The first chunk is read from a copy of mdat that sits before moov, the rest from the one after.
  view.setUint32(at + 12, first - old + ftyp.length);
  const twoSided = bytes(ftyp, mdat, shifted, mdat);
  writeFileSync('test/fixtures/two-sided.m4a', twoSided);
  const t = readMp4Tags(buffer(twoSided));
  writeFileSync('test/fixtures/out-two-sided.m4a', writeMp4Tags({ buffer: buffer(twoSided), tags: { ...t.tags, title: 'En noget længere titel' }, cover: t.cover, carried: t.carried }));
  ok(hash('test/fixtures/out-two-sided.m4a') === hash('test/fixtures/two-sided.m4a'), 'lyd på begge sider af moov overlever');

  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', 'test/fixtures/tagged.m4a', '-c', 'copy', '-movflags', '+frag_keyframe+empty_moov', 'test/fixtures/fragmented.m4a']);
  const frag = await readFileTags(buffer(load('fragmented.m4a')));
  const fails = await saveFile({ buffer: buffer(load('fragmented.m4a')), format: 'm4a', outputFormat: 'm4a', carried: frag.carried, editable: { ...frag.editable, title: 'Ny længere titel' }, cover: frag.cover }).then(() => '', (e: Error) => e.message);
  ok(/streaming/.test(fails), 'en fragmenteret M4A afvises i stedet for at få ødelagt lyden');
}

console.log('\n--- forkert format ---');
ok(sniffFormat(buffer(bytes([0xff, 0xf1, 0x50, 0x80], new Uint8Array(20)))) === null, 'rå AAC bliver ikke til en .mp3');

console.log(`\n${failures === 0 ? 'ALL PASS' : failures + ' FAILURE(S)'}\n`);
process.exit(failures === 0 ? 0 : 1);
