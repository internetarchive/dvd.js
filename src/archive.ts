// Modified by the Internet Archive, 2026-12. See README.md.
// Where the disc's files come from. A source gives the player three things:
//   readFile(name)    -> Uint8Array of a small VIDEO_TS file (the IFOs)
//   openStream(name)  -> ReadableStream of a VIDEO_TS file (the menu VOBs)
//   openNav(base)     -> ReadableStream of just the NAV and subpicture packs
//                        of <base>.VOB, or null if nobody made that file
//   mp4(base)         -> { url, duration } of the streaming mp4 made from
//                        <base>.VOB, or null if the item doesn't have one

import type {
  Mp4,
  Extras,
  DiscSource,
  ArchiveFile,
  ArchiveMetadata,
  Mp4Item,
  ExtrasEntry,
  ExtrasManifest,
  Fetch,
  SourceOptions,
  ArchiveSourceOptions,
  FromFilesOptions,
} from './archive-types.ts';
import { readCapped } from './download.ts';
import { HttpError } from './errors.ts';

export type { Mp4, Extras, DiscSource, ArchiveFile, ArchiveMetadata, Mp4Item, ExtrasEntry, ExtrasManifest };
export type { Fetch, SourceOptions, ArchiveSourceOptions, FromFilesOptions };
export { HttpError };

const ARCHIVE = 'https://archive.org';
const IMAGE_NAME = /\.(iso|cdr|img|udf)$/i;
// An IFO is a few hundred KB at most; this is room for a VOBU address map
// with an entry for every sector of a dual-layer disc.
const MAX_IFO_BYTES = 32 * 1024 * 1024;
const MAX_EXTRAS_BYTES = 1024 * 1024; // extras.json
const STREAM_ID = /^[0-9a-f]{2}$/;

// files.xml lengths are either seconds ("647.42") or clock times ("10:47").
function parseLength(length: string | number | undefined) {
  if (!length) return null;
  const secs = String(length)
    .split(':')
    .reduce((acc, part) => acc * 60 + parseFloat(part), 0);
  return Number.isFinite(secs) && secs > 0 ? secs : null;
}

// extras.json (written by tools/make-derivatives.mjs) -> what a title VOB has
// besides its mp4: { main, audio: Map(stream id -> m4a url), subsUrl }.
function extrasFor(
  manifest: ExtrasManifest | null | undefined,
  base: string,
  audioUrl: (name: string) => string,
  subsUrl: (name: string) => string,
): Extras | null {
  const entry = manifest && manifest[base];
  if (!entry) return null;
  return {
    main: entry.main || null,
    // the ids go into file names, so only real stream ids are taken
    audio: new Map(
      (entry.audio || []).filter(id => STREAM_ID.test(id)).map(id => [id, audioUrl(`${base}.audio-${id}.m4a`)]),
    ),
    subsUrl: entry.subs ? subsUrl(`${base}.spu.bin`) : null,
  };
}

// A caller's fetch is called bare, so that window.fetch can be passed as it is.
function fetcher(custom?: Fetch): Fetch {
  return custom ? (url, init) => custom(url, init) : (url, init) => globalThis.fetch(url, init);
}

async function json<T>(res: Response, url: string): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await readCapped(res, MAX_EXTRAS_BYTES, url))) as T;
}

async function get(fetch: Fetch, url: string, signal?: AbortSignal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new HttpError(res.status, res.statusText, url);
  return res;
}

// A "." or ".." segment would take a URL somewhere other than where it says.
function checkPath(name: string) {
  if (name.split('/').some(part => part === '.' || part === '..')) throw new Error(`Bad file name: ${name}`);
  return name;
}

const encodePath = (name: string) => checkPath(name).split('/').map(encodeURIComponent).join('/');

// A DVD image inside an archive.org item. The IFOs and menu VOBs are read
// straight out of the image (archive.org serves the files inside an ISO), and
// the video comes from the item's per-VOB mp4s.
//
// mp4Identifier names a second item to take the mp4s from, for discs whose
// own item doesn't have them (yet).
export class ArchiveSource implements DiscSource {
  identifier: string;
  mp4Items: Mp4Item[];
  image: string;
  disc: string;
  otherDiscs: string[];
  manifests: Map<string, { signal?: AbortSignal; promise: Promise<ExtrasManifest | null> }>;
  title: string;
  link: string;
  baseUrl: string;
  readonly fetch: Fetch;

