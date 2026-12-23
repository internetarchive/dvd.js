// Modified by the Internet Archive, 2026-12. See README.md.
// MPEG program-stream helpers for DVD VOBs: NAV packs (PCI/DSI), subpicture
// (SPU) packet reassembly and RLE decoding. Only the menu VOBs are scanned in
// the browser; they carry the button tables and highlight overlays.

import { SECTOR, type PaletteEntry } from './ifo.ts';

export interface Button {
  colorN: number;
  x1: number;
  x2: number;
  autoAction: number;
  y1: number;
  y2: number;
  up: number;
  down: number;
  left: number;
  right: number;
  cmd: Uint8Array;
}

export interface ButtonColors {
  select: number;
  action: number;
}

export interface HighlightInfo {
  status: number;
  startPtm: number;
  endPtm: number;
  selEndPtm: number;
  groups: number;
  btnOffset: number;
  btnNs: number;
  numberedBtnNs: number;
  forcedSelect: number;
  forcedAction: number;
  colors: ButtonColors[];
  buttons: Button[];
}

export interface NavPack {
  pci: {
    lbn: number;
    uopCtl: number;
    startPtm: number;
    endPtm: number;
    seqEndPtm: number;
    hli: HighlightInfo;
  };
  dsi: {
    lbn: number;
    vobuEnd: number;
    vobId: number;
    cellId: number;
    nextVobu: number | null;
  };
}

export interface Vobu extends NavPack {
  sector: number;
  hasVideo: boolean;
  hasAudio: boolean;
  audio: number[];
}

export interface SpuUnit {
  pts: number | null;
  data: Uint8Array;
  vobu: number;
}

interface PartialSpu {
  pts: number | null;
  data: Uint8Array; // as long as the unit says it is
  have: number; // payload bytes seen
  vobu: number;
}

export interface Spu {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  palette: number[];
  alpha: number[];
  forced: boolean;
  startDelay: number;
  stopDelay: number | null;
  pixels: Uint8Array | null;
  width: number;
  height: number;
}

export interface SubtitleUnit {
  time: number;
  data: Uint8Array;
}

const PCI = 0x2d; // PCI payload offset inside a NAV pack
const DSI = 0x407; // DSI payload offset inside a NAV pack
const SRI_NONE = 0x3fffffff;

function isStartCode(u8: Uint8Array, off: number, id: number) {
  return u8[off] === 0 && u8[off + 1] === 0 && u8[off + 2] === 1 && u8[off + 3] === id;
}

export function isNavPack(u8: Uint8Array, off = 0) {
  return (
    isStartCode(u8, off, 0xba) &&
    isStartCode(u8, off + 14, 0xbb) &&
    isStartCode(u8, off + 0x26, 0xbf) &&
    u8[off + 0x2c] === 0x00 &&
    isStartCode(u8, off + 0x400, 0xbf) &&
    u8[off + 0x406] === 0x01
  );
}

// A pack of private stream 1 that carries a subpicture stream.
export function isSubpicturePack(u8: Uint8Array, off = 0) {
  if (!isStartCode(u8, off, 0xba)) return false;
  const p = off + 14 + (u8[off + 13] & 7);
  if (!isStartCode(u8, p, 0xbd)) return false;
  const stream = u8[p + 9 + u8[p + 8]];
  return stream >= 0x20 && stream <= 0x3f;
}

// `make`'s values for the last `size` keys asked for.
function recent<K, V>(size: number, make: (key: K) => V) {
  const kept = new Map<K, V>(); // least recently asked for first
  return (key: K) => {
    let value = kept.get(key);
    if (value !== undefined) kept.delete(key);
    else {
      value = make(key);
      if (kept.size >= size) kept.delete(kept.keys().next().value!);
    }
    kept.set(key, value);
    return value;
  };
}

const BUTTON_BYTES = 18;
const BUTTON_TABLES_KEPT = 8;

