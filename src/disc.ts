// Modified by the Internet Archive, 2026-12. See README.md.
// The disc as the player sees it: the parsed IFOs plus, for every VOB set
// (VMG menu, each title set's menu, each title set's titles), where each cell
// sits on the timeline of that set's mp4s.
//
// mp4 time is the sum of the durations of everything before that point in the
// VOB set. For title VOBs it is worked out from the IFOs alone (cell playback
// times, in the order the cells are stored). Menu VOBs are small, so they are
// also read as a stream while the disc plays: their NAV packs give exact times
// and the button tables, and their subpictures give the button highlights.

import type { DiscSource, Extras, Mp4 } from './archive.ts';
import { Domain, type CellStep } from './vm.ts';
import {
  audioStreamId,
  ifoBudget,
  parseVMG,
  parseVTS,
  type AudioFormat,
  type CellAddress,
  type CellPosition,
  type LanguageUnit,
  type PGC,
  type VideoAttr,
  type VMG,
  type VTS,
} from './ifo.ts';
import {
  VobScanner,
  decodeSpu,
  type HighlightInfo,
  type ScanBudget,
  type Spu,
  type SpuUnit,
  type SubtitleUnit,
  type Vobu,
} from './nav.ts';

export interface TimeSpan {
  start: number;
  end: number;
}

export interface MenuVobu extends Vobu {
  time: number;
  duration: number;
}

export interface VobuRange {
  first: number;
  last: number;
  interleaved: boolean;
}

export interface MenuState {
  hli: HighlightInfo;
  spu: Spu | null;
}

export interface DiscFile extends Mp4 {
  base: string;
  start: number;
  extras: Extras | null;
  subs?: Promise<Map<number, SubtitleUnit[]>>;
}

export interface VobSet {
  key: string;
  menuVob: string | null;
  video: VideoAttr;
  cells: Map<string, TimeSpan>;
  files: DiscFile[];
  scan: MenuScan | null;
  scanning?: Promise<void>; // set once the scan has been asked for
}

export interface Segment {
  file: DiscFile;
  from: number;
  to: number;
}

export interface AudioTrack {
  n: number;
  id: string;
  url: string | null;
  available: boolean;
  short: string;
  label: string;
}

export interface SubtitleTrack {
  n: number;
  id: number;
  available: boolean;
  label: string;
}

export interface Tracks {
  audio: AudioTrack[];
  subs: SubtitleTrack[];
}

const AUDIO_FORMAT: Partial<Record<AudioFormat, string>> = {
  ac3: 'Dolby Digital',
  dts: 'DTS',
  lpcm: 'PCM',
  mpeg1: 'MPEG',
  mpeg2ext: 'MPEG',
};
const AUDIO_KIND: Record<number, string> = {
  2: 'for the visually impaired',
  3: 'commentary',
  4: 'commentary 2',
};
const SUBTITLE_KIND: Record<number, string> = {
  2: 'large',
  3: 'for children',
  5: 'captions',
  6: 'large captions',
  7: 'captions for children',
  9: 'forced',
  13: 'commentary',
  14: 'large commentary',
  15: 'commentary for children',
};
const languages =
  typeof Intl !== 'undefined' && Intl.DisplayNames ? new Intl.DisplayNames(['en'], { type: 'language' }) : null;

