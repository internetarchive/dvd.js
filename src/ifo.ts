// Modified by the Internet Archive, 2026-12. See README.md.
// Parsers for the DVD-Video IFO files (VIDEO_TS.IFO and VTS_xx_0.IFO).
// Layouts follow the DVD-Video spec as documented by libdvdread's ifo_types.h.

export const SECTOR = 2048;

// Limits on what an IFO may declare, at or above what a disc holds, so that a
// damaged or hostile file can't make the parsers do unbounded work.
const MAX_TITLE_SETS = 99;
const MAX_PGC_COMMANDS = 128; // pre, post and cell commands together
const MAX_LANGUAGE_UNITS = 100;
const MAX_PGCS = 10000; // in one IFO, title and menu PGCs together
const MAX_TITLES = 99; // on a disc, so in any title set too
const MAX_PARTS = 999; // chapters of one title
const MAX_CELL_ADDRESSES = 100000;
// What all of a disc's IFOs may hold together, counted in entries: a cell, a
// command, a PGC search pointer, a chapter or a cell address is one.
const MAX_ENTRIES = 1000000;
const PGC_COST = 16; // entries a PGC counts for by itself, empty or not

// What the IFOs of a disc may still hold. Share one between the parsers of a
// disc's IFOs to limit them together.
export interface IfoBudget {
  entries: number;
}

export const ifoBudget = (): IfoBudget => ({ entries: MAX_ENTRIES });

function spend(budget: IfoBudget, entries: number) {
  if ((budget.entries -= entries) < 0) throw new Error('Bad IFO: the disc’s tables hold too many entries');
}

export type AudioFormat = 'ac3' | 'unknown' | 'mpeg1' | 'mpeg2ext' | 'lpcm' | 'dts' | 'sdds';

export interface VideoAttr {
  mpegVersion: number;
  format: 'PAL' | 'NTSC';
  aspect: '16:9' | '4:3';
  permittedDf: number;
  pictureSize: number;
  letterboxed: boolean;
  filmMode: boolean;
}

export interface AudioAttr {
  format: AudioFormat;
  lang: string;
  channels: number;
  codeExtension: number;
}

export interface SubpAttr {
  lang: string;
  codeExtension: number;
}

export interface PaletteEntry {
  y: number;
  cr: number;
  cb: number;
}

export interface Cell {
  blockMode: number;
  blockType: number;
  seamlessPlay: boolean;
  interleaved: boolean;
  stcDiscontinuity: boolean;
  seamlessAngle: boolean;
  stillTime: number;
  cmdNr: number;
  playbackTime: number;
  firstSector: number;
  firstIlvuEndSector: number;
  lastVobuStartSector: number;
  lastSector: number;
}

export interface CellPosition {
  vobId: number;
  cellId: number;
}

export interface PGC {
  nrPrograms: number;
  nrCells: number;
  playbackTime: number;
  prohibitedOps: number;
  audioControl: number[];
  subpControl: number[];
  nextPgcN: number;
  prevPgcN: number;
  goupPgcN: number;
  pgPlaybackMode: number;
  stillTime: number;
  palette: PaletteEntry[];
  pre: Uint8Array[];
  post: Uint8Array[];
  cellCmds: Uint8Array[];
  programMap: number[];
  cells: Cell[];
  cellPositions: CellPosition[];
}

export interface PGCSearchPointer {
  entryId: number;
  blockMode: number;
  blockType: number;
  ptlIdMask: number;
  pgc: PGC;
}

export interface LanguageUnit {
  lang: string;
  exists: number;
  pgcit: PGCSearchPointer[];
}

export interface CellAddress extends CellPosition {
  startSector: number;
  lastSector: number;
}

export interface Title {
  playbackType: number;
  nrAngles: number;
  nrPtts: number;
  parentalId: number;
  vtsN: number;
  vtsTtn: number;
  vtsSector: number;
}

export interface PartOfTitle {
  pgcN: number;
  pgN: number;
}

export interface MenuAttrs {
  video: VideoAttr;
  audio: AudioAttr[];
  subp: SubpAttr[];
}

export interface VMG {
  type: 'VMG';
  nrTitleSets: number;
  providerId: string;
  menuVobSector: number;
  firstPlayPgc: PGC | null;
  titles: Title[];
  menuUnits: LanguageUnit[];
  menuCells: CellAddress[];
  menuVobus: Uint32Array;
  menuAttrs: MenuAttrs;
}

