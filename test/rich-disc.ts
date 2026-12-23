// Modified by the Internet Archive, 2026-12. See README.md.
// A made-up disc with something for every control: a main menu with three
// buttons, a title of two chapters stored in two VOBs, three audio tracks,
// two subtitle tracks and a two-angle title.

import type { DiscSource, Extras, Mp4 } from '../src/archive.ts';
import { SUBTITLE_MAGIC } from '../src/nav.ts';
import { buildCADT, buildPGC, buildVMG, buildVTS, type PgcSpec } from './helpers.ts';
import { navPack, pesPack, spuUnit, type ButtonSpec } from './vob.ts';

const TEN_SECONDS = 0x00001040;

export const LINK_TOP_PGC = [0x20, 0x01, 0, 0, 0, 0, 0, 0x09];
export const JUMP_TITLE_1 = [0x30, 0x02, 0, 0, 0, 0x01, 0, 0];
export const SET_G1 = [0x71, 0, 0, 0x01, 0, 0x07, 0, 0]; // goes nowhere

// Button 1 is over the subpicture, buttons 2 and 3 are clear of it, so their
// highlight is an outline.
export const BUTTONS: ButtonSpec[] = [
  { x1: 0, x2: 50, y1: 0, y2: 50, up: 1, down: 2, left: 1, right: 1, cmd: JUMP_TITLE_1 },
  { x1: 100, x2: 200, y1: 100, y2: 150, up: 1, down: 3, left: 2, right: 2, cmd: SET_G1 },
  { x1: 300, x2: 400, y1: 100, y2: 150, up: 2, down: 3, left: 3, right: 3, cmd: LINK_TOP_PGC },
];

export interface RichSpec {
  buttons?: ButtonSpec[];
  forcedSelect?: number;
  // the first title's PGC, over the default one
  title?: PgcSpec;
  menuMp4?: boolean; // whether the main menu has an mp4
  titleMp4s?: string[];
  extras?: Partial<Extras> | null;
  menuPost?: string[];
  subtitles?: Uint8Array;
  nav?: Uint8Array | null; // a nav file for the title VOBs
}

// A subtitle sidecar: [stream, ms, unit].
export function sidecar(...units: [number, number, number[]][]) {
  const bytes = [...SUBTITLE_MAGIC].map(c => c.charCodeAt(0));
  for (const [stream, ms, unit] of units) {
    bytes.push(stream, (ms >>> 24) & 0xff, (ms >>> 16) & 0xff, (ms >>> 8) & 0xff, ms & 0xff);
    bytes.push(unit.length >> 8, unit.length & 0xff, ...unit);
  }
  return Uint8Array.from(bytes);
}

export function menuVob(buttons: ButtonSpec[] = BUTTONS, forcedSelect = 0) {
  return [
    navPack({ startPtm: 0, endPtm: 900000, vobId: 1, cellId: 1, buttons, forcedSelect }),
    pesPack(0xbd, spuUnit(), 0x20),
  ];
}

export function stream(packs: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const pack of packs) c.enqueue(pack);
      c.close();
    },
  });
}

// `ifo` with the tables added, each in a sector of its own.
function withTables(ifo: Uint8Array, tables: [field: number, table: Uint8Array][]) {
  const sector = Math.ceil(ifo.length / 2048);
  const u8 = new Uint8Array((sector + tables.length) * 2048);
  u8.set(ifo);
  const dv = new DataView(u8.buffer);
  tables.forEach(([field, table], i) => {
    u8.set(table, (sector + i) * 2048);
    dv.setUint32(field, sector + i);
  });
  return u8;
}

// Audio streams 0-2 and subpicture streams 0-1 on a title's PGC.
function withTracks(pgc: Uint8Array) {
  const dv = new DataView(pgc.buffer);
  [0x8000, 0x8100, 0x8200].forEach((control, n) => dv.setUint16(0x0c + n * 2, control));
  dv.setUint32(0x1c, 0x80000000);
  dv.setUint32(0x20, 0x81010000);
  return pgc;
}