function languageName(code: string) {
  if (!/^[a-z]{2}$/.test(code)) return '';
  try {
    return (languages && languages.of(code)) || code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

// "2.0", "5.1": how a track's channel count is usually written.
function channelLayout(channels: number) {
  if (channels <= 2) return `${channels}.0`;
  if (channels === 6 || channels === 8) return `${channels - 1}.1`;
  return `${channels} ch`;
}

const pad = (n: number) => String(n).padStart(2, '0');
const cellKey = ({ vobId, cellId }: CellPosition) => `${vobId}:${cellId}`;
const MIN_SEGMENT = 0.1;
const GUESSED_VOBU = 0.5; // seconds, for cells no PGC gives a time for
// What the scans of one disc retain between them, at most. A disc's menus and
// button files come to a few thousand VOBUs, and the subpictures of their cells
// with buttons to a few MB.
const MAX_SCAN_VOBUS = 100000; // over 11 hours of video at 0.4 s each
const MAX_SCAN_SPU_BYTES = 64 * 1024 * 1024;

// What a disc's IFOs may come to together: a few MB in practice, and under
// 20 MB with a VOBU address map entry for every sector of a dual-layer disc.
const MAX_DISC_IFO_BYTES = 64 * 1024 * 1024;
const IFO_READS = 4; // at a time

// NAV packs and subpictures of a menu VOB, filled in as the VOB streams in.
export class MenuScan {
  scanner: VobScanner;
  timed: number;
  cells: Map<string, VobuRange>;
  complete: boolean;
  error: unknown;
  private decoded: WeakMap<SpuUnit, Spu | null>; // null: it can't be decoded

  constructor(budget?: ScanBudget) {
    this.scanner = new VobScanner(budget, { highlightsOnly: true });
    this.timed = 0; // VOBUs that have been given a time
    this.cells = new Map(); // "vobId:cellId" -> { first, last } VOBU indexes of the cell
    this.complete = false;
    this.error = null;
    this.decoded = new WeakMap();
  }

  async run(stream: ReadableStream<Uint8Array>, maxBytes: number, signal?: AbortSignal) {
    const reader = stream.getReader();
    // Cancelling also covers a stream whose source takes no notice of the signal.
    const cancel = () => void reader.cancel().catch(() => {});
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (signal?.aborted) return;
        if (done) {
          this.complete = true;
          return;
        }
        this.push(value);
        if (this.scanner.full) {
          await reader.cancel();
          return;
        }
        bytes += value.length;
        if (bytes >= maxBytes) {
          await reader.cancel();
          return;
        }
      }
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }

  push(chunk: Uint8Array) {
    this.scanner.push(chunk);
    const vobus = this.scanner.vobus as MenuVobu[];
    for (; this.timed < vobus.length; this.timed++) {
      const vobu = vobus[this.timed];
      const prev = vobus[this.timed - 1];
      vobu.time = prev ? prev.time + prev.duration : 0;
      vobu.duration = Math.max(0, vobu.pci.endPtm - vobu.pci.startPtm) / 90000;
      const key = cellKey(vobu.dsi);
      // A cell that comes back after another cell is one angle of a
      // multi-angle scene, stored in interleaved pieces.
      const range = this.cells.get(key);
      if (!range)
        this.cells.set(key, {
          first: this.timed,
          last: this.timed,
          interleaved: false,
        });
      else if (range.last === this.timed - 1) range.last = this.timed;
      else range.interleaved = true;
    }
  }

  // { start, end } of a cell, as far as the scan knows; end is null until
  // the scan has got past the cell.
  cellSpan(key: string): { start: number; end: number | null } | null {
    const vobus = this.scanner.vobus as MenuVobu[];
    const range = this.cells.get(key);
    if (!range) return null;
    const next = range.last + 1;
    const last = vobus[this.timed - 1];
    let end = null;
    if (next < this.timed) end = vobus[next].time;
    else if (this.complete) end = last.time + last.duration;
    return { start: vobus[range.first].time, end };
  }

  // Buttons and highlight subpicture in force at `time` within a cell.
  // `stream` is the id of the subpicture stream the disc has selected; without
  // one (menus) the highlight comes from the VOB's first subpicture stream.
  // The highlight shows whether or not that stream's subtitles are switched
  // on, as on a player: discs don't mark their button pictures as forced.
  stateAt(key: string, time: number, stream: number | null = null): MenuState | null {
    const vobus = this.scanner.vobus as MenuVobu[];
    const range = this.cells.get(key);
    // An interleaved cell's VOBUs aren't in one run or timed as the mp4 is,
    // so its buttons can't be told apart: it has none, as far as we know.
    if (!range || range.interleaved) return null;
    // the cell's last VOBU that starts at or before `time`
    let lo = range.first;
    let hi = range.last;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (vobus[mid].time <= time) lo = mid;
      else hi = mid - 1;
    }
    const at = lo;
    let i = at;
    // "use the previous VOBU's highlight information"
    while (i > range.first && vobus[i].pci.hli.status >= 2 && !vobus[i].pci.hli.buttons.length) i--;
    const hli = vobus[i].pci.hli;
    if (!hli.status || !hli.buttons.length) return null;
    return { hli, spu: this.spuAt(range, at, stream) };
  }

  // The cell's latest subpicture at or before VOBU `vobuIndex`.
  private spuAt(range: VobuRange, vobuIndex: number, stream: number | null) {
    const id = stream ?? Math.min(...this.scanner.spus.keys());
    const units = this.scanner.spus.get(id);
    if (!units) return null;
    let lo = 0;
    let hi = units.length; // units are in VOBU order: count those up to vobuIndex
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (units[mid].vobu <= vobuIndex) lo = mid + 1;
      else hi = mid;
    }
    const found = units[lo - 1];
    if (!found || found.vobu < range.first) return null;
    let spu = this.decoded.get(found);
    if (spu === undefined) {
      try {
        spu = decodeSpu(found.data);
      } catch (err) {
        console.warn('dvd.js: bad subpicture:', err);
        spu = null;
      }
      this.decoded.set(found, spu);
    }
    return spu?.pixels ? spu : null;
  }
}