function parseButtons(table: Uint8Array) {
  const dv = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const buttons: Button[] = [];
  for (let b = 0; b + BUTTON_BYTES <= table.length; b += BUTTON_BYTES) {
    const x = dv.getUint32(b) >>> 8; // 24 bits: coln(2) x1(10) zero(2) x2(10)
    const y = dv.getUint32(b + 3) >>> 8; // 24 bits: auto(2) y1(10) zero(2) y2(10)
    buttons.push({
      colorN: (x >> 22) & 3,
      x1: (x >> 12) & 0x3ff,
      x2: x & 0x3ff,
      autoAction: (y >> 22) & 3,
      y1: (y >> 12) & 0x3ff,
      y2: y & 0x3ff,
      up: dv.getUint8(b + 6) & 0x3f,
      down: dv.getUint8(b + 7) & 0x3f,
      left: dv.getUint8(b + 8) & 0x3f,
      right: dv.getUint8(b + 9) & 0x3f,
      cmd: table.slice(b + 10, b + BUTTON_BYTES),
    });
  }
  return buttons;
}

const buttonsOf = recent(BUTTON_TABLES_KEPT, parseButtons);

// A scan holds the highlight information of many VOBUs, so each keeps its
// button table as the disc's bytes: `buttons` parses it when asked.
class Highlight implements HighlightInfo {
  declare status: number;
  declare startPtm: number;
  declare endPtm: number;
  declare selEndPtm: number;
  declare groups: number;
  declare btnOffset: number;
  declare btnNs: number;
  declare numberedBtnNs: number;
  declare forcedSelect: number;
  declare forcedAction: number;
  declare colors: ButtonColors[];
  private table: Uint8Array;

  constructor(fields: Omit<HighlightInfo, 'buttons'>, table: Uint8Array) {
    Object.assign(this, fields);
    this.table = table;
  }

  get buttons() {
    return buttonsOf(this.table);
  }
}

// Parse one 2048-byte NAV pack. Returns null if `off` isn't a NAV pack.
export function parseNavPack(u8: Uint8Array, off = 0): NavPack | null {
  if (!isNavPack(u8, off)) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset + off, SECTOR);
  const hl = PCI + 96;
  const groups = (dv.getUint8(hl + 14) >> 4) & 3;
  const btnNs = dv.getUint8(hl + 17);
  const colors: ButtonColors[] = [];
  for (let i = 0; i < 3; i++) {
    colors.push({
      select: dv.getUint32(hl + 22 + i * 8),
      action: dv.getUint32(hl + 26 + i * 8),
    });
  }
  const sri = (field: number) => {
    const v = dv.getUint32(DSI + field) & SRI_NONE;
    return v === SRI_NONE ? null : v;
  };
  return {
    pci: {
      lbn: dv.getUint32(PCI),
      uopCtl: dv.getUint32(PCI + 8),
      startPtm: dv.getUint32(PCI + 12),
      endPtm: dv.getUint32(PCI + 16),
      seqEndPtm: dv.getUint32(PCI + 20),
      hli: new Highlight(
        {
          status: dv.getUint16(hl) & 3,
          startPtm: dv.getUint32(hl + 2),
          endPtm: dv.getUint32(hl + 6),
          selEndPtm: dv.getUint32(hl + 10),
          groups,
          btnOffset: dv.getUint8(hl + 16),
          btnNs,
          numberedBtnNs: dv.getUint8(hl + 18),
          forcedSelect: dv.getUint8(hl + 20) & 0x3f,
          forcedAction: dv.getUint8(hl + 21) & 0x3f,
          colors,
        },
        // a copy, which doesn't hold on to `u8`
        new Uint8Array(u8.subarray(off + hl + 46, off + hl + 46 + Math.min(btnNs, 36) * BUTTON_BYTES)),
      ),
    },
    dsi: {
      lbn: dv.getUint32(DSI + 4),
      vobuEnd: dv.getUint32(DSI + 8),
      vobId: dv.getUint16(DSI + 24),
      cellId: dv.getUint8(DSI + 27),
      nextVobu: sri(234 + 4 + 76),
    },
  };
}