export interface VTS {
  type: 'VTS';
  menuVobSector: number;
  titleVobSector: number;
  ptts: PartOfTitle[][];
  pgcit: PGCSearchPointer[];
  menuUnits: LanguageUnit[];
  menuCells: CellAddress[];
  menuVobus: Uint32Array;
  titleCells: CellAddress[];
  titleVobus: Uint32Array;
  menuAttrs: MenuAttrs;
  attrs: MenuAttrs;
}

function view(u8: Uint8Array) {
  return new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
}

function ascii(u8: Uint8Array, off: number, len: number) {
  return String.fromCharCode(...u8.subarray(off, off + len));
}

const bcd = (b: number) => (b >> 4) * 10 + (b & 0x0f);

// 4-byte BCD time (hh mm ss ff, top two bits of ff = frame rate) -> seconds.
// NTSC times count frames at a nominal 30 fps, so real time runs 0.1% longer.
export function parseDvdTime(u32: number) {
  const h = bcd((u32 >>> 24) & 0xff);
  const m = bcd((u32 >>> 16) & 0xff);
  const s = bcd((u32 >>> 8) & 0xff);
  const rate = (u32 >>> 6) & 0x03;
  const frames = bcd(u32 & 0x3f);
  const whole = h * 3600 + m * 60 + s;
  if (rate === 1) return whole + frames / 25;
  if (rate === 3) return (whole + frames / 30) * 1.001;
  return whole;
}

function parseVideoAttr(dv: DataView, off: number): VideoAttr {
  const b0 = dv.getUint8(off);
  const b1 = dv.getUint8(off + 1);
  const aspect = (b0 >> 2) & 3;
  return {
    mpegVersion: (b0 >> 6) & 3,
    format: (b0 >> 4) & 3 ? 'PAL' : 'NTSC',
    aspect: aspect === 3 ? '16:9' : '4:3',
    permittedDf: b0 & 3,
    pictureSize: (b1 >> 3) & 3,
    letterboxed: !!(b1 & 0x04),
    filmMode: !!(b1 & 0x01),
  };
}

function parseAudioAttr(dv: DataView, off: number): AudioAttr {
  const b0 = dv.getUint8(off);
  const b1 = dv.getUint8(off + 1);
  const hasLang = (b0 >> 2) & 3;
  const lang = hasLang ? String.fromCharCode(dv.getUint8(off + 2), dv.getUint8(off + 3)) : '';
  return {
    format: (['ac3', 'unknown', 'mpeg1', 'mpeg2ext', 'lpcm', 'unknown', 'dts', 'sdds'] as const)[(b0 >> 5) & 7],
    lang,
    channels: (b1 & 7) + 1,
    codeExtension: dv.getUint8(off + 5),
  };
}

const AUDIO_STREAM_BASE: Partial<Record<AudioFormat, number>> = {
  ac3: 0x80,
  dts: 0x88,
  lpcm: 0xa0,
  mpeg1: 0xc0,
  mpeg2ext: 0xc0,
};

// Stream id of an audio track in the VOB: the base for its format plus the
// stream number from the PGC's audio control word.
export function audioStreamId(attr: Pick<AudioAttr, 'format'>, control: number) {
  return (AUDIO_STREAM_BASE[attr.format] ?? 0x80) + ((control >> 8) & 7);
}

function parseSubpAttr(dv: DataView, off: number): SubpAttr {
  const b0 = dv.getUint8(off);
  const lang = b0 & 3 ? String.fromCharCode(dv.getUint8(off + 2), dv.getUint8(off + 3)) : '';
  return { lang, codeExtension: dv.getUint8(off + 5) };
}

// Throws unless the `length` bytes at `off` are all inside the file.
function within(dv: DataView, off: number, length: number, what: string) {
  if (off + length > dv.byteLength) throw new Error(`Bad IFO: ${what} goes past the end of the file`);
}

function atMost(n: number, max: number, what: string) {
  if (n > max) throw new Error(`Bad IFO: ${n} ${what} (the limit is ${max})`);
}