// Where each cell of a VOB set starts on the set's timeline, from the IFOs:
// the cell address table gives the order, the PGCs give the durations.
function layoutCells(cellTable: CellAddress[], vobuSectors: Uint32Array, pgcs: PGC[]) {
  const durations = new Map<string, number>();
  // search pointers may share a PGC
  for (const pgc of new Set(pgcs)) {
    pgc.cells.forEach((cell, i) => {
      const pos = pgc.cellPositions[i];
      if (pos && cell.playbackTime > 0) durations.set(cellKey(pos), cell.playbackTime);
    });
  }
  const sorted = vobuSectors.slice().sort();
  // How many VOBUs start before `sector`.
  const before = (sector: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < sector) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const cells = new Map<string, TimeSpan>();
  let time = 0;
  for (const entry of [...cellTable].sort((a, b) => a.startSector - b.startSector)) {
    const key = cellKey(entry);
    if (cells.has(key)) continue;
    let duration = durations.get(key);
    if (duration === undefined) {
      const vobus = Math.max(0, before(entry.lastSector + 1) - before(entry.startSector));
      duration = vobus * GUESSED_VOBU;
    }
    cells.set(key, { start: time, end: time + duration });
    time += duration;
  }
  return cells;
}

// The default DiscSource.probeDuration: a <video> reads the mp4's header.
function probeWithVideo(url: string, signal: AbortSignal) {
  return new Promise<number>((resolve, reject) => {
    if (typeof document === 'undefined')
      throw new Error(`No duration known for ${url}: outside a browser the source needs probeDuration()`);
    signal.throwIfAborted();
    const video = document.createElement('video');
    const release = () => {
      video.onloadedmetadata = video.onerror = null;
      signal.removeEventListener('abort', abort);
      video.removeAttribute('src');
      video.load();
    };
    const abort = () => {
      release();
      reject(signal.reason);
    };
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      const { duration } = video;
      release();
      resolve(duration);
    };
    video.onerror = () => {
      release();
      reject(new Error(`Could not load ${url}`));
    };
    signal.addEventListener('abort', abort, { once: true });
    video.src = url;
  });
}

export class Disc {
  source: DiscSource;
  vmg: VMG;
  vts: Record<number, VTS>;
  sets: Map<string, VobSet>;
  declare maxScanBytes: number;
  private controller = new AbortController();
  private budget: ScanBudget = { vobus: MAX_SCAN_VOBUS, spuBytes: MAX_SCAN_SPU_BYTES };

  // Aborting `signal` stops the loading, and afterwards does what destroy() does.
  static async open(
    source: DiscSource,
    { maxMenuBytes = 512 * 1024 * 1024, signal }: { maxMenuBytes?: number; signal?: AbortSignal } = {},
  ) {
    const controller = new AbortController();
    const abort = () => controller.abort(signal!.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      return await Disc.read(source, maxMenuBytes, controller);
    } catch (err) {
      controller.abort(); // the requests still in flight
      throw err;
    }
  }

