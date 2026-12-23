// Modified by the Internet Archive, 2026-12. See README.md.
// Builders for minimal IFO images, so the tests need no disc.

export function cmd(hex: string) {
  return Uint8Array.from(hex.match(/../g)!, b => parseInt(b, 16));
}

export interface CellSpec {
  time?: number;
  first?: number;
  last?: number;
  still?: number;
  vobId?: number;
  cellId?: number;
  blockMode?: number;
  cmdNr?: number; // 1-based index into the PGC's cell commands
}

export interface PgcSpec {
  cells?: CellSpec[];
  pre?: string[];
  post?: string[];
  next?: number;
  prev?: number;
  goUp?: number;
  still?: number;
  time?: number;
  cellCmds?: string[];
  programs?: number[]; // the first cell of each program
  palette?: [y: number, cr: number, cb: number][];
}

export interface SrpSpec {
  entryId?: number;
  bytes: Uint8Array;
}

// One PGC as raw bytes. cells: [{ time (BCD u32), first, last, still, vobId, cellId }]
export function buildPGC({
  cells = [],
  pre = [],
  post = [],
  next = 0,
  prev = 0,
  goUp = 0,
  still = 0,
  time = 0,
  cellCmds = [],
  programs = [1],
  palette = [],
}: PgcSpec = {}) {
  const cmdOff = 0xec;
  const cmdLen = 8 + (pre.length + post.length + cellCmds.length) * 8;
  const pgmOff = cmdOff + cmdLen;
  const cellOff = pgmOff + programs.length + (programs.length % 2);
  const posOff = cellOff + cells.length * 24;
  const u8 = new Uint8Array(posOff + cells.length * 4);
  const dv = new DataView(u8.buffer);
  dv.setUint8(2, cells.length ? programs.length : 0);
  dv.setUint8(3, cells.length);
  dv.setUint32(4, time);
  dv.setUint16(0x9c, next);
  dv.setUint16(0x9e, prev);
  dv.setUint16(0xa0, goUp);
  dv.setUint8(0xa3, still);
  palette.forEach((colour, i) => u8.set(colour, 0xa4 + i * 4 + 1));
  dv.setUint16(0xe4, cmdOff);
  dv.setUint16(cmdOff, pre.length);
  dv.setUint16(cmdOff + 2, post.length);
  dv.setUint16(cmdOff + 4, cellCmds.length);
  [...pre, ...post, ...cellCmds].forEach((c, i) => u8.set(cmd(c), cmdOff + 8 + i * 8));
  if (cells.length) {
    dv.setUint16(0xe6, pgmOff);
    dv.setUint16(0xe8, cellOff);
    dv.setUint16(0xea, posOff);
    u8.set(programs, pgmOff);
  }
  cells.forEach((cell, i) => {
    const c = cellOff + i * 24;
    dv.setUint8(c, ((cell.blockMode || 0) << 6) | ((cell.blockMode ? 1 : 0) << 4)); // an angle block
    dv.setUint8(c + 2, cell.still || 0);
    dv.setUint8(c + 3, cell.cmdNr || 0);
    dv.setUint32(c + 4, cell.time || 0);
    dv.setUint32(c + 8, cell.first || 0);
    dv.setUint32(c + 20, cell.last || 0);
    dv.setUint16(posOff + i * 4, cell.vobId || 1);
    dv.setUint8(posOff + i * 4 + 3, cell.cellId || i + 1);
  });
  return u8;
}

function buildPGCIT(pgcs: SrpSpec[]) {
  const head = 8 + pgcs.length * 8;
  const size = head + pgcs.reduce((n, p) => n + p.bytes.length, 0);
  const u8 = new Uint8Array(size);
  const dv = new DataView(u8.buffer);
  dv.setUint16(0, pgcs.length);
  dv.setUint32(4, size - 1);
  let off = head;
  pgcs.forEach((p, i) => {
    dv.setUint8(8 + i * 8, p.entryId || 0);
    dv.setUint32(8 + i * 8 + 4, off);
    u8.set(p.bytes, off);
    off += p.bytes.length;
  });
  return u8;
}

