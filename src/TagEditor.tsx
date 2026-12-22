import { useEffect, useMemo, useRef, useState } from 'react';
import type { LoadedFile } from './lib/loaded';
import type { AudioFormat, CoverArt, EditableTags } from './lib/tags';
import { mapM4aToId3 } from './lib/tags';
import { PATTERNS, type NamePattern } from './lib/filename';
import { changesOf, expectedSize, hasMetadataChanges } from './lib/changes';
import { ChangeList } from './Changes';
import { fieldLabelList, fieldLabels, formatBytes, formatDuration, plural } from './lib/fieldLabels';
import { imageMime } from './lib/image';
import { Icon } from './Icon';
import { SpotifyGuide } from './SpotifyGuide';
import { ProgressBar } from './ProgressBar';
import { Notice } from './Notice';
import { buttonClassName, FIELD } from './ui';

interface Props {
  loaded: LoadedFile;
  /** Position in the track list, 1-based. */
  trackNumber: number;
  trackCount: number;
  busy: boolean;
  pattern: NamePattern;
  onPatternChange: (p: NamePattern) => void;
  remember: boolean;
  onRememberChange: (on: boolean) => void;
  /** 0..1 while re-encoding, null otherwise. */
  progress: number | null;
  /** Problems from the last save of this file, or ''. */
  saveNote: string;
  /** Set when the save failed because the browser cannot decode AAC. */
  onUseM4a?: () => void;
  onChange: (patch: Partial<LoadedFile>) => void;
  onSave: () => void;
}

/**
 * Gentle checks for the two fields with a usual shape. They only add a hint:
 * people write "1998-04" or "3/12" on purpose, so the value is saved as typed.
 */
const SHAPES: Partial<Record<keyof EditableTags, { ok: RegExp; hint: string }>> = {
  year: { ok: /^\d{4}(-\d{2}(-\d{2})?)?$/, hint: 'Ser ikke ud som et årstal, fx 1998. Det gemmes, som du skrev det.' },
  track: { ok: /^\d{1,4}(\/\d{1,4})?$/, hint: 'Ser ikke ud som et spornummer, fx 3 eller 3/12. Det gemmes, som du skrev det.' },
};

/** M4A stores the track as numbers, so there anything else would silently go missing. */
const M4A_TRACK_HINT = 'En M4A kan kun gemme tal her, fx 3 eller 3/12. Det, du har skrevet, kommer ikke med.';

/** Covers most players show, and the size past which a cover mostly adds weight. */
const SAFE_COVER = new Set(['image/jpeg', 'image/png']);
const BIG_COVER = 2 * 1024 * 1024;
/** Covers up to this size are turned into a data URL right away; larger ones in the background. */
const SYNC_COVER = 512 * 1024;

/** Laid out like credits: the long fields wide, the numbers narrow. */
const FIELDS: {
  key: keyof EditableTags
  label: string
  placeholder: string
  span: string
  numeric?: boolean
  /** A phone's number pad. Not on the track number: "3/12" needs a slash, and the pad has none. */
  keypad?: boolean
}[] = [
  { key: 'title', label: 'Titel', placeholder: 'fx Blæsten går frisk', span: 'md:col-span-4' },
  { key: 'track', label: 'Spornummer', placeholder: 'fx 3/12', span: 'md:col-span-2', numeric: true },
  { key: 'artist', label: 'Kunstner', placeholder: 'fx Søren Ødegård', span: 'md:col-span-3' },
  { key: 'albumArtist', label: 'Albumkunstner', placeholder: 'fx Diverse Kunstnere', span: 'md:col-span-3' },
  { key: 'album', label: 'Album', placeholder: 'fx Årstiderne', span: 'md:col-span-4' },
  { key: 'year', label: 'År', placeholder: 'fx 1998', span: 'md:col-span-2', numeric: true, keypad: true },
];