function parseCommands(dv: DataView, off: number, count: number) {
  const cmds: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    cmds.push(new Uint8Array(dv.buffer.slice(dv.byteOffset + off + i * 8, dv.byteOffset + off + i * 8 + 8)));
  }
  return cmds;
}

export function parsePGC(dv: DataView, off: number, budget = ifoBudget()): PGC {
  const nrPrograms = dv.getUint8(off + 2);
  const nrCells = dv.getUint8(off + 3);
  spend(budget, PGC_COST + nrCells);
  const pgc: PGC = {
    nrPrograms,
    nrCells,
    playbackTime: parseDvdTime(dv.getUint32(off + 4)),
    prohibitedOps: dv.getUint32(off + 8),
    audioControl: [],
    subpControl: [],
    nextPgcN: dv.getUint16(off + 0x9c),
    prevPgcN: dv.getUint16(off + 0x9e),
    goupPgcN: dv.getUint16(off + 0xa0),
    pgPlaybackMode: dv.getUint8(off + 0xa2),
    stillTime: dv.getUint8(off + 0xa3),
    palette: [],
    pre: [],
    post: [],
    cellCmds: [],
    programMap: [],
    cells: [],
    cellPositions: [],
  };
  for (let i = 0; i < 8; i++) pgc.audioControl.push(dv.getUint16(off + 0x0c + i * 2));
  for (let i = 0; i < 32; i++) pgc.subpControl.push(dv.getUint32(off + 0x1c + i * 4));
  for (let i = 0; i < 16; i++) {
    const p = off + 0xa4 + i * 4;
    pgc.palette.push({
      y: dv.getUint8(p + 1),
      cr: dv.getUint8(p + 2),
      cb: dv.getUint8(p + 3),
    });
  }
  const cmdOff = dv.getUint16(off + 0xe4);
  const pgmOff = dv.getUint16(off + 0xe6);
  const cellOff = dv.getUint16(off + 0xe8);
  const posOff = dv.getUint16(off + 0xea);
  if (cmdOff) {
    const c = off + cmdOff;
    const nPre = dv.getUint16(c);
    const nPost = dv.getUint16(c + 2);
    const nCell = dv.getUint16(c + 4);
    atMost(nPre + nPost + nCell, MAX_PGC_COMMANDS, 'commands in a PGC');
    within(dv, c + 8, (nPre + nPost + nCell) * 8, 'a command table');
    spend(budget, nPre + nPost + nCell);
    pgc.pre = parseCommands(dv, c + 8, nPre);
    pgc.post = parseCommands(dv, c + 8 + nPre * 8, nPost);
    pgc.cellCmds = parseCommands(dv, c + 8 + (nPre + nPost) * 8, nCell);
  }
  if (pgmOff) {
    for (let i = 0; i < nrPrograms; i++) pgc.programMap.push(dv.getUint8(off + pgmOff + i));
  }
  if (cellOff) {
    for (let i = 0; i < nrCells; i++) {
      const c = off + cellOff + i * 24;
      const b0 = dv.getUint8(c);
      pgc.cells.push({
        blockMode: (b0 >> 6) & 3,
        blockType: (b0 >> 4) & 3,
        seamlessPlay: !!(b0 & 0x08),
        interleaved: !!(b0 & 0x04),
        stcDiscontinuity: !!(b0 & 0x02),
        seamlessAngle: !!(b0 & 0x01),
        stillTime: dv.getUint8(c + 2),
        cmdNr: dv.getUint8(c + 3),
        playbackTime: parseDvdTime(dv.getUint32(c + 4)),
        firstSector: dv.getUint32(c + 8),
        firstIlvuEndSector: dv.getUint32(c + 12),
        lastVobuStartSector: dv.getUint32(c + 16),
        lastSector: dv.getUint32(c + 20),
      });
    }
  }
  if (posOff) {
    for (let i = 0; i < nrCells; i++) {
      const c = off + posOff + i * 4;
      pgc.cellPositions.push({
        vobId: dv.getUint16(c),
        cellId: dv.getUint8(c + 3),
      });
    }
  }
  return pgc;
}

// What has been parsed from one IFO.
interface PgcState {
  pgcs: number;
  parsed: Map<number, PGC>; // by offset: pointers may share a PGC
  budget: IfoBudget;
}