function parsePts(u8: Uint8Array, off: number) {
  return (
    ((u8[off] >> 1) & 7) * 0x40000000 +
    ((u8[off + 1] << 22) | ((u8[off + 2] >> 1) << 15) | (u8[off + 3] << 7) | (u8[off + 4] >> 1))
  );
}

// What scanners may still retain between them.
export interface ScanBudget {
  vobus: number;
  spuBytes: number;
}

// Counted per unit on top of its bytes: about what the objects holding it take.
const SPU_OVERHEAD = 256;

// Incremental VOB scanner: push() bytes as they arrive (any chunk size). It
// keeps only what the player needs: the VOBUs (NAV packs) in file order and
// the reassembled subpicture units of each SPU stream. With `highlightsOnly`,
// it keeps the units a button highlight can be drawn from: in a cell that has
// no buttons so far, that is each stream's latest.
export class VobScanner {
  vobus: Vobu[];
  spus: Map<number, SpuUnit[]>;
  sectors: number;
  full: boolean; // the budget has no room for another VOBU
  private budget: ScanBudget;
  private partial: Map<number, PartialSpu>;
  private carry: Uint8Array | null;
  private highlightsOnly: boolean;
  private cellStart = 0; // index of the first VOBU of the cell being read
  private cellHasButtons = false;

  constructor(
    budget: ScanBudget = { vobus: Infinity, spuBytes: Infinity },
    { highlightsOnly = false }: { highlightsOnly?: boolean } = {},
  ) {
    this.budget = budget;
    this.highlightsOnly = highlightsOnly;
    this.full = false;
    this.vobus = [];
    this.spus = new Map(); // stream -> [{ pts, data, vobu }]
    this.sectors = 0; // sectors consumed so far
    this.partial = new Map(); // stream -> { pts, data, have, vobu }
    this.carry = null; // bytes of an incomplete sector
  }

  push(chunk: Uint8Array) {
    if (this.full) return;
    let u8 = chunk;
    if (this.carry) {
      u8 = new Uint8Array(this.carry.length + chunk.length);
      u8.set(this.carry);
      u8.set(chunk, this.carry.length);
      this.carry = null;
    }
    let off = 0;
    for (; off + SECTOR <= u8.length && !this.full; off += SECTOR) this.pack(u8, off);
    if (off < u8.length) this.carry = u8.slice(off);
  }

  // No more bytes are coming: drop what was waiting for them.
  end() {
    this.partial.clear();
    this.carry = null;
  }

  private pack(u8: Uint8Array, off: number) {
    const sector = this.sectors++;
    if (!isStartCode(u8, off, 0xba)) return;
    const nav = parseNavPack(u8, off);
    if (nav) {
      if (this.budget.vobus <= 0) {
        this.full = true;
        return;
      }
      this.budget.vobus--;
      this.enterCell(nav);
      this.vobus.push({
        sector,
        hasVideo: false,
        hasAudio: false,
        audio: [],
        ...nav,
      });
      return;
    }
    const vobu = this.vobus[this.vobus.length - 1];
    let p = off + 14 + (u8[off + 13] & 7);
    if (u8[p] !== 0 || u8[p + 1] !== 0 || u8[p + 2] !== 1) return;
    const id = u8[p + 3];
    if (vobu && id >= 0xe0 && id <= 0xef) vobu.hasVideo = true;
    const heard = (stream: number) => {
      vobu!.hasAudio = true;
      if (!vobu!.audio.includes(stream)) vobu!.audio.push(stream);
    };
    if (vobu && id >= 0xc0 && id <= 0xdf) heard(id); // MPEG audio
    if (id !== 0xbd) return;
    const end = Math.min(p + 6 + ((u8[p + 4] << 8) | u8[p + 5]), off + SECTOR);
    const pts = u8[p + 7] & 0x80 ? parsePts(u8, p + 9) : null;
    p += 9 + u8[p + 8];
    const stream = u8[p++];
    if (vobu && stream >= 0x80 && stream <= 0xa7) heard(stream); // AC-3, DTS, LPCM
    if (stream < 0x20 || stream > 0x3f || end <= p) return;
    let cur = this.partial.get(stream);
    if (!cur) {
      if (end - p < 2) return;
      cur = {
        pts,
        data: new Uint8Array((u8[p] << 8) | u8[p + 1]),
        have: 0,
        vobu: this.vobus.length - 1,
      };
      this.partial.set(stream, cur);
    }
    cur.data.set(u8.subarray(p, Math.min(end, p + cur.data.length - cur.have)), cur.have);
    cur.have += end - p;
    if (cur.have < cur.data.length) return;
    this.partial.delete(stream);
    if (this.highlightsOnly && !this.cellHasButtons) this.release(stream, this.cellStart);
    const cost = cur.data.length + SPU_OVERHEAD;
    if (cost > this.budget.spuBytes) return;
    this.budget.spuBytes -= cost;
    if (!this.spus.has(stream)) this.spus.set(stream, []);
    this.spus.get(stream)!.push({ pts: cur.pts, data: cur.data, vobu: cur.vobu });
  }

