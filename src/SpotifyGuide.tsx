/**
 * How a saved file gets into Spotify, per device. The menu names are the
 * Danish ones on Spotify's own help page, read December 2026.
 */

import { Icon } from './Icon';

type Device = 'iphone' | 'android' | 'computer';

const LIBRARY = 'Sangen ligger nu i Spotify under “Dit bibliotek” og “Lokale filer”.';
const TURN_ON = 'Åbn Spotify, og tryk på dit profilbillede. Vælg “Indstillinger og privatliv” og så “Apps og enheder”, og slå “Lokale lydfiler” til.';

const GUIDES: { device: Device; label: string; steps: string[] }[] = [
  {
    device: 'iphone',
    label: 'På iPhone',
    steps: [
      TURN_ON,
      'Åbn appen Arkiver, og find filen, du har gemt. Hold fingeren på den, og vælg “Kopier”.',
      'Tryk på “Gennemse”, og gå til “På min iPhone”. Hold fingeren på mappen Spotify, og vælg “Sæt ind”.',
      LIBRARY,
    ],
  },
  {
    device: 'android',
    label: 'På Android',
    steps: [TURN_ON, 'Giv Spotify adgang til dine lydfiler, hvis telefonen spørger.', LIBRARY],
  },
  {
    device: 'computer',
    label: 'På en computer',
    steps: [
      'Klik på dit profilbillede i Spotify, og vælg “Indstillinger”. Rul til “Bibliotek”, og slå “Vis lokale filer” til.',
      'Klik på “Tilføj en kilde”, og vælg den mappe, du gemte filen i, typisk Overførsler.',
      LIBRARY,
    ],
  },
];

/** Only decides which of the three starts open; the others are one tap away. */
function thisDevice(): Device {
  if (/android/i.test(navigator.userAgent)) return 'android';
  // An iPad says it is a Mac, but no Mac has a touch screen.
  if (/iphone|ipad/i.test(navigator.userAgent) || (/mac/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) return 'iphone';
  return 'computer';
}

export function SpotifyGuide({ zip = false }: { zip?: boolean }) {
  const device = thisDevice();
  return (
    <div>
      {zip && <p className="mb-2">Pak zip-filen ud først. Spotify kan ikke læse sangene, mens de ligger i den.</p>}
      {GUIDES.map((g) => (
        <details key={g.device} open={g.device === device} className="group/guide border-b border-line last:border-b-0">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 font-medium text-ink [&::-webkit-details-marker]:hidden">
            {g.label}
            <Icon name="add" className="h-4 w-4 shrink-0 text-brand transition-transform group-open/guide:rotate-45 motion-reduce:transition-none" />
          </summary>
          <ol className="list-decimal space-y-1.5 pb-3 pl-5">
            {g.steps.map((s) => <li key={s}>{s}</li>)}
          </ol>
        </details>
      ))}
      <a
        href="https://support.spotify.com/dk-da/article/local-files/"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center gap-1 text-brand underline underline-offset-4"
      >
        Spotifys egen vejledning
        <span className="sr-only">(åbner i ny fane)</span>
        <Icon name="arrow_up_right" className="h-3.5 w-3.5" />
      </a>
    </div>
  );
}