function buildPGCIUT(pgcs: SrpSpec[]) {
  const it = buildPGCIT(pgcs);
  const u8 = new Uint8Array(16 + it.length);
  const dv = new DataView(u8.buffer);
  dv.setUint16(0, 1);
  u8.set([0x65, 0x6e], 8); // "en"
  dv.setUint32(12, 16);
  u8.set(it, 16);
  return u8;
}

type Table = [field: number, bytes: Uint8Array];

// A cell address table: where each cell is stored, in the order given.
export function buildCADT(cells: { vobId?: number; cellId: number }[]) {
  const u8 = new Uint8Array(8 + cells.length * 12);
  const dv = new DataView(u8.buffer);
  dv.setUint32(4, u8.length - 1);
  cells.forEach((cell, i) => {
    const off = 8 + i * 12;
    dv.setUint16(off, cell.vobId || 1);
    dv.setUint8(off + 2, cell.cellId);
    dv.setUint32(off + 4, i * 100);
    dv.setUint32(off + 8, i * 100 + 99);
  });
  return u8;
}

function assemble(magic: string, header: (dv: DataView, u8: Uint8Array) => void, tables: Table[]) {
  const sectors = 1 + tables.length;
  const u8 = new Uint8Array(sectors * 2048 + 2048);
  const dv = new DataView(u8.buffer);
  u8.set([...magic].map(c => c.charCodeAt(0)));
  header(dv, u8);
  tables.forEach(([field, bytes], i) => {
    if (bytes.length > 2048) throw new Error('test table too large');
    dv.setUint32(field, i + 1);
    u8.set(bytes, (i + 1) * 2048);
  });
  return u8;
}

// titles: [{ vtsN, vtsTtn }]; menus: [{ entryId, bytes }]
export function buildVMG({
  firstPlay,
  titles = [],
  menus = [],
  nrTitleSets = 1,
}: {
  firstPlay?: Uint8Array;
  titles?: { vtsN: number; vtsTtn: number }[];
  menus?: SrpSpec[];
  nrTitleSets?: number;
}) {
  const tt = new Uint8Array(8 + titles.length * 12);
  const tdv = new DataView(tt.buffer);
  tdv.setUint16(0, titles.length);
  titles.forEach((t, i) => {
    tdv.setUint8(8 + i * 12 + 1, 1);
    tdv.setUint16(8 + i * 12 + 2, 1);
    tdv.setUint8(8 + i * 12 + 6, t.vtsN);
    tdv.setUint8(8 + i * 12 + 7, t.vtsTtn);
  });
  const tables: Table[] = [[0xc4, tt]];
  if (menus.length) tables.push([0xc8, buildPGCIUT(menus)]);
  return assemble(
    'DVDVIDEO-VMG',
    (dv, u8) => {
      dv.setUint16(0x3e, nrTitleSets);
      if (firstPlay) {
        dv.setUint32(0x84, 0x400);
        u8.set(firstPlay, 0x400);
      }
    },
    tables,
  );
}

// pgcs: title PGCs [{ bytes }]. ptts: the chapters of each title; without it
// there is one title (of one chapter) per PGC.
export function buildVTS({
  pgcs,
  menus = [],
  ptts = pgcs.map((_, i) => [[i + 1, 1]]),
}: {
  pgcs: SrpSpec[];
  menus?: SrpSpec[];
  ptts?: number[][][]; // title -> chapter -> [pgcN, pgN]
}) {
  const ptt = new Uint8Array(8 + ptts.length * 4 + ptts.flat().length * 4);
  const pdv = new DataView(ptt.buffer);
  pdv.setUint16(0, ptts.length);
  pdv.setUint32(4, ptt.length - 1);
  let off = 8 + ptts.length * 4;
  ptts.forEach((parts, i) => {
    pdv.setUint32(8 + i * 4, off);
    for (const [pgcN, pgN] of parts) {
      pdv.setUint16(off, pgcN!);
      pdv.setUint16(off + 2, pgN!);
      off += 4;
    }
  });
  const tables: Table[] = [
    [0xc8, ptt],
    [0xcc, buildPGCIT(pgcs.map((p, i) => ({ entryId: 0x81 + i, ...p })))],
  ];
  if (menus.length) tables.push([0xd0, buildPGCIUT(menus)]);
  return assemble('DVDVIDEO-VTS', () => {}, tables);
}