export function ifos({ title = {}, menuPost = ['2001000000000009'] }: RichSpec = {}) {
  // palette entry 3 is white, the rest black
  const palette: [number, number, number][] = Array.from({ length: 16 }, (_, i) =>
    i === 3 ? [235, 128, 128] : [16, 128, 128],
  );
  const menu = buildPGC({ cells: [{ time: TEN_SECONDS }], post: menuPost, palette });
  const vmg = buildVMG({
    firstPlay: buildPGC({ pre: ['3006000000420000'] }),
    titles: [
      { vtsN: 1, vtsTtn: 1 },
      { vtsN: 1, vtsTtn: 2 },
    ],
    menus: [{ entryId: 0x82, bytes: menu }],
  });
  new DataView(vmg.buffer).setUint32(0xc0, 1); // there is a menu VOB
  const first = buildPGC({
    cells: [
      { time: TEN_SECONDS, cellId: 1 },
      { time: TEN_SECONDS, cellId: 2 },
    ],
    programs: [1, 2],
    post: ['3001000000000000'],
    palette,
    ...title,
  });
  // cell 3, a two-angle scene (cells 4 and 5 are its angles), cell 6
  const angles = buildPGC({
    cells: [
      { time: TEN_SECONDS, vobId: 2, cellId: 1 },
      { time: TEN_SECONDS, vobId: 3, cellId: 1, blockMode: 1 },
      { time: TEN_SECONDS, vobId: 4, cellId: 1, blockMode: 3 },
      { time: TEN_SECONDS, vobId: 5, cellId: 1 },
    ],
    post: ['3001000000000000'],
  });
  const vts = buildVTS({
    pgcs: [{ bytes: withTracks(first) }, { bytes: angles }],
    ptts: [
      [
        [1, 1],
        [1, 2],
      ],
      [[2, 1]],
    ],
  });
  const view = new DataView(vts.buffer);
  view.setUint8(0x203, 3);
  // English 5.1, French 2.0, English 2.0 commentary
  const audio = [
    [0x04, 5, 'en', 1],
    [0x04, 1, 'fr', 1],
    [0x04, 1, 'en', 3],
  ] as const;
  audio.forEach(([flags, channels, lang, kind], i) => {
    const off = 0x204 + i * 8;
    view.setUint8(off, flags);
    view.setUint8(off + 1, channels);
    view.setUint8(off + 2, lang.charCodeAt(0));
    view.setUint8(off + 3, lang.charCodeAt(1));
    view.setUint8(off + 5, kind);
  });
  view.setUint8(0x255, 2);
  ['en', 'fr'].forEach((lang, i) => {
    const off = 0x256 + i * 6;
    view.setUint8(off, 1);
    view.setUint8(off + 2, lang.charCodeAt(0));
    view.setUint8(off + 3, lang.charCodeAt(1));
  });
  const cells = [
    { cellId: 1 },
    { cellId: 2 },
    { vobId: 2, cellId: 1 },
    { vobId: 3, cellId: 1 },
    { vobId: 4, cellId: 1 },
    { vobId: 5, cellId: 1 },
  ];
  return new Map([
    ['VIDEO_TS.IFO', withTables(vmg, [[0xd8, buildCADT([{ cellId: 1 }])]])],
    ['VTS_01_0.IFO', withTables(vts, [[0xe0, buildCADT(cells)]])],
  ]);
}

export class RichSource implements DiscSource {
  title = 'A rich disc';
  link = null;
  spec: RichSpec;
  constructor(spec: RichSpec = {}) {
    this.spec = spec;
  }

  async readFile(name: string) {
    return ifos(this.spec).get(name)!;
  }

  async openStream() {
    return stream(menuVob(this.spec.buttons, this.spec.forcedSelect));
  }

  async openNav(base: string) {
    return base.startsWith('VTS_01_') && this.spec.nav ? stream([this.spec.nav]) : null;
  }

  // The first title is split in two VOBs at its second cell.
  async mp4(base: string): Promise<Mp4 | null> {
    const { menuMp4 = true, titleMp4s = ['VTS_01_1', 'VTS_01_2'] } = this.spec;
    if (!(menuMp4 && base === 'VIDEO_TS') && !titleMp4s.includes(base)) return null;
    const duration = base === 'VTS_01_1' ? 10 : 50;
    return { url: URL.createObjectURL(new MediaSource()), duration, derivative: true };
  }

  async extras(): Promise<Extras | null> {
    if (this.spec.extras === null) return null;
    return {
      main: '80',
      audio: new Map([
        ['81', URL.createObjectURL(new MediaSource())],
        ['82', URL.createObjectURL(new MediaSource())],
      ]),
      subsUrl: 'https://example.org/subs.spu.bin',
      ...this.spec.extras,
    };
  }

  async fetch() {
    const { subtitles = sidecar([0x20, 1000, spuUnit()], [0x21, 1000, spuUnit()]) } = this.spec;
    return new Response(subtitles.slice());
  }
}