const pgcState = (budget: IfoBudget): PgcState => ({ pgcs: 0, parsed: new Map(), budget });

function sharedPGC(dv: DataView, off: number, state: PgcState) {
  let pgc = state.parsed.get(off);
  if (!pgc) state.parsed.set(off, (pgc = parsePGC(dv, off, state.budget)));
  return pgc;
}

function parsePGCIT(dv: DataView, off: number, state: PgcState) {
  const n = dv.getUint16(off);
  atMost((state.pgcs += n), MAX_PGCS, 'PGCs');
  spend(state.budget, n);
  const srps: PGCSearchPointer[] = [];
  for (let i = 0; i < n; i++) {
    const e = off + 8 + i * 8;
    const entryId = dv.getUint8(e);
    const b1 = dv.getUint8(e + 1);
    srps.push({
      entryId,
      blockMode: (b1 >> 6) & 3,
      blockType: (b1 >> 4) & 3,
      ptlIdMask: dv.getUint16(e + 2),
      pgc: sharedPGC(dv, off + dv.getUint32(e + 4), state),
    });
  }
  return srps;
}

function parsePGCIUT(dv: DataView, off: number, state: PgcState) {
  const n = dv.getUint16(off);
  atMost(n, MAX_LANGUAGE_UNITS, 'language units');
  const lus: LanguageUnit[] = [];
  for (let i = 0; i < n; i++) {
    const e = off + 8 + i * 8;
    lus.push({
      lang: String.fromCharCode(dv.getUint8(e), dv.getUint8(e + 1)),
      exists: dv.getUint8(e + 3),
      pgcit: parsePGCIT(dv, off + dv.getUint32(e + 4), state),
    });
  }
  return lus;
}

function parseCADT(dv: DataView, off: number, budget: IfoBudget) {
  const lastByte = dv.getUint32(off + 4);
  const n = Math.floor((lastByte + 1 - 8) / 12);
  atMost(n, MAX_CELL_ADDRESSES, 'cell addresses');
  within(dv, off, lastByte + 1, 'the cell address table');
  spend(budget, Math.max(0, n));
  const cells: CellAddress[] = [];
  for (let i = 0; i < n; i++) {
    const e = off + 8 + i * 12;
    cells.push({
      vobId: dv.getUint16(e),
      cellId: dv.getUint8(e + 2),
      startSector: dv.getUint32(e + 4),
      lastSector: dv.getUint32(e + 8),
    });
  }
  return cells;
}

function parseVobuAdmap(dv: DataView, off: number) {
  const lastByte = dv.getUint32(off);
  within(dv, off, lastByte + 1, 'the VOBU address map');
  const n = Math.max(0, Math.floor((lastByte + 1 - 4) / 4));
  const sectors = new Uint32Array(n);
  for (let i = 0; i < n; i++) sectors[i] = dv.getUint32(off + 4 + i * 4);
  return sectors;
}

function parseTTSRPT(dv: DataView, off: number) {
  const n = dv.getUint16(off);
  atMost(n, MAX_TITLES, 'titles');
  const titles: Title[] = [];
  for (let i = 0; i < n; i++) {
    const e = off + 8 + i * 12;
    titles.push({
      playbackType: dv.getUint8(e),
      nrAngles: dv.getUint8(e + 1),
      nrPtts: dv.getUint16(e + 2),
      parentalId: dv.getUint16(e + 4),
      vtsN: dv.getUint8(e + 6),
      vtsTtn: dv.getUint8(e + 7),
      vtsSector: dv.getUint32(e + 8),
    });
  }
  return titles;
}

function parsePTTSRPT(dv: DataView, off: number, budget: IfoBudget) {
  const n = dv.getUint16(off);
  atMost(n, MAX_TITLES, 'titles in a title set');
  const lastByte = dv.getUint32(off + 4);
  const offsets: number[] = [];
  for (let i = 0; i < n; i++) offsets.push(dv.getUint32(off + 8 + i * 4));
  const titles: PartOfTitle[][] = [];
  // A title whose offset is past the next one's has no chapters.
  for (let i = 0; i < n; i++) {
    const end = i + 1 < n ? offsets[i + 1] : lastByte + 1;
    const parts = Math.floor((end - offsets[i]) / 4);
    atMost(parts, MAX_PARTS, 'chapters in a title');
    spend(budget, Math.max(0, parts));
    const ptts: PartOfTitle[] = [];
    for (let p = offsets[i]; p + 4 <= end; p += 4) {
      ptts.push({
        pgcN: dv.getUint16(off + p),
        pgN: dv.getUint16(off + p + 2),
      });
    }
    titles.push(ptts);
  }
  return titles;
}

