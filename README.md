# Localify

Giv dine egne MP3- og M4A-filer cover og navne, så de ligner rigtige sange, fx i Spotify. **Ingen upload, ingen server, ingen konto.**

**[Prøv den på localify-ten.vercel.app](https://localify-ten.vercel.app/)**

[![Editoren med tre filer åbne: cover, titel, kunstner, album, år og spornummer](docs/editor.png)](https://localify-ten.vercel.app/)

Der er ingen backend at sende filerne til. Alt sker i din browser, og sidens
Content-Security-Policy forhindrer den i at sende dem andre steder hen.

## Hvorfor den findes

En tag-editor kan have en lydløs fejl: Den læser de felter, den viser, skriver
dem tilbage og sletter alt det andet. Komponist, kommentarer, ReplayGain,
disc-nummer og tekster er væk, og du opdager det uger senere.

Localify kopierer alt det, du ikke retter, byte for byte. Kan et felt ikke komme
med, fordi en M4A bliver til en MP3, bliver det **vist**, før du gemmer.

Den rører heller ikke lyden. Retter du en titel, bliver filen ikke kodet om.

## Sådan virker det

1. Træk dine MP3- og M4A-filer ind på siden, eller vælg dem
2. Redigér titel, kunstner, album, albumkunstner, år og spornummer
3. Skift eller fjern cover art
4. Gem: du får en ny fil, og originalen bliver liggende
5. Følg trinene på siden for at lægge den i Spotify på telefon eller computer

## Teknisk

- **Vite + React + TypeScript** — statisk site, ingen serverkode
- `src/lib/id3.ts` — egen ID3-læser og -skriver, se nedenfor
- `src/lib/mp4.ts` — egen MP4-læser og -skriver, se nedenfor
- [`music-metadata`](https://github.com/Borewit/music-metadata) finder varigheden og afviser beskadigede MP3-filer
- [`lamejs`](https://github.com/shijinyu/lamejs) koder MP3, og [`fflate`](https://github.com/101arrowz/fflate) pakker zip-filer
- `vercel.json` sætter sikkerhedsheadere. CSP'ens `connect-src 'self'` betyder, at browseren selv afviser et kald til en anden server, så "ingen upload" også håndhæves, ikke kun loves. `frame-ancestors` tillader kun Lofty-portfolioen at vise siden i en ramme. Filerne i `/assets/` har hash i navnet og caches i et år.

**MP3.** `src/lib/id3.ts` læser ID3v2.2, v2.3 og v2.4 og falder tilbage til APE
og ID3v1, når der ikke er andre navne i filen. Når den gemmer, kopierer den hver
frame, du ikke har rettet, byte for byte og beholder taggets version. v2.2 bliver
til v2.3. Et ID3v1-tag i slutningen af filen følger med rettelserne, så ældre
afspillere ikke viser det gamle navn.

En tidligere udgave oversatte felterne gennem to biblioteker. Det gjorde AC/DC
til "DC" og smed felter væk, som skriveren ikke kendte. `test/preserve.test.ts`
holder øje med, at det ikke sker igen.

**M4A.** Der findes ikke et vedligeholdt browser-bibliotek der kan skrive
MP4-metadata, så `src/lib/mp4.ts` gør det selv. To detaljer gør det sværere
end det lyder:

`meta` er en FullBox — fire bytes version og flag ligger mellem headeren og
børnene. Overses de, parser alt indhold som volapyk. Ikke alle værktøjer
skriver dem, så koden sniffer i stedet for at antage.

Vigtigere: `stco` indeholder **absolutte filoffsets** ind i lyden. Ligger
`moov` før `mdat` og skifter størrelse, flytter lyden sig — og rettes tabellen
ikke med, er filen stille ødelagt. Den har stadig rigtig størrelse, gyldige
bokse og korrekte tags. Den spiller bare ikke. Derfor flytter koden hvert
offset, der peger forbi `moov`, med præcis så meget, som `moov` er vokset.

Felter, du ikke retter, bæres med som rå bytes. Afkortede filer afvises, når de
åbnes, og M4A-filer lavet til streaming (fragmenterede) kan ikke gemmes som M4A,
fordi de har offsets flere steder, end koden retter.

## Kør lokalt

```bash
npm install
npm run dev
```

## Test

```bash
npm test
```

Round-trip-test mod rigtige filer i begge formater: at redigerede felter
skrives korrekt, at ikke-redigerede felter overlever, at cover art bevares byte
for byte, at lydstrømmen ikke røres, og at danske tegn ikke bliver til volapyk.
`preserve.test.ts` bygger sine tags i hånden og læser resultatet uden om appens
egen kode. Alle testfiler er lavet til formålet, ingen er rigtig musik.

M4A-testene kører mod to filvarianter — én med `mdat` først og én med
faststart, hvor `moov` ligger først og offsets derfor *skal* rettes. Den
afgørende test afkoder lyden med ffmpeg bagefter og sammenligner hashen med
originalens: er de identiske, er lyden bit for bit urørt.

## M4A til MP3

[Spotifys side om lokale filer](https://support.spotify.com/dk-da/article/local-files/)
skriver ikke, hvilke filtyper der virker. Prøvet i Spotify i december 2026 kan
en M4A godt afspilles, men uden cover og navne, og måske kun på Apples enheder.
Derfor gemmes M4A-filer som MP3 som standard, med mulighed for at beholde formatet.

Konverteringen kræver ingen ffmpeg og ingen server: browseren har allerede en
AAC-dekoder — det er den der afspiller enhver `<audio>` — og `decodeAudioData`
giver adgang til den. Så der mangler kun en MP3-koder, og
lamejs fylder omkring 100 KB. Den hentes
først når nogen faktisk konverterer, og kører i en worker så fanen ikke fryser.
Apple Lossless (ALAC) kan kun Safari afkode.

To ting værd at vide:

Konvertering er tab oven på tab. AAC til MP3 arver alle artefakter fra den
første komprimering og lægger sine egne til. UI'et siger det, før man trykker.

Og felter der ikke redigeres kan ikke bare bæres med over et formatskifte —
rå MP4-bytes betyder ingenting i en MP3. De kendte felter oversættes
(komponist, genre, kommentar, disc, tempo, copyright, sortering, ReplayGain
og andre navngivne felter), og resten vises som tabt
*inden* man konverterer.

lamejs er LGPL-3.0. Den ligger i sin egen chunk, og licensteksten følger med
siden i `public/licenses/`.

## Download alle som ZIP

Filerne skrives én ad gangen og sendes videre til en worker, der lægger dem i
zip-filen med det samme (fflates `Zip` + `ZipPassThrough`, uden komprimering —
lyden er allerede komprimeret). Siden holder derfor ikke hele batchen som bytes
på én gang, og den fryser ikke, mens arkivet bygges. Stop afbryder både en
igangværende konvertering og pakningen, og der kommer ingen download bagefter.

Begrænsningen er ærlig: den færdige zip-fil ligger stadig i hukommelsen som én
Blob, før browseren kan gemme den. Der findes ingen bred browserunderstøttelse
for at streame en download direkte til disken, så meget store batches kan
stadig være for meget for en telefon. Gem dem i så fald i mindre bidder.

## Kodestruktur

- `src/App.tsx` — tilstand og flow: indlæsning, redigering, enkeltvis og samlet eksport
- `src/TagEditor.tsx`, `SharedPanel.tsx`, `TrackList.tsx`, `BatchPanel.tsx` — editor, fælles rettelser, filliste og zip-oversigt
- `src/SpotifyGuide.tsx` — trinene til Spotify på iPhone, Android og computer
- `src/SiteHeader.tsx`, `SiteFooter.tsx`, `About.tsx`, `Privacy.tsx` — siden omkring
- `src/lib/` — rene funktioner og filformater uden React; `export.ts` skriver og navngiver downloads, `loaded.ts` er typen for en indlæst fil

## Status

v1. Understøtter MP3 og M4A, med konvertering til MP3, fælles rettelser på tværs
af filer og ZIP-download. Næste skridt: MusicBrainz-opslag og File System Access
API så filer kan redigeres på stedet.