  // A disc of an archive.org item, its file list read from /metadata.
  static async open(
    identifier: string,
    imageName: string | null = null,
    mp4Identifier: string | null = null,
    options: ArchiveSourceOptions & { signal?: AbortSignal } = {},
  ) {
    const fetch = fetcher(options.fetch);
    const baseUrl = options.baseUrl ?? ARCHIVE;
    const load = async (id: string): Promise<ArchiveMetadata> => {
      const url = `${baseUrl.replace(/\/+$/, '')}/metadata/${encodeURIComponent(checkPath(id))}`;
      const meta = await (await get(fetch, url, options.signal)).json();
      if (!meta.files) throw new Error(`archive.org has no item "${id}"`);
      return meta;
    };
    const [meta, mp4Meta] = await Promise.all([load(identifier), mp4Identifier ? load(mp4Identifier) : null]);
    return ArchiveSource.fromFiles({
      identifier,
      title: meta.metadata?.title,
      files: meta.files,
      imageName,
      extraItems: mp4Meta ? [{ identifier: mp4Identifier!, files: mp4Meta.files }] : [],
      baseUrl: options.baseUrl,
      fetch: options.fetch,
    });
  }

  // A disc of an item whose file list the caller already has.
  static fromFiles({ identifier, title, files, imageName = null, extraItems = [], baseUrl, fetch }: FromFilesOptions) {
    const images = files.filter(
      f => (f.source ?? 'original') === 'original' && (f.format === 'ISO Image' || IMAGE_NAME.test(f.name)),
    );
    const image = imageName ? images.find(f => f.name === imageName) : images[0];
    if (!image)
      throw new Error(
        imageName ? `"${imageName}" is not a disc image in ${identifier}` : `${identifier} has no DVD disc image`,
      );
    const source = new ArchiveSource(
      identifier,
      { files, metadata: { title } },
      image.name,
      images.map(f => f.name),
      { baseUrl, fetch },
    );
    source.mp4Items.push(...extraItems);
    return source;
  }

  constructor(
    identifier: string,
    meta: ArchiveMetadata,
    image: string,
    images = [image],
    options: ArchiveSourceOptions = {},
  ) {
    const stem = (name: string) =>
      name
        .split('/')
        .pop()!
        .replace(/\.[^.]+$/, '')
        .toLowerCase();
    this.identifier = identifier;
    this.mp4Items = [{ identifier, files: meta.files }];
    this.image = image;
    this.disc = stem(image);
    this.otherDiscs = images.map(stem).filter(name => name !== this.disc);
    this.manifests = new Map();
    this.baseUrl = (options.baseUrl ?? ARCHIVE).replace(/\/+$/, '');
    this.fetch = fetcher(options.fetch);
    this.title = meta.metadata?.title || identifier;
    this.link = `${this.baseUrl}/details/${encodeURIComponent(checkPath(identifier))}`;
  }

  fileUrl(name: string, identifier = this.identifier) {
    return `${this.baseUrl}/download/${encodeURIComponent(checkPath(identifier))}/${encodePath(name)}`;
  }

  // Like fileUrl, but readable by fetch() from another origin (no Range).
  corsUrl(name: string, identifier = this.identifier) {
    return `${this.baseUrl}/cors/${encodeURIComponent(checkPath(identifier))}/${encodePath(name)}`;
  }

  // Files called `leaf` in an item, in any directory. Items with several
  // discs keep each disc's files in a directory named after its image
  // ("Disc 2.iso" -> "Disc 2/VTS_01_1.mp4"); those win, and files in another
  // disc's directory are never used.
  named(files: ArchiveFile[], leaf: string) {
    const dirs = (f: ArchiveFile) => f.name.toLowerCase().split('/').slice(0, -1);
    const found = files.filter(f => f.name.split('/').pop()!.toLowerCase() === leaf.toLowerCase());
    const mine = found.filter(f => dirs(f).includes(this.disc));
    return mine.length ? mine : found.filter(f => !dirs(f).some(dir => this.otherDiscs.includes(dir)));
  }

  discUrl(name: string) {
    return `${this.fileUrl(this.image)}/${encodeURIComponent(checkPath(`VIDEO_TS/${name}`))}`;
  }

  async readFile(name: string, signal?: AbortSignal) {
    const url = this.discUrl(name);
    return readCapped(await get(this.fetch, url, signal), MAX_IFO_BYTES, url);
  }

  async openStream(name: string, signal?: AbortSignal) {
    return (await get(this.fetch, this.discUrl(name), signal)).body!;
  }

  // The item and file that hold the mp4 of <base>.VOB. Prefer the mp4 the
  // archive derived itself; until it makes one for every VOB, fall back to an
  // uploaded file of the same name.
  pick(base: string) {
    for (const item of this.mp4Items) {
      const found = this.named(item.files, `${base}.mp4`);
      const file = found.find(f => f.source === 'derivative') || found[0];
      if (file) return { item, file };
    }
    return null;
  }