  // Follows which cell the VOBUs are in. A cell left without buttons has no
  // highlights, so its subpictures can go.
  private enterCell({ pci, dsi }: NavPack) {
    const prev = this.vobus[this.vobus.length - 1];
    if (!prev || prev.dsi.vobId !== dsi.vobId || prev.dsi.cellId !== dsi.cellId) {
      if (this.highlightsOnly && !this.cellHasButtons) {
        for (const stream of this.spus.keys()) this.release(stream, this.cellStart);
      }
      this.cellStart = this.vobus.length;
      this.cellHasButtons = false;
    }
    if (pci.hli.status && pci.hli.btnNs) this.cellHasButtons = true;
  }

  // Drop a stream's units from VOBU `from` on, and give back their budget.
  private release(stream: number, from: number) {
    const units = this.spus.get(stream);
    while (units?.length && units[units.length - 1].vobu >= from) {
      this.budget.spuBytes += units.pop()!.data.length + SPU_OVERHEAD;
    }
  }
}

export function scanVob(u8: Uint8Array) {
  const scanner = new VobScanner();
  scanner.push(u8);
  scanner.end();
  return scanner;
}

// Decode one subpicture unit into a 2-bit pixel map plus its display controls.
export function decodeSpu(data: Uint8Array): Spu {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const size = dv.getUint16(0);
  let seq = dv.getUint16(2);
  const spu: Spu = {
    x1: 0,
    x2: 0,
    y1: 0,
    y2: 0,
    palette: [0, 0, 0, 0], // palette index for pixel values 0..3
    alpha: [0, 0, 0, 0], // 0..15 for pixel values 0..3
    forced: false,
    startDelay: 0, // 90kHz ticks after the unit's PTS
    stopDelay: null,
    pixels: null,
    width: 0,
    height: 0,
  };
  let top = 0;
  let bottom = 0;
  let first = true;
  for (let guard = 0; guard < 64 && seq + 4 <= size; guard++) {
    const delay = dv.getUint16(seq) * 1024;
    const next = dv.getUint16(seq + 2);
    let p = seq + 4;
    let done = false;
    while (!done && p < size) {
      const cmd = data[p++];
      switch (cmd) {
        case 0x00:
          if (first) spu.forced = true;
          break;
        case 0x01:
          if (first) spu.startDelay = delay;
          break;
        case 0x02:
          spu.stopDelay = delay;
          break;
        case 0x03:
          if (first) {
            const v = dv.getUint16(p);
            for (let i = 0; i < 4; i++) spu.palette[i] = (v >> (4 * i)) & 0xf;
          }
          p += 2;
          break;
        case 0x04:
          if (first) {
            const v = dv.getUint16(p);
            for (let i = 0; i < 4; i++) spu.alpha[i] = (v >> (4 * i)) & 0xf;
          }
          p += 2;
          break;
        case 0x05:
          spu.x1 = (data[p] << 4) | (data[p + 1] >> 4);
          spu.x2 = ((data[p + 1] & 0xf) << 8) | data[p + 2];
          spu.y1 = (data[p + 3] << 4) | (data[p + 4] >> 4);
          spu.y2 = ((data[p + 4] & 0xf) << 8) | data[p + 5];
          p += 6;
          break;
        case 0x06:
          top = dv.getUint16(p);
          bottom = dv.getUint16(p + 2);
          p += 4;
          break;
        case 0x07:
          p += dv.getUint16(p);
          break;
        default: // 0xff or unknown: end of this sequence
          done = true;
      }
    }
    first = false;
    if (next === seq) break;
    seq = next;
  }
  spu.width = spu.x2 - spu.x1 + 1;
  spu.height = spu.y2 - spu.y1 + 1;
  if (spu.width <= 0 || spu.height <= 0 || spu.width > 720 || spu.height > 576 || !top) return spu;

  const pixels = new Uint8Array(spu.width * spu.height);
  const end = dv.getUint16(2);
  const decodeField = (offset: number, startLine: number) => {
    let nib = offset * 2;
    const read = () => {
      const byte = data[nib >> 1];
      const v = nib & 1 ? byte & 0xf : byte >> 4;
      nib++;
      return v;
    };
    for (let y = startLine; y < spu.height && nib >> 1 < end; y += 2) {
      let x = 0;
      while (x < spu.width && nib >> 1 < end) {
        let code = read();
        if (code < 0x4) {
          code = (code << 4) | read();
          if (code < 0x10) {
            code = (code << 4) | read();
            if (code < 0x40) code = (code << 4) | read();
          }
        }
        let run = code >> 2;
        if (run === 0 || x + run > spu.width) run = spu.width - x;
        pixels.fill(code & 3, y * spu.width + x, y * spu.width + x + run);
        x += run;
      }
      if (nib & 1) nib++;
    }
  };
  decodeField(top, 0);
  decodeField(bottom, 1);
  spu.pixels = pixels;
  return spu;
}