  private static async read(source: DiscSource, maxMenuBytes: number, controller: AbortController) {
    const { signal } = controller;
    let ifoBytes = 0;
    const read = async (name: string) => {
      const data = await source.readFile(name, signal);
      signal.throwIfAborted();
      if ((ifoBytes += data.length) > MAX_DISC_IFO_BYTES)
        throw new Error(`The disc's IFO files are larger than ${MAX_DISC_IFO_BYTES} bytes together`);
      return data;
    };
    const budget = ifoBudget(); // one for all the IFOs
    const vmg = parseVMG(await read('VIDEO_TS.IFO'), budget);
    const numbers = Array.from({ length: vmg.nrTitleSets }, (_, i) => i + 1);
    const vts: Record<number, VTS> = {};
    // Each IFO is parsed as it arrives, so only those being read are held.
    const waiting = [...numbers];
    const readTitleSets = async () => {
      for (let n = waiting.shift(); n !== undefined; n = waiting.shift()) {
        vts[n] = parseVTS(await read(`VTS_${pad(n)}_0.IFO`), budget);
      }
    };
    await Promise.all(Array.from({ length: IFO_READS }, readTitleSets));
    const disc = new Disc(source, vmg, vts);
    disc.controller = controller;

    const menuPgcs = (units: LanguageUnit[]) => units.flatMap(lu => lu.pgcit.map(srp => srp.pgc));
    const jobs = [
      disc.addSet(
        Domain.VMGM,
        0,
        ['VIDEO_TS'],
        vmg.menuVobSector ? 'VIDEO_TS.VOB' : null,
        vmg.menuCells,
        vmg.menuVobus,
        menuPgcs(vmg.menuUnits),
        vmg.menuAttrs.video,
      ),
    ];
    for (const n of numbers) {
      const t = vts[n];
      const id = `VTS_${pad(n)}`;
      jobs.push(
        disc.addSet(
          Domain.VTSM,
          n,
          [`${id}_0`],
          t.menuVobSector ? `${id}_0.VOB` : null,
          t.menuCells,
          t.menuVobus,
          menuPgcs(t.menuUnits),
          t.menuAttrs.video,
        ),
      );
      const titleFiles = Array.from({ length: 9 }, (_, i) => `${id}_${i + 1}`);
      jobs.push(
        disc.addSet(
          Domain.VTS,
          n,
          titleFiles,
          null,
          t.titleCells,
          t.titleVobus,
          t.pgcit.map(srp => srp.pgc),
          t.attrs.video,
        ),
      );
    }
    await Promise.all(jobs);
    signal.throwIfAborted();
    disc.scanMenus(maxMenuBytes);
    return disc;
  }

  constructor(source: DiscSource, vmg: VMG, vts: Record<number, VTS>) {
    this.source = source;
    this.vmg = vmg;
    this.vts = vts;
    this.sets = new Map();
  }

  // Aborted by destroy().
  get signal() {
    return this.controller.signal;
  }

  // Stop reading the menu and title VOBs, and everything else still in flight.
  destroy() {
    this.controller.abort();
  }

  private async addSet(
    domain: Domain,
    vtsN: number,
    bases: string[],
    menuVob: string | null,
    cellTable: CellAddress[],
    vobuSectors: Uint32Array,
    pgcs: PGC[],
    video: VideoAttr,
  ) {
    const set: VobSet = {
      key: `${domain}:${vtsN}`,
      menuVob,
      video,
      cells: layoutCells(cellTable, vobuSectors, pgcs),
      files: [],
      scan: null,
    };
    this.sets.set(set.key, set);
    // Title sets are split into VTS_xx_1.VOB, _2.VOB, ...: one mp4 each.
    for (const base of bases) {
      this.signal.throwIfAborted();
      const mp4 = await this.source.mp4(base, this.signal);
      if (!mp4) break;
      this.signal.throwIfAborted();
      const extras = domain === Domain.VTS && this.source.extras ? await this.source.extras(base, this.signal) : null;
      set.files.push({ ...mp4, base, start: 0, extras });
    }
    for (let i = 1; i < set.files.length; i++) {
      const prev = set.files[i - 1];
      this.signal.throwIfAborted();
      prev.duration ??= this.source.probeDuration
        ? await this.source.probeDuration(prev.url, this.signal)
        : await probeWithVideo(prev.url, this.signal);
      set.files[i].start = prev.start + prev.duration;
    }
  }

  // A VOB set's buttons as a file of their own, if someone made one.
  openNav(base: string) {
    return this.source.openNav ? this.source.openNav(base, this.signal).catch(() => null) : Promise.resolve(null);
  }

  // Start reading the menu VOBs, one at a time. Nothing waits for this: the
  // menus play as soon as their mp4 does, and the buttons appear once the scan
  // reaches them. A menu that comes on screen first is read right away (see
  // scanSet).
  scanMenus(maxBytes: number) {
    this.maxScanBytes = maxBytes;
    const inTurn = async () => {
      for (const set of this.sets.values()) {
        if (this.signal.aborted) return;
        if (set.menuVob) await this.scanMenu(set);
      }
    };
    void inTurn();
  }

  private scanMenu(set: VobSet) {
    // A menu VOB can be hundreds of megabytes; its buttons are a few of them.
    return (set.scanning ??= this.scan(set, async () => {
      const stream = await this.openNav(set.menuVob!.replace(/\.VOB$/, ''));
      if (stream) return stream;
      this.signal.throwIfAborted();
      return this.source.openStream(set.menuVob!, this.signal);
    }));
  }

  // Never rejects: a failure is kept on the scan.
  private async scan(set: VobSet, open: () => Promise<ReadableStream<Uint8Array> | null>) {
    const scan = new MenuScan(this.budget);
    if (set.menuVob) set.scan = scan;
    try {
      const stream = await open();
      if (!stream) return;
      set.scan = scan;
      await scan.run(stream, this.maxScanBytes, this.signal);
    } catch (err) {
      scan.error = err;
    }
  }