function parseMenuAttrs(dv: DataView, base: number): MenuAttrs {
  const nAudio = dv.getUint8(base + 3);
  const nSubp = dv.getUint8(base + 0x55);
  return {
    video: parseVideoAttr(dv, base),
    audio: nAudio ? [parseAudioAttr(dv, base + 4)] : [],
    subp: nSubp ? [parseSubpAttr(dv, base + 0x56)] : [],
  };
}

// table(sectorField, parser): parse the table at the sector stored in the
// header, or return `empty` when the disc doesn't have that table.
function tableReader(dv: DataView) {
  return <T>(field: number, parser: (dv: DataView, off: number) => T, empty: NoInfer<T>): T => {
    const sector = dv.getUint32(field);
    if (!sector || sector * SECTOR >= dv.byteLength) return empty;
    return parser(dv, sector * SECTOR);
  };
}

export function parseVMG(u8: Uint8Array, budget = ifoBudget()): VMG {
  if (ascii(u8, 0, 12) !== 'DVDVIDEO-VMG') throw new Error('Not a VIDEO_TS.IFO (bad magic)');
  const dv = view(u8);
  const table = tableReader(dv);
  const fpOff = dv.getUint32(0x84);
  const nrTitleSets = dv.getUint16(0x3e);
  atMost(nrTitleSets, MAX_TITLE_SETS, 'title sets');
  const state = pgcState(budget);
  const cadt = (d: DataView, off: number) => parseCADT(d, off, budget);
  return {
    type: 'VMG',
    nrTitleSets,
    providerId: ascii(u8, 0x40, 32).replace(/\0+$/, ''),
    menuVobSector: dv.getUint32(0xc0),
    firstPlayPgc: fpOff ? parsePGC(dv, fpOff, budget) : null,
    titles: table(0xc4, parseTTSRPT, []),
    menuUnits: table(0xc8, (d, off) => parsePGCIUT(d, off, state), []),
    menuCells: table(0xd8, cadt, []),
    menuVobus: table(0xdc, parseVobuAdmap, new Uint32Array(0)),
    menuAttrs: parseMenuAttrs(dv, 0x100),
  };
}

export function parseVTS(u8: Uint8Array, budget = ifoBudget()): VTS {
  if (ascii(u8, 0, 12) !== 'DVDVIDEO-VTS') throw new Error('Not a VTS_xx_0.IFO (bad magic)');
  const dv = view(u8);
  const table = tableReader(dv);
  const nAudio = dv.getUint8(0x203);
  const nSubp = dv.getUint8(0x255);
  const state = pgcState(budget);
  const audio: AudioAttr[] = [];
  const subp: SubpAttr[] = [];
  const cadt = (d: DataView, off: number) => parseCADT(d, off, budget);
  for (let i = 0; i < Math.min(nAudio, 8); i++) audio.push(parseAudioAttr(dv, 0x204 + i * 8));
  for (let i = 0; i < Math.min(nSubp, 32); i++) subp.push(parseSubpAttr(dv, 0x256 + i * 6));
  return {
    type: 'VTS',
    menuVobSector: dv.getUint32(0xc0),
    titleVobSector: dv.getUint32(0xc4),
    ptts: table(0xc8, (d, off) => parsePTTSRPT(d, off, budget), []),
    pgcit: table(0xcc, (d, off) => parsePGCIT(d, off, state), []),
    menuUnits: table(0xd0, (d, off) => parsePGCIUT(d, off, state), []),
    menuCells: table(0xd8, cadt, []),
    menuVobus: table(0xdc, parseVobuAdmap, new Uint32Array(0)),
    titleCells: table(0xe0, cadt, []),
    titleVobus: table(0xe4, parseVobuAdmap, new Uint32Array(0)),
    menuAttrs: parseMenuAttrs(dv, 0x100),
    attrs: { video: parseVideoAttr(dv, 0x200), audio, subp },
  };
}