  async mp4(base: string) {
    const picked = this.pick(base);
    if (!picked) return null;
    const { item, file } = picked;
    return {
      url: this.fileUrl(file.name, item.identifier),
      duration: parseLength(file.length),
      derivative: file.source === 'derivative',
    };
  }

  // The buttons of <base>.VOB as a small file of their own (<base>.nav.bin),
  // or null if no item has one and the VOB itself has to be read. Unlike the
  // extras it is made from the VOB alone, so it goes with any mp4.
  async openNav(base: string, signal?: AbortSignal) {
    for (const item of this.mp4Items) {
      const [file] = this.named(item.files, `${base}.nav.bin`);
      if (file) return (await get(this.fetch, this.corsUrl(file.name, item.identifier), signal)).body!;
    }
    return null;
  }

  // Extra audio tracks and subtitles of the title VOB `base`, or null. They
  // are described by the extras.json next to that VOB's mp4: one made for
  // other mp4s would name the wrong audio track as the mp4's own.
  async extras(base: string, signal?: AbortSignal) {
    const picked = this.pick(base);
    if (!picked) return null;
    const { identifier, files } = picked.item;
    const dir = picked.file.name.split('/').slice(0, -1).join('/');
    const path = (name: string) => (dir ? `${dir}/${name}` : name);
    if (!files.some(f => f.name === path('extras.json'))) return null;
    const key = `${identifier}/${dir}`;
    let manifest = this.manifests.get(key);
    // A request made under another signal may be aborted by its owner.
    if (!manifest || manifest.signal !== signal) {
      const url = this.corsUrl(path('extras.json'), identifier);
      const promise = get(this.fetch, url, signal)
        .then(res => json<ExtrasManifest>(res, url))
        .catch(err => {
          if (signal?.aborted) {
            if (this.manifests.get(key)?.promise === promise) this.manifests.delete(key);
            throw err;
          }
          console.warn('dvd.js: no audio/subtitle extras:', err);
          return null;
        });
      manifest = { signal, promise };
      this.manifests.set(key, manifest);
    }
    return extrasFor(
      await manifest.promise,
      base,
      name => this.fileUrl(path(name), identifier),
      name => this.corsUrl(path(name), identifier),
    );
  }
}

// Plain URLs, for local development: a VIDEO_TS directory and a directory of
// mp4s made by tools/make-derivatives.mjs.
export class UrlSource implements DiscSource {
  videoTs: string;
  mp4Dir: string;
  title: string;
  link: null;
  manifest?: { signal?: AbortSignal; promise: Promise<ExtrasManifest | null> };
  readonly fetch: Fetch;

  constructor(videoTs: string, mp4Dir: string, options: SourceOptions = {}) {
    this.videoTs = videoTs.replace(/\/$/, '');
    this.mp4Dir = mp4Dir.replace(/\/$/, '');
    this.title = this.videoTs;
    this.link = null;
    this.fetch = fetcher(options.fetch);
  }

  private videoTsUrl(name: string) {
    return `${this.videoTs}/${checkPath(name)}`;
  }

  async readFile(name: string, signal?: AbortSignal) {
    const url = this.videoTsUrl(name);
    return readCapped(await get(this.fetch, url, signal), MAX_IFO_BYTES, url);
  }

  async openStream(name: string, signal?: AbortSignal) {
    return (await get(this.fetch, this.videoTsUrl(name), signal)).body!;
  }

  private mp4DirUrl(name: string) {
    return `${this.mp4Dir}/${checkPath(name)}`;
  }

  async mp4(base: string, signal?: AbortSignal) {
    const url = this.mp4DirUrl(`${base}.mp4`);
    const res = await this.fetch(url, { method: 'HEAD', signal });
    return res.ok ? { url, duration: null, derivative: false } : null;
  }

  async openNav(base: string, signal?: AbortSignal) {
    const res = await this.fetch(this.mp4DirUrl(`${base}.nav.bin`), { signal });
    return res.ok ? res.body : null;
  }

  async extras(base: string, signal?: AbortSignal) {
    if (!this.manifest || this.manifest.signal !== signal) {
      const url = this.mp4DirUrl('extras.json');
      const promise = this.fetch(url, { signal })
        .then(res => (res.ok ? json<ExtrasManifest>(res, url) : null))
        .catch(err => {
          if (!signal?.aborted) return null;
          if (this.manifest?.promise === promise) this.manifest = undefined;
          throw err;
        });
      this.manifest = { signal, promise };
    }
    const url = (name: string) => this.mp4DirUrl(name);
    return extrasFor(await this.manifest.promise, base, url, url);
  }
}