const SPUS_KEPT = 4; // a decoded one is up to 415 KB

// decodeSpu for a caller that asks again every frame: the last few results are
// kept. null: the unit can't be decoded.
export function spuDecoder(what: string) {
  return recent(SPUS_KEPT, (data: Uint8Array) => {
    try {
      return decodeSpu(data);
    } catch (err) {
      console.warn(`dvd.js: bad ${what}:`, err);
      return null;
    }
  });
}

// Subtitle sidecar made by tools/make-derivatives.mjs: the subpicture units
// of one title VOB, timed against its mp4. "DVDJSSP1", then for each unit:
// stream id (u8), start in ms (u32), length (u16), the unit.
export const SUBTITLE_MAGIC = 'DVDJSSP1';

const MAX_SUBTITLE_UNITS = 200000; // far more than one VOB's streams hold

export function parseSubtitles(u8: Uint8Array) {
  if (String.fromCharCode(...u8.subarray(0, 8)) !== SUBTITLE_MAGIC) throw new Error('Not a dvd.js subtitle file');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const streams = new Map<number, SubtitleUnit[]>(); // stream id -> [{ time, data }], by time
  let units = 0;
  for (let p = 8; p + 7 <= u8.length;) {
    if (++units > MAX_SUBTITLE_UNITS) throw new Error('Too many units in a dvd.js subtitle file');
    const stream = dv.getUint8(p);
    const time = dv.getUint32(p + 1) / 1000;
    const length = dv.getUint16(p + 5);
    if (!streams.has(stream)) streams.set(stream, []);
    streams.get(stream)!.push({ time, data: u8.subarray(p + 7, p + 7 + length) });
    p += 7 + length;
  }
  for (const units of streams.values()) units.sort((a, b) => a.time - b.time);
  return streams;
}

// PGC palette entry (Y, Cr, Cb) -> [r, g, b]
export function paletteToRgb({ y, cr, cb }: PaletteEntry): [number, number, number] {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const yy = 1.164 * (y - 16);
  return [
    clamp(yy + 1.596 * (cr - 128)),
    clamp(yy - 0.813 * (cr - 128) - 0.391 * (cb - 128)),
    clamp(yy + 2.018 * (cb - 128)),
  ];
}