  // Start reading a set's buttons now, when one of its cells plays. Title VOBs
  // are too big to read, so buttons over a title's video only work when the set
  // has a nav file.
  scanSet(set: VobSet) {
    if (this.signal.aborted) return;
    if (set.menuVob) void this.scanMenu(set);
    else if (set.files.length) set.scanning ??= this.scan(set, () => this.openNav(set.files[0].base));
  }

  setFor(step: CellStep) {
    const key = step.domain === Domain.VMGM ? `${Domain.VMGM}:0` : `${step.domain}:${step.vtsN}`;
    return this.sets.get(key);
  }

  // { start, end } of a cell on its set's timeline, or null if unknown.
  cellSpan(set: VobSet, position: CellPosition): TimeSpan | null {
    const key = cellKey(position);
    const fromIfo = set.cells.get(key);
    // Only menus are timed by their scan: a title's mp4 follows the IFO, and
    // its scan is there for the buttons alone.
    const scanned = set.menuVob && set.scan && set.scan.cellSpan(key);
    if (!scanned) return fromIfo || null;
    const length = fromIfo ? fromIfo.end - fromIfo.start : 0;
    return { start: scanned.start, end: scanned.end ?? scanned.start + length };
  }

  // The pieces of mp4 that make up a cell: [{ file, from, to }], times
  // relative to the file. Empty if the set has no mp4s.
  segments(set: VobSet, position: CellPosition): Segment[] {
    const span = this.cellSpan(set, position);
    if (!span) return [];
    const segments: Segment[] = [];
    set.files.forEach((file, i) => {
      const next = set.files[i + 1];
      const from = Math.max(span.start, file.start);
      const to = Math.min(span.end, next ? next.start : Infinity);
      if (to - from >= MIN_SEGMENT || (to > from && span.end - span.start < MIN_SEGMENT)) {
        segments.push({ file, from: from - file.start, to: to - file.start });
      }
    });
    return segments;
  }

  // The audio and subtitle tracks of the title being played, and which of
  // them `file` (one of the title set's mp4s) can actually provide.
  tracks(step: CellStep, file: DiscFile): Tracks {
    const attrs = this.vts[step.vtsN].attrs;
    const extras = file.extras;
    const audio: AudioTrack[] = [];
    step.pgc.audioControl.forEach((control, n) => {
      const attr = attrs.audio[n];
      if (!(control & 0x8000) || !attr) return;
      const id = audioStreamId(attr, control).toString(16).padStart(2, '0');
      const url = (extras && extras.audio.get(id)) || null;
      // Without extras.json all we know is that the mp4 has one of them.
      const inMp4 = extras ? extras.main === id : audio.length === 0;
      const what = [languageName(attr.lang) || `Track ${n + 1}`, AUDIO_KIND[attr.codeExtension]]
        .filter(Boolean)
        .join(' ');
      audio.push({
        n,
        id,
        url,
        available: inMp4 || !!url,
        short: what,
        label: `${what} (${AUDIO_FORMAT[attr.format] || attr.format} ${channelLayout(attr.channels)})`,
      });
    });
    const wide = attrs.video.aspect === '16:9';
    const subs: SubtitleTrack[] = [];
    step.pgc.subpControl.forEach((control, n) => {
      const attr = attrs.subp[n];
      if (!(control >>> 31) || !attr) return;
      const id = 0x20 + ((control >>> (wide ? 16 : 24)) & 0x1f);
      const what = [languageName(attr.lang) || `Track ${n + 1}`, SUBTITLE_KIND[attr.codeExtension]]
        .filter(Boolean)
        .join(' ');
      subs.push({
        n,
        id,
        available: !!(extras && extras.subsUrl),
        label: what,
      });
    });
    // Tell apart tracks that would otherwise read the same ("English", "English").
    const number = <K extends string>(list: Record<K, string>[], field: K) => {
      const names = list.map(track => track[field]);
      list.forEach((track, i) => {
        if (names.filter(name => name === names[i]).length > 1)
          track[field] = `${names[i]} ${names.slice(0, i + 1).filter(name => name === names[i]).length}`;
      });
    };
    number(audio, 'label');
    number(audio, 'short');
    number(subs, 'label');
    return { audio, subs };
  }

  menuState(set: VobSet, position: CellPosition, time: number, stream: number | null = null) {
    return set.scan ? set.scan.stateAt(cellKey(position), time, stream) : null;
  }
}