function toDataUrl({ mime, data }: CoverArt): string {
  let bin = '';
  // Chunked, so a large cover doesn't overflow the argument limit of fromCharCode.
  for (let i = 0; i < data.length; i += 0x8000) {
    bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

/** How many preserved fields show before the rest fold behind "+N mere". */
const CARRIED_SHOWN = 8;

export function TagEditor({ loaded, trackNumber, trackCount, busy, pattern, onPatternChange, remember, onRememberChange, progress, saveNote, onUseM4a, onChange, onSave }: Props) {
  const { read, editable, cover, file } = loaded;
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [coverDrag, setCoverDrag] = useState(false);

  /** The URL that failed to load, so a new cover starts out unbroken. */
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const [showAllCarried, setShowAllCarried] = useState(false);

  // A data URL has nothing to revoke, so remounts and StrictMode re-runs can
  // never leave the <img> pointing at a dead blob: URL.
  // Encoding a cover of many megabytes on the main thread freezes the page for
  // seconds, so large ones are encoded by the browser in the background. Small
  // ones stay synchronous, so switching tracks never flashes an empty sleeve.
  const syncUrl = useMemo(() => (cover && cover.data.byteLength <= SYNC_COVER ? toDataUrl(cover) : null), [cover]);
  const [asyncUrl, setAsyncUrl] = useState<{ cover: CoverArt; url: string } | null>(null);
  useEffect(() => {
    if (!cover || cover.data.byteLength <= SYNC_COVER) return;
    const reader = new FileReader();
    reader.onload = () => setAsyncUrl({ cover, url: reader.result as string });
    reader.readAsDataURL(new Blob([cover.data as BlobPart], { type: cover.mime }));
    return () => reader.abort();
  }, [cover]);
  // Only the URL made from this very cover counts, never one left from the previous track.
  const coverUrl = syncUrl ?? (asyncUrl && asyncUrl.cover === cover ? asyncUrl.url : null);
  const coverBroken = coverUrl !== null && coverUrl === brokenUrl;

  // Any image is accepted and kept, but say so when players may not show it.
  const coverWarning = !cover
    ? ''
    : !SAFE_COVER.has(cover.mime)
      ? `${cover.mime.replace('image/', '').toUpperCase()} vises ikke i alle afspillere. JPEG eller PNG er sikrest.`
      : cover.data.byteLength > BIG_COVER
        ? `Billedet fylder ${formatBytes(cover.data.byteLength)} og gør filen tung. Under 1 MB er rigeligt.`
        : '';

  const carriedLabels = useMemo(() => fieldLabelList(read.carriedNames), [read.carriedNames]);
  const hiddenCarried = carriedLabels.length - CARRIED_SHOWN;

  const converting = read.format === 'm4a' && loaded.outputFormat === 'mp3';

  // Before → after against the original file, following every edit, the format and the name pattern.
  const changes = useMemo(() => changesOf(loaded, pattern), [loaded, pattern]);
  // Only kept in view while there is something to save: right after a file is
  // picked, a phone would otherwise show the button before the fields.
  const pending = hasMetadataChanges(changes) || changes.format !== null;
  const size = useMemo(() => expectedSize(loaded), [loaded]);

  // The save button stays in view at the bottom of the screen while the
  // editor is longer than it. The sentinel sits where the button would rest;
  // while that spot is below the screen, the bar is stuck and gets its edge.
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top > 0));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // What a conversion would cost, worked out before the user commits to it.
  const wouldDrop = useMemo(() => {
    if (!converting || read.carried.format !== 'm4a') return [];
    return mapM4aToId3(read.carried.items).dropped;
  }, [converting, read.carried]);

  const setField = (key: keyof EditableTags, value: string) =>
    onChange({ editable: { ...editable, [key]: value } });

  /** Said when the picked file cannot be a cover, before anything is replaced. HEIC from an iPhone is the usual one. */
  const [coverError, setCoverError] = useState('');
  const setCoverFile = async (f: File) => {
    const data = new Uint8Array(await f.arrayBuffer());
    // By its bytes, not its name: a tag needs to say what the picture really is.
    const mime = imageMime(data);
    if (!mime) {
      setCoverError(`“${f.name}” kan ikke bruges som cover. Vælg en JPEG eller PNG.`);
      return;
    }
    setCoverError('');
    onChange({ cover: { mime, data } });
  };

  return (
    <div className="space-y-5">
      {/* Cover and the record's name, the way a sleeve shows them. */}
      <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-4 sm:gap-5 items-start sm:items-end">
        <div>
          <button
            type="button"
            // The visible text starts the name (WCAG 2.5.3); a cover that shows has no text, only the action.
            aria-label={!cover ? 'Intet cover. Vælg coverbillede' : coverBroken ? `Kan ikke vise billedet, ${cover.mime}. Udskift coverbillede` : 'Udskift coverbillede'}
            onDragOver={(e) => { e.preventDefault(); setCoverDrag(true); }}
            onDragLeave={() => setCoverDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              // Keep the page-wide drop handler from treating the image as a music file.
              e.stopPropagation();
              setCoverDrag(false);
              const f = e.dataTransfer.files[0];
              if (f) void setCoverFile(f);
            }}
            onClick={() => coverInputRef.current?.click()}
            className={`w-28 aspect-square flex items-center justify-center overflow-hidden shadow-print transition-colors ${
              coverUrl && !coverBroken ? 'bg-ink' : coverDrag ? 'bg-brand-tint' : 'bg-sunken hover:bg-line/60'
            }`}
          >
            {coverUrl && coverBroken ? (
              <span className="flex flex-col items-center gap-1 px-3 text-center text-ink-dim">
                <Icon name="warning" className="w-6 h-6" />
                <span className="text-xs leading-snug">Kan ikke vise billedet</span>{' '}
                <span className="text-xs leading-snug break-all">{cover?.mime}</span>
              </span>
            ) : coverUrl ? (
              <img
                src={coverUrl}
                alt=""
                width={112}
                height={112}
                onError={() => setBrokenUrl(coverUrl)}
                className="w-full h-full object-cover"
              />
            ) : (
              <span className="flex flex-col items-center gap-2 text-ink-dim">
                <Icon name="image" className="w-7 h-7" />
                <span className="text-xs">Intet cover</span>
              </span>
            )}
          </button>
          <div className="mt-2 flex items-center gap-1 -ml-2">
            <button
              type="button"
              onClick={() => coverInputRef.current?.click()}
              className="h-11 px-3 rounded-full text-sm font-medium text-brand hover:bg-brand-tint transition-colors"
            >
              {cover ? 'Udskift' : 'Vælg billede'}
            </button>
            {cover && (
              <button
                type="button"
                onClick={() => onChange({ cover: null })}
                className="h-11 px-3 rounded-full text-sm text-ink-dim hover:text-danger hover:bg-danger-tint transition-colors"
              >
                Fjern
              </button>
            )}
          </div>
          {coverWarning && <p className="mt-1 w-28 text-xs text-ink-dim">{coverWarning}</p>}
          <p role="alert" className="w-28 text-xs text-danger break-words empty:hidden">{coverError}</p>
          <input
            ref={coverInputRef}
            type="file"
            // Named types, not image/*: then iOS hands over its HEIC photos as JPEG.
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void setCoverFile(f); e.target.value = ''; }}
          />
        </div>

        <div className="min-w-0 sm:pb-11">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="eyebrow text-ink-dim">
              Nummer {String(trackNumber).padStart(2, '0')}
              {trackCount > 1 && ` af ${String(trackCount).padStart(2, '0')}`}
            </p>
            <div role="status">
              {loaded.saved && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-tint px-3 py-1 text-sm font-medium text-brand-deep">
                  <Icon name="check_circle" className="w-4 h-4" />
                  Gemt
                </span>
              )}
            </div>
          </div>
          <h2 id="editor-heading" tabIndex={-1} className="mt-2 font-display text-2xl font-bold tracking-[-0.03em] leading-tight text-ink line-clamp-2 break-words outline-none" dir="auto">
            {editable.title || 'Uden titel'}
          </h2>
          <p className="mt-1 text-ink-dim truncate-fname" dir="auto">{editable.artist || 'Ukendt kunstner'}</p>
          {/* On a phone the list is below the editor, so say that it is there. */}
          {trackCount > 1 && (
            <a href="#files" className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline underline-offset-4 lg:hidden">
              Se alle {trackCount} filer
            </a>
          )}
          <p className="mt-3 max-lg:mt-1 text-sm text-ink-dim truncate-fname" title={file.name}>{file.name}</p>
          <p className="text-sm text-ink-dim tabular-nums">
            {[formatBytes(file.size), read.durationSec ? formatDuration(read.durationSec) : null, read.sourceVersion]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-6 gap-x-5 gap-y-4 pt-5 border-t border-line">
        {FIELDS.map(({ key, label, placeholder, span, numeric, keypad }) => {
          const shape = SHAPES[key];
          const odd = !!shape && editable[key].trim() !== '' && !shape.ok.test(editable[key].trim());
          return (
          <div key={key} className={`flex flex-col gap-1.5 ${span}`}>
            <label htmlFor={`field-${key}`} className="eyebrow text-ink-dim">
              {label}
            </label>
            <input
              id={`field-${key}`}
              type="text"
              inputMode={keypad ? 'numeric' : undefined}
              autoComplete="off"
              spellCheck={numeric ? false : undefined}
              dir="auto"
              aria-describedby={odd ? `hint-${key}` : undefined}
              value={editable[key]}
              onChange={(e) => setField(key, e.target.value)}
              placeholder={placeholder}
              className={`${FIELD} placeholder:italic placeholder:text-ink-dim ${odd ? 'border-ink' : ''} ${numeric ? 'tabular-nums' : ''}`}
            />
            {odd && (
              <p id={`hint-${key}`} className="flex items-start gap-1.5 text-xs text-ink-dim">
                <Icon name="warning" className="w-3.5 h-3.5 shrink-0 mt-px" />
                {key === 'track' && loaded.outputFormat === 'm4a' ? M4A_TRACK_HINT : shape.hint}
              </p>
            )}
          </div>
          );
        })}
      </div>

      {/* What happens to everything else: the whole point of the tool. */}
      {(read.carriedNames.length > 0 || read.unsupported.length > 0) && (
        <div className="space-y-3">
          {read.carriedNames.length > 0 && (
            <Notice icon="shield">
              <p>
                <strong className="font-semibold text-ink">
                  {plural(read.carriedNames.length, 'andet felt bevares', 'andre felter bevares')}
                </strong>{' '}
                uændret:{' '}
                <span title={read.carriedNames.join(', ')}>
                  {(showAllCarried ? carriedLabels : carriedLabels.slice(0, CARRIED_SHOWN)).join(', ')}
                </span>
                {hiddenCarried > 0 ? (
                  <>
                    {showAllCarried ? '. ' : ' '}
                    <button
                      type="button"
                      aria-expanded={showAllCarried}
                      onClick={() => setShowAllCarried((v) => !v)}
                      className="font-medium text-brand underline underline-offset-4 decoration-brand/40 hover:decoration-brand [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center"
                    >
                      {showAllCarried ? 'Vis færre' : `+${hiddenCarried} mere`}
                    </button>
                  </>
                ) : '.'}
              </p>
            </Notice>
          )}
          {read.unsupported.length > 0 && (
            <Notice tone="danger" icon="warning">
              <p>
                <strong className="font-semibold">
                  {plural(read.unsupported.length, 'felt kan', 'felter kan')} ikke skrives tilbage
                </strong>{' '}
                og går tabt, hvis du gemmer: <span title={read.unsupported.join(', ')}>{fieldLabels(read.unsupported)}</span>.
              </p>
            </Notice>
          )}
        </div>
      )}

      <div className="rounded-panel bg-sunken p-4 space-y-3">
        <div className={`grid gap-4 ${read.format === 'm4a' ? 'sm:grid-cols-2' : ''}`}>
          {read.format === 'm4a' && (
            <div className="flex flex-col gap-1.5 min-w-0">
              <label htmlFor="output-format" className="eyebrow text-ink-dim">Gem som</label>
              <select
                id="output-format"
                value={loaded.outputFormat}
                onChange={(e) => onChange({ outputFormat: e.target.value as AudioFormat })}
                aria-describedby="output-format-hint"
                className={FIELD}
              >
                <option value="mp3">MP3, med cover og navne i Spotify</option>
                <option value="m4a">M4A, lyden røres ikke</option>
              </select>
              <p id="output-format-hint" className="text-xs text-ink-dim">
                {converting
                  ? 'MP3 er foreslået, fordi Spotify ikke viser cover og navne fra en M4A. Vælg M4A, hvis du vil beholde lyden, som den er.'
                  : 'Filen beholder sit format.'}
              </p>
            </div>
          )}
          <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor="name-pattern" className="eyebrow text-ink-dim">Filnavn</label>
            <select
              id="name-pattern"
              value={pattern}
              onChange={(e) => onPatternChange(e.target.value as NamePattern)}
              className={FIELD}
            >
              {PATTERNS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-ink-dim">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => onRememberChange(e.target.checked)}
                className="h-4 w-4 accent-brand"
              />
              Husk på denne enhed
            </label>
          </div>
        </div>

        {converting && (
          <Notice icon="warning">
            <p>
              <strong className="font-semibold text-ink">Lyden kodes om.</strong> AAC til MP3 er
              komprimering oven på komprimering, så filen bliver en anelse ringere end originalen.
              Behold originalen.
            </p>
          </Notice>
        )}

        {converting && wouldDrop.length > 0 && (
          <Notice tone="danger" icon="warning">
            <p>
              <strong className="font-semibold">
                {plural(wouldDrop.length, 'felt har', 'felter har')} intet MP3-modstykke
              </strong>{' '}
              og går tabt ved konvertering: <span title={wouldDrop.join(', ')}>{fieldLabels(wouldDrop)}</span>.
            </p>
          </Notice>
        )}

        {/* Said for every save that keeps the format, MP3 to MP3 included, so nobody wonders whether the sound changes. */}
        {!converting && (
          <p className="flex items-start gap-2 text-sm text-ink-dim">
            <Icon name="shield" className="w-4 h-4 shrink-0 mt-0.5 text-brand" />
            Lyden kodes ikke om. Kun tagget skrives.
          </p>
        )}

        {/* What this save changes, against the original file. Nothing is written to show it. */}
        <div className="border-t border-line/80 pt-3">
          <p className="eyebrow text-ink-dim mb-2">Ændringer</p>
          <ChangeList changes={changes} covers={{ before: read.cover, after: cover }} size={size} />
        </div>
      </div>

      {/* Once something has changed, it stays at the bottom of the screen while the editor is taller than it, so saving never means scrolling down first. */}
      <div
        className={`${pending ? 'sticky' : 'static'} [@media(max-height:500px)]:static bottom-0 z-10 -mx-5 sm:-mx-7 px-5 sm:px-7 py-3 !mt-2 -mb-3 space-y-3 bg-surface transition-shadow motion-reduce:transition-none ${
          stuck ? 'shadow-[0_-1px_0_rgb(var(--color-line)),0_-8px_24px_-12px_rgb(23_26_33/0.18)]' : ''
        }`}
      >
        <button
          onClick={onSave}
          disabled={busy}
          className={buttonClassName('primary', 'lg', 'w-full disabled:translate-y-0')}
        >
          {/* After a save the button says so, where the eye is: the "Gemt" badge by the title has scrolled away by then. */}
          <Icon name={loaded.saved && !busy ? 'check_circle' : 'download'} />
          <span className="tabular-nums">
            {busy
              ? progress !== null
                ? `Koder om… ${Math.round(progress * 100)} %`
                : 'Skriver…'
              : loaded.saved
                ? 'Gemt som download'
                : 'Gem som ny fil'}
          </span>
        </button>
        {busy && progress !== null && <ProgressBar label="Omkodning til MP3" value={progress} max={1} />}
        {loaded.saved && !busy && (
          <a href="#spotify" className="flex min-h-11 items-center justify-center text-sm font-medium text-brand underline underline-offset-4">
            Næste skridt: læg den i Spotify
          </a>
        )}
      </div>
      <div ref={sentinelRef} aria-hidden="true" className="h-px !mt-0" />

      {/* Next to the button that caused it, so it lands in view on a phone. */}
      <div role="alert" className="!mt-3">
        {saveNote && (
          <Notice tone="danger" icon="warning">
            <p>{saveNote}</p>
            {onUseM4a && (
              <button
                type="button"
                onClick={onUseM4a}
                className={buttonClassName('secondary', 'sm', 'mt-3')}
              >
                Skift til M4A
              </button>
            )}
          </Notice>
        )}
      </div>

      {loaded.saved && (
        <section id="spotify" aria-labelledby="spotify-title" className="scroll-mt-24 rounded-panel border border-line px-4 pt-4 text-sm text-ink-dim">
          <h3 id="spotify-title" className="mb-1 font-display text-lg font-bold tracking-[-0.02em] text-ink">Læg den i Spotify</h3>
          <SpotifyGuide />
        </section>
      )}
    </div>
  );
}
