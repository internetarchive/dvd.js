# dvd.js

This is the Internet Archive's modified fork of
[rajbot/dvd.js](https://github.com/rajbot/dvd.js), written by Raj Kumar. See
[About this fork](#about-this-fork).

**Demo: https://internetarchive.github.io/dvd.js/** — pick a disc from the list, or try
[BBS: The Documentary](https://internetarchive.github.io/dvd.js/?item=BBS_Documentary_DVD_Set&iso=BBS%20Documentary%20Disc%201.iso&mp4item=dvdjs-bbs-documentary-demo) or
[Big Buck Bunny](https://internetarchive.github.io/dvd.js/?item=BigBuckBunny&mp4item=dvdjs-big-buck-bunny-demo)
directly.

A DVD-Video player for the browser. It plays a DVD image stored in an
[archive.org](https://archive.org) item, menus included, without downloading
the image: the video is streamed from ordinary mp4 files (one per VOB on the
disc) and the disc's navigation — first play, menus, buttons, chapters, the
DVD virtual machine — runs in JavaScript.

It also supports a title's multiple audio streams (commentaries, other
languages, 5.1 surround), multiple subtitle streams and multiple camera
angles, with Audio, Subtitles and Angle buttons under the video to switch
between them or turn subtitles off. See
[Audio tracks and subtitles](#audio-tracks-and-subtitles) and
[Camera angles](#camera-angles).

    ?item=<archive.org identifier>[&iso=<image file name>][&mp4item=<identifier>]

No runtime dependencies. The source in `src/` is TypeScript, so browsers can't
load it directly: [the demo](#demo) goes through Vite.

## Demo

`demo/` is a host page written against the package's public API, the way a site
embedding the player would be: it fetches `/metadata` itself and passes the file
lists to `ArchiveSource.fromFiles`, logs the player's events under the video,
and calls `destroy()` when another disc is picked. Its query parameters are the
ones above, `?videots=&mp4=` for local files, and `&debug` to log what the
player does to the console.

`pnpm dev` serves it. `pnpm ghpages:build` writes a static copy to `ghpages/`,
with the atlas at `atlas/`, which works from any directory. CI publishes `main`'s
to GitHub Pages and each pull request's under `pr/`. The demo is not part of the
npm package.

## Usage

    pnpm add @internetarchive/dvd.js@alpha

The package is ES modules with TypeScript declarations and no runtime
dependencies.

### Minimal example

```html
<div id="player"></div>
```

```js
import { ArchiveSource, DvdPlayer } from '@internetarchive/dvd.js';
import '@internetarchive/dvd.js/dvd.css';

const source = await ArchiveSource.open('BigBuckBunny', null, 'dvdjs-big-buck-bunny-demo');
await DvdPlayer.create(document.querySelector('#player'), source);
```

The player fills its container's width. Importing a `.css` file needs a
bundler; without one, link `dvd.css` from the page.

### In a web component

A page's stylesheets don't reach into a shadow root, so the root has to adopt
the player's. `@internetarchive/dvd.js/styles` has it two ways: `styleSheet()`,
a `CSSStyleSheet` for `adoptedStyleSheets`, and `cssText`, the same text as a
string. Both are `dvd.css`, and importing them touches no DOM.

```js
import { ArchiveSource, DvdPlayer } from '@internetarchive/dvd.js';
import { styleSheet } from '@internetarchive/dvd.js/styles';

class DvdViewer extends HTMLElement {
  async connectedCallback() {
    this.style.display = 'block';
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    root.adoptedStyleSheets = [styleSheet()];

    const player = new DvdPlayer(root);
    const request = new AbortController();
    this.shown = { player, request };
    player.addEventListener('error', e => console.warn(e.detail.error));
    try {
      const source = await ArchiveSource.open(this.getAttribute('item'), null, null, { signal: request.signal });
      await player.open(source);
    } catch (err) {
      if (!request.signal.aborted) console.warn(err);
    }
  }

  disconnectedCallback() {
    this.shown.request.abort();
    this.shown.player.destroy();
  }
}
customElements.define('dvd-viewer', DvdViewer);
```

A Lit element can list the text in its styles instead:

```js
static styles = [unsafeCSS(cssText), css`:host { display: block; }`];
```

and hand the player an element it has rendered, or its `renderRoot`.

Use an open shadow root: in a closed one the Audio, Subtitles and Angle lists
close as soon as they open.

### Events

A player is an `EventTarget`, and its events are `CustomEvent`s. Add listeners
before `open()` to hear about the loading.

```js
const player = new DvdPlayer(container);
player.addEventListener('ready', e => console.log(e.detail.disc));
player.addEventListener('titlechange', e => console.log('title', e.detail.title));
player.addEventListener('error', e => console.warn(e.detail.error));
await player.open(source);
```

The full list is under [Player](#player).

### Destroy

Call `player.destroy()` when the player's place in the page goes away. It stops
playback, timers and requests, lets go of the video files and removes the
player from its container. A destroyed player stays destroyed: make a new one.

dvd.js is GPL-2.0-or-later, and is a modified fork: see
[About this fork](#about-this-fork) and [License](#license).

## Host API

### Sources

A source says where a disc's files are.

```js
// reads /metadata itself
await ArchiveSource.open(identifier, imageName, mp4Identifier, { baseUrl, fetch, signal });

// for a page that already has the item's /metadata
ArchiveSource.fromFiles({
  identifier,
  title, // optional
  files, // [{ name, source?, format?, length? }]
  imageName, // optional: which disc image
  extraItems, // optional: [{ identifier, files }] to take mp4s from too
  baseUrl, // optional: instead of https://archive.org
  fetch, // optional: instead of globalThis.fetch
});

new UrlSource(videoTsUrl, mp4DirUrl, { fetch });
```

The `files` can be the raw `/metadata` entries or the `File` models from
`@internetarchive/elements` (`ArchiveFile` is the type both satisfy), so there
is nothing to map.

`fetch` is used for every request the source and the player make. (`<video>`
and `<audio>` elements load their own URLs, which start with `baseUrl`.) A
request that gets an error status throws `HttpError`, which has `status` and
`url`.

**File resolver.** A host that needs full control of the URLs writes its own
`DiscSource`:

| Member | |
| --- | --- |
| `title`, `link` | shown to the viewer; `link` may be `null` |
| `readFile(name, signal)` | the bytes of an IFO in `VIDEO_TS` |
| `openStream(name, signal)` | a stream of a menu VOB |
| `mp4(base, signal)` | `{ url, duration, derivative }` for `<base>.VOB`, or `null` |
| `openNav?(base, signal)` | a stream of `<base>.nav.bin`, or `null` |
| `extras?(base, signal)` | `{ main, audio, subsUrl }`, or `null` |
| `probeDuration?(url, signal)` | seconds, for an mp4 with no `duration` |
| `fetch?(url, init)` | used by the player for `subsUrl` |

Stop when `signal` aborts.

### Player

```js
const player = new DvdPlayer(container, { debug: false }); // an element or a ShadowRoot
player.addEventListener('error', e => report(e.detail.error));
await player.open(source); // never rejects: failures are 'error' events
// ...
player.destroy();
```

`DvdPlayer.create(container, source, options)` does the first and third of
these, so listeners added to what it returns miss the loading. `open()` again
replaces the disc. `load(disc)` takes a `Disc` you opened yourself; the player
then owns it and destroys it. `destroy()` stops all playback, timers and
requests and removes the player from the page.

| Event | `detail` | When |
| --- | --- | --- |
| `ready` | `{ disc }` | a disc is loaded and waiting to be started |
| `play` | `null` | video starts playing |
| `pause` | `null` | it stops: paused, a still frame, or the disc stopped or failed |
| `titlechange` | `{ title }` | a different title is playing |
| `menuopen` | `{ domain }` | a disc menu comes up (`'VMGM'` or `'VTSM'`) |
| `menuclose` | `null` | the disc leaves its menus |
| `stop` | `null` | the disc stopped itself |
| `notice` | `{ message }` | a passing message is shown to the viewer |
| `error` | `{ error }` | the disc couldn't be opened or played |

### Using the layers alone

Each of these can be imported on its own, and none touches the DOM when
imported.

| Import | |
| --- | --- |
| `@internetarchive/dvd.js/ifo` | IFO parser |
| `@internetarchive/dvd.js/nav` | VOB scanner and subpictures |
| `@internetarchive/dvd.js/vm` | the DVD virtual machine |
| `@internetarchive/dvd.js/disc` | the disc model, `Disc.open(source, { signal })` and `disc.destroy()` |
| `@internetarchive/dvd.js/sources` | `ArchiveSource`, `UrlSource`, `HttpError` |
| `@internetarchive/dvd.js/player` | `DvdPlayer` |
| `@internetarchive/dvd.js/styles` | `dvd.css` as `cssText` and `styleSheet()` |

`Disc` works outside a browser when every mp4 it has to measure has a
`duration`, or the source has `probeDuration`.

To release, set the version in `package.json` and publish a GitHub release
whose tag is that version. CI publishes it to npm. A version with a suffix
(`0.1.0-alpha.0`) must be marked as a prerelease and goes to the `alpha` tag.
Any other version must be a commit on `main` and goes to `latest`.

## How it works

1. The item's file list comes from `https://archive.org/metadata/<identifier>`.
   The disc image is the first original `ISO Image` file (or `&iso=`).
2. The IFO files are fetched from inside the image
   (`/download/<id>/<image>/VIDEO_TS%2FVIDEO_TS.IFO`); they are a few kilobytes
   and hold the whole structure of the disc.
3. The DVD virtual machine (`src/vm.ts`) runs the disc's commands and decides
   which cell to play. The player (`src/player.ts`) plays it by seeking a
   `<video>` element to that cell's place in the mp4 of its VOB.
4. For menus, the menu VOB is read from inside the image as a stream while
   the menu's mp4 is already playing. Its NAV packs give the button positions
   and commands, and its subpicture stream gives the button highlights, which
   are drawn on a canvas over the video. Buttons work with the mouse or with
   the arrow keys and Enter. If the item has a `.nav.bin` file for the VOB
   (see [Buttons](#buttons)), that is read instead of the VOB.

### The mp4s it needs

One mp4 per VOB file, with the same base name: `VIDEO_TS.mp4` (from
`VIDEO_TS.VOB`), `VTS_01_0.mp4`, `VTS_01_1.mp4`, `VTS_01_2.mp4`, …

The player looks in the item's file list for a file with that name, in any
directory, preferring one that archive.org derived itself (`source` is
`derivative`) over an uploaded one. Today archive.org makes `VTS_xx_n.mp4` for
some DVD items but nothing for the menu VOBs, so until it does, generate them
with `tools/make-derivatives.mjs` and upload them alongside the image.

If the mp4s can't go in the disc's own item, put them in another one and name
it with `&mp4item=`. The disc's own item is still searched first.

An item can hold several discs. Pick one with `&iso=`, and keep each disc's
mp4s in a directory named after its image (`Disc 2.iso` -> `Disc 2/VTS_01_1.mp4`).
A disc never uses files from another disc's directory.

### Buttons

The menu VOBs are read one at a time, except that a menu that comes on screen
is read at once. A menu VOB can be hundreds of megabytes, and a menu's buttons can't be used
until the player has read as far as that menu. So `tools/make-derivatives.mjs`
also writes `VTS_01_0.nav.bin` next to `VTS_01_0.mp4`: the VOB's NAV packs
and subpicture packs and nothing else, a few megabytes at most. The player
reads it instead of the VOB when it is there.

Titles can have buttons over the video too (a choice of what to watch next, a
hidden extra). The player never reads title VOBs, so those buttons only work
from a nav file: the tool writes one for each title set that has buttons,
covering all of the set's VOBs and named after the first
(`VTS_09_1.nav.bin`). It is fetched when a title of that set first plays.
While such buttons are up, an arrow key that has another button to go to
moves the highlight; otherwise the left and right arrows still seek.

A nav file is made from the VOB alone, so it can sit in either item (the
disc's own or the `&mp4item=` one), whichever mp4 is being played.

### Audio tracks and subtitles

A title can have several audio tracks and subtitle tracks. The player lists
them (from the IFO) under two buttons in the control bar, Audio and
Subtitles; A and S step through them. Browsers can't switch between audio tracks inside an mp4, and DVD
subtitles are pictures, so both need extra files next to a title VOB's mp4.
`tools/make-derivatives.mjs` writes them:

| File | |
| --- | --- |
| `VTS_01_1.mp4` | video, plus the disc's first audio track; its `comment` tag (`dvd.js audio=80`) names that stream |
| `VTS_01_1.audio-a1.m4a` | each further audio track, named by its stream id, on the mp4's timeline |
| `VTS_01_1.spu.bin` | all the subtitle streams of that VOB: the disc's own subpicture data, with times |
| `extras.json` | which of these exist for each VOB, and which audio stream each mp4 holds |

The extras are read from the `extras.json` in the same directory as the mp4
being played, so they always describe that mp4. A track with no file is still
listed, greyed out. When another audio track is chosen the video is muted and
the m4a is played alongside it, kept within 0.2 s of the picture; if the m4a
can't be played, the player goes back to a track that can and says so.
Subtitles are drawn over the video in the disc's own colours, and subtitles a
disc forces on (signs, foreign dialogue) are shown even when Subtitles is Off.
Menus keep the audio of their mp4.

A 5.1 track is kept as 5.1 (AAC) in the mp4 or m4a; other tracks are stereo.

### Camera angles

A multi-angle scene is stored as one cell per angle, the angles' cells cut
into pieces and interleaved on the disc so a player can switch between them
without a seek. `make-derivatives.mjs` puts each angle's cell back together
and lays the angles one after another in the mp4, in the order their cells
start in the VOB, which is also where the player expects them (below). The
Angle button (or C) appears during such a scene; picking an angle seeks to
the same moment in that angle's cell. A disc's own angle menu works too.
A scene that runs across a VOB file boundary goes whole into the mp4 of the
file it starts in, so that each angle stays in one piece.

### The mp4 timeline

The mp4's timeline has to be the VOB's presentation timeline with every
timestamp discontinuity closed up, cell by cell:

> mp4 time = the sum of the durations (`vobu_e_ptm − vobu_s_ptm`) of all the
> VOBUs before that point, taking the cells in the order they start in the
> VOB file and each cell's VOBUs together

That is what a straight transcode gives for a VOB whose clock never resets.
VOBs made of several pieces (a menu VOB with several menus, a title VOB with
several titles, still frames) restart their clock at each piece, and a naive
transcode drops or misplaces those pieces; `make-derivatives.mjs` transcodes
each continuous run on its own and concatenates them. It also puts a keyframe
at the start of every cell.

With that timeline the player can find any cell without reading the VOB: a
cell starts at the sum of the playback times, from the IFO, of the cells
stored before it.

## Running it locally

Needs Node 24 or later, pnpm and Python 3.

    pnpm install
    pnpm exec playwright install chromium   # for the player's tests
    pnpm dev                        # the demo, reloading as you edit
    pnpm serve                      # builds it and serves it: http://localhost:8000/
    pnpm test                       # Vitest and the Python tests
    pnpm lint
    pnpm typecheck
    pnpm build                      # ES modules and .d.ts files in dist/
    pnpm ghpages:build              # the demo site in ghpages/

`tools/serve.mjs` is a small static server that answers Range requests
(`python -m http.server` doesn't, and video can't seek without them). `pnpm
serve` uses it on the built demo in `ghpages/`.

To make the mp4s for a disc (needs Node 24, ffmpeg, and 7z or bsdtar for
images):

    node tools/make-derivatives.mjs <disc image | VIDEO_TS dir> <out dir>

`tools/make_derivatives.py` is the same tool in Python (3.8 or later,
standard library only), for running where Node isn't, such as a deriver. It
takes the same arguments and writes the same files: its ffmpeg commands and
its output are identical to the Node version's, which `pnpm test` checks on a
small made-up disc.

    python3 tools/make_derivatives.py <disc image | VIDEO_TS dir> <out dir>

To play a disc from local files instead of archive.org, put them in `work/`,
which `pnpm dev` serves at its root, and open

    http://localhost:5173/?videots=/<VIDEO_TS dir in work/>&mp4=/<mp4 dir in work/>

## Layout

| File | |
| --- | --- |
| `src/ifo.ts` | IFO parser (VMG and VTS: PGCs, cells, titles, chapters, menus) |
| `src/nav.ts` | VOB scanner: NAV packs (buttons), subpicture decoding |
| `src/vm.ts` | DVD virtual machine: registers, command interpreter, PGC state machine |
| `src/disc.ts` | Maps cells onto the mp4 timelines; streams the menu VOBs |
| `src/archive.ts` | archive.org item access (and plain URLs for local use) |
| `src/archive-types.ts` | The types of `src/archive.ts`, `DiscSource` among them |
| `src/errors.ts` | `HttpError` |
| `src/download.ts` | Whole-file downloads with a size limit |
| `src/player.ts` | The player UI |
| `src/styles.ts` | `dvd.css` as a module |
| `demo/` | The demo page |
| `tools/make-derivatives.mjs` | Makes the per-VOB mp4s with ffmpeg, and the audio, subtitle and button files |
| `tools/make_derivatives.py` | The same, in Python |

## What archive.org allows from another origin

Found while building this; it shapes the design.

- `archive.org/metadata/<id>` sends `Access-Control-Allow-Origin: *`.
- Files inside an image (`/download/<id>/<image>/<path>`) can be fetched
  cross-origin, but Range is ignored: the whole file always comes back. That is
  why menu VOBs are read as a stream from the start, and why title VOBs (which
  can be a gigabyte each) are never read at all.
- Plain item files (the image itself, the mp4s) answer Range requests but
  without CORS headers. `<video>` can play them; `fetch` can't read them.

## Limitations

- Switching camera angle seeks, so it is not seamless as on a player, and
  buttons over the video are not found inside a multi-angle scene.
- Subtitle and audio choices made by a disc's own setup menu are honoured.
  Forced subtitles are untested: none of the test discs has any.
- A separate audio track is played by a second media element, so it can be
  up to 0.2 s out of step with the picture.
- Button highlights are drawn; a menu's own subpicture artwork outside the
  highlighted button is not.
- Without a `.nav.bin` file, a menu VOB over 512 MB is not scanned to the
  end, and buttons over a title's video don't work at all.
- From inside a menu, the Menu button does nothing on discs whose root menu
  only works when called from a title.
- Parental levels and region codes are ignored; navigation timers are not run.
- Seeking and chapter skipping are always allowed (user-operation prohibitions
  are ignored).
- Tested on nine discs: one authored with dvdauthor with motion menus, one
  with 14 title sets and motion menus (Big Buck Bunny), a three-disc set with
  still menus and titles split across several VOBs (BBS: The Documentary), a
  two-disc set with scripted menus, a branching "interactive" version and
  buttons over the video (GET LAMP), a demo disc with a four-angle scene,
  eight 5.1 language tracks and an angle menu (Ultimate DVD Demo), and one
  with no menu.

## About this fork

The Internet Archive's copy of dvd.js was forked from
[rajbot/dvd.js](https://github.com/rajbot/dvd.js) by Raj Kumar at commit
`ccd8f6c0982625293dacf14db9720486b94ceeab`, and has been modified since
December 2026: TypeScript sources, a build and test toolchain, and an npm
package. The git history has the details. The license is unchanged,
GPL-2.0-or-later.

To pull in upstream changes:

    git remote add upstream https://github.com/rajbot/dvd.js.git
    git fetch upstream
    git merge upstream/main

Upstream's `src/*.js` and `test/*.js` files are `.ts` here. Git's rename
detection usually carries upstream's edits over to the renamed files. Where a
file has changed too much for that, the merge reports a modify/delete conflict,
and the edit has to be ported by hand. Upstream's `index.html` is split into
`demo/index.html`, `demo/demo.css` and `demo/main.ts`.

## License

GPL-2.0-or-later; see `COPYING`.

dvd.js contains no code from other projects, but the DVD virtual machine
(`src/vm.ts`) follows the design of [libdvdnav](https://code.videolan.org/videolan/libdvdnav)'s
and the IFO parser (`src/ifo.ts`) follows the structure layouts in
[libdvdread](https://code.videolan.org/videolan/libdvdread). Both are
GPL-2.0-or-later, so dvd.js uses the same license.
