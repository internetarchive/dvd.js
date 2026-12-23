// Modified by the Internet Archive, 2026-12. See README.md.
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { MenuScan } from '../src/disc.ts';
import {
  SUBTITLE_MAGIC,
  VobScanner,
  decodeSpu,
  isNavPack,
  isSubpicturePack,
  paletteToRgb,
  parseSubtitles,
} from '../src/nav.ts';

const SECTOR = 2048;

interface ButtonSpec {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  up: number;
  down: number;
  left: number;
  right: number;
  cmd: number[];
}

function navPack({
  startPtm,
  endPtm,
  vobId,
  cellId,
  buttons = [],
}: {
  startPtm: number;
  endPtm: number;
  vobId: number;
  cellId: number;
  buttons?: ButtonSpec[];
}) {
  const u8 = new Uint8Array(SECTOR);
  const dv = new DataView(u8.buffer);
  u8.set([0, 0, 1, 0xba], 0);
  u8.set([0, 0, 1, 0xbb], 14);
  u8.set([0, 0, 1, 0xbf], 0x26);
  u8.set([0, 0, 1, 0xbf], 0x400);
  u8[0x406] = 1;
  const pci = 0x2d;
  dv.setUint32(pci + 12, startPtm);
  dv.setUint32(pci + 16, endPtm);
  const hl = pci + 96;
  dv.setUint16(hl, buttons.length ? 1 : 0);
  dv.setUint8(hl + 14, 1 << 4);
  dv.setUint8(hl + 17, buttons.length);
  dv.setUint32(hl + 22, 0x123400f0);
  buttons.forEach((b, i) => {
    const o = hl + 46 + i * 18;
    dv.setUint32(o, ((1 << 22) | (b.x1 << 12) | b.x2) << 8);
    const y = (b.y1 << 12) | b.y2;
    dv.setUint8(o + 3, y >> 16);
    dv.setUint16(o + 4, y & 0xffff);
    u8.set([b.up, b.down, b.left, b.right], o + 6);
    u8.set(b.cmd, o + 10);
  });
  const dsi = 0x407;
  dv.setUint16(dsi + 24, vobId);
  dv.setUint8(dsi + 27, cellId);
  return u8;
}

function pesPack(streamId: number, payload: number[], substream: number | null = null) {
  const u8 = new Uint8Array(SECTOR);
  u8.set([0, 0, 1, 0xba], 0);
  const body = substream === null ? payload : [substream, ...payload];
  const len = 3 + body.length;
  u8.set([0, 0, 1, streamId, len >> 8, len & 0xff, 0x81, 0x00, 0x00, ...body], 14);
  return u8;
}

// A 4x2 subpicture: top line pixel value 1, bottom line pixel value 2.
function spuUnit() {
  const rle = [0x00, 0x01, 0x00, 0x02]; // "rest of line" in colour 1, then colour 2
  const ctrl = 4 + rle.length;
  const seq = [
    0x00,
    0x00,
    ctrl >> 8,
    ctrl & 0xff, // delay 0, next = self (last sequence)
    0x00, // forced display
    0x03,
    0x32,
    0x10, // palette
    0x04,
    0xff,
    0xf0, // alpha
    0x05,
    0x00,
    0xa0,
    0x0d,
    0x01,
    0x40,
    0x15, // x 10..13, y 20..21
    0x06,
    0x00,
    0x04,
    0x00,
    0x06, // field offsets
    0xff,
  ];
  const size = ctrl + seq.length;
  return [size >> 8, size & 0xff, ctrl >> 8, ctrl & 0xff, ...rle, ...seq];
}

test('VobScanner finds VOBUs, buttons and subpictures across chunk boundaries', () => {
  const button = {
    x1: 100,
    x2: 200,
    y1: 50,
    y2: 90,
    up: 1,
    down: 2,
    left: 1,
    right: 1,
    cmd: [0x30, 2, 0, 0, 0, 1, 0, 0],
  };
  const packs = [
    navPack({
      startPtm: 1000,
      endPtm: 46000,
      vobId: 1,
      cellId: 1,
      buttons: [button],
    }),
    pesPack(0xe0, [1, 2, 3]),
    pesPack(0xbd, spuUnit(), 0x20),
    navPack({ startPtm: 46000, endPtm: 91000, vobId: 1, cellId: 2 }),
    pesPack(0xbd, [0x0b, 0x77], 0x80),
  ];
  const all = new Uint8Array(packs.length * SECTOR);
  packs.forEach((p, i) => all.set(p, i * SECTOR));
  assert.equal(isNavPack(all, 0), true);
  assert.equal(isNavPack(all, SECTOR), false);

  const scanner = new VobScanner();
  for (let off = 0; off < all.length; off += 1000) scanner.push(all.subarray(off, off + 1000));
  assert.equal(scanner.sectors, 5);
  assert.deepEqual(
    scanner.vobus.map(v => [v.sector, v.dsi.cellId, v.hasVideo, v.hasAudio]),
    [
      [0, 1, true, false],
      [3, 2, false, true],
    ],
  );
  const { hli } = scanner.vobus[0].pci;
  assert.equal(hli.buttons.length, 1);
  const b = hli.buttons[0];
  assert.deepEqual([b.x1, b.x2, b.y1, b.y2, b.colorN, b.down], [100, 200, 50, 90, 1, 2]);
  assert.deepEqual([...b.cmd], button.cmd);
  assert.equal(hli.colors[0].select, 0x123400f0);

  const units = scanner.spus.get(0x20);
  assert.equal(units!.length, 1);
  assert.equal(units![0].vobu, 0);
  const spu = decodeSpu(units![0].data);
  assert.deepEqual([spu.x1, spu.x2, spu.y1, spu.y2, spu.forced], [10, 13, 20, 21, true]);
  assert.deepEqual([...spu.pixels!], [1, 1, 1, 1, 2, 2, 2, 2]);
  assert.deepEqual(spu.palette, [0, 1, 2, 3]);
  assert.deepEqual(spu.alpha, [0, 15, 15, 15]);
});

test('the NAV and subpicture packs alone scan to the same buttons and highlights', () => {
  const button = {
    x1: 100,
    x2: 200,
    y1: 50,
    y2: 90,
    up: 1,
    down: 2,
    left: 1,
    right: 1,
    cmd: [0x30, 2, 0, 0, 0, 1, 0, 0],
  };
  const packs = [
    navPack({
      startPtm: 1000,
      endPtm: 46000,
      vobId: 1,
      cellId: 1,
      buttons: [button],
    }),
    pesPack(0xe0, [1, 2, 3]),
    pesPack(0xbd, [0x0b, 0x77], 0x80),
    pesPack(0xbd, spuUnit(), 0x20),
    navPack({ startPtm: 46000, endPtm: 91000, vobId: 1, cellId: 2 }),
    pesPack(0xe0, [4, 5, 6]),
  ];
  assert.deepEqual(
    packs.map(p => isSubpicturePack(p)),
    [false, false, false, true, false, false],
  );
  const scan = (list: Uint8Array[]) => {
    const scanner = new VobScanner();
    for (const p of list) scanner.push(p);
    return {
      vobus: scanner.vobus.map(v => [v.dsi.vobId, v.dsi.cellId, v.pci.startPtm, v.pci.hli.buttons.length]),
      spus: [...scanner.spus].map(([stream, units]) => [stream, units.map(u => [u.vobu, [...u.data]])]),
    };
  };
  assert.deepEqual(scan(packs.filter(p => isNavPack(p) || isSubpicturePack(p))), scan(packs));
});

test('MenuScan picks the buttons by time and the highlight by stream, cell by cell', () => {
  const button = {
    x1: 100,
    x2: 200,
    y1: 50,
    y2: 90,
    up: 1,
    down: 1,
    left: 1,
    right: 1,
    cmd: [0, 0, 0, 0, 0, 0, 0, 0],
  };
  const half = 45000; // 0.5 s VOBUs
  const packs = [
    navPack({ startPtm: 0, endPtm: half, vobId: 1, cellId: 1 }),
    pesPack(0xbd, spuUnit(), 0x20), // a subtitle in cell 1
    navPack({ startPtm: half, endPtm: 2 * half, vobId: 1, cellId: 2 }),
    navPack({
      startPtm: 2 * half,
      endPtm: 3 * half,
      vobId: 1,
      cellId: 2,
      buttons: [button],
    }),
    pesPack(0xbd, spuUnit(), 0x21), // the button picture, on the second stream
    navPack({ startPtm: 3 * half, endPtm: 4 * half, vobId: 1, cellId: 3 }),
  ];
  const scan = new MenuScan();
  for (const p of packs) scan.push(p);
  scan.complete = true;
  assert.deepEqual(scan.cellSpan('1:2'), { start: 0.5, end: 1.5 });
  assert.equal(scan.stateAt('1:2', 0.7), null); // no buttons yet
  // Stream 0x20 has nothing in this cell (its only unit belongs to cell 1).
  assert.equal(scan.stateAt('1:2', 1.2)!.spu, null);
  assert.equal(scan.stateAt('1:2', 1.2, 0x20)!.spu, null);
  const state = scan.stateAt('1:2', 1.2, 0x21);
  assert.equal(state!.hli.buttons.length, 1);
  assert.equal(state!.spu!.width, 4);
  // past the end of the cell it stays on the cell's last VOBU
  assert.equal(scan.stateAt('1:2', 99, 0x21)!.hli.buttons.length, 1);
  assert.equal(scan.stateAt('1:3', 1.7, 0x21), null);
});

test('MenuScan finds no buttons in an interleaved (multi-angle) cell', () => {
  const button = {
    x1: 100,
    x2: 200,
    y1: 50,
    y2: 90,
    up: 1,
    down: 1,
    left: 1,
    right: 1,
    cmd: [0, 0, 0, 0, 0, 0, 0, 0],
  };
  const scan = new MenuScan();
  // two angles, a piece of each in turn
  for (const [vobId, startPtm] of [
    [1, 0],
    [2, 0],
    [1, 45000],
    [2, 45000],
  ] as const) {
    scan.push(
      navPack({
        startPtm,
        endPtm: startPtm + 45000,
        vobId,
        cellId: 1,
        buttons: [button],
      }),
    );
  }
  scan.complete = true;
  assert.equal(scan.stateAt('1:1', 0.2), null);
  assert.equal(scan.stateAt('2:1', 0.7), null);
});

test('paletteToRgb converts video-range YCrCb', () => {
  assert.deepEqual(paletteToRgb({ y: 16, cr: 128, cb: 128 }), [0, 0, 0]);
  assert.deepEqual(paletteToRgb({ y: 235, cr: 128, cb: 128 }), [255, 255, 255]);
});

test('parseSubtitles groups a sidecar file by stream, in time order', () => {
  const unit = (stream: number, ms: number, bytes: number[]) => {
    const head = new Uint8Array(7);
    const dv = new DataView(head.buffer);
    dv.setUint8(0, stream);
    dv.setUint32(1, ms);
    dv.setUint16(5, bytes.length);
    return [...head, ...bytes];
  };
  const file = Uint8Array.from(
    [...SUBTITLE_MAGIC]
      .map(c => c.charCodeAt(0))
      .concat(unit(0x20, 2500, [1, 2, 3]), unit(0x21, 100, [9]), unit(0x20, 1000, [4, 5])),
  );
  const streams = parseSubtitles(file);
  assert.deepEqual([...streams.keys()], [0x20, 0x21]);
  assert.deepEqual(
    streams.get(0x20)!.map(u => [u.time, [...u.data]]),
    [
      [1, [4, 5]],
      [2.5, [1, 2, 3]],
    ],
  );
  assert.deepEqual(
    streams.get(0x21)!.map(u => [u.time, [...u.data]]),
    [[0.1, [9]]],
  );
  assert.throws(() => parseSubtitles(new Uint8Array(16)), /subtitle file/);
});

test('a subpicture that cannot be decoded is no highlight, and is tried once', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const button = { x1: 0, x2: 9, y1: 0, y2: 9, up: 1, down: 1, left: 1, right: 1, cmd: [0, 0, 0, 0, 0, 0, 0, 0] };
  for (const size of [0, 1]) {
    const scan = new MenuScan();
    scan.push(navPack({ startPtm: 0, endPtm: 45000, vobId: 1, cellId: 1, buttons: [button] }));
    scan.push(pesPack(0xbd, [0, size], 0x20));
    assert.equal(scan.stateAt('1:1', 0)!.spu, null);
    assert.equal(scan.stateAt('1:1', 0)!.spu, null);
  }
  assert.equal(warn.mock.calls.length, 2);
});

test('scanners stop retaining when the budget they share runs out', () => {
  const budget = { vobus: 3, spuBytes: 400 };
  const nav = navPack({ startPtm: 0, endPtm: 45000, vobId: 1, cellId: 1 });
  // no highlightsOnly: every unit is kept
  const first = new VobScanner(budget);
  first.push(nav);
  first.push(pesPack(0xbd, spuUnit(), 0x20)); // fits
  first.push(pesPack(0xbd, spuUnit(), 0x20)); // does not
  assert.equal(first.spus.get(0x20)!.length, 1);
  assert.equal(first.full, false);
  const second = new VobScanner(budget);
  for (let i = 0; i < 4; i++) second.push(nav);
  assert.deepEqual([second.vobus.length, second.full], [2, true]);
});

test('a full scan stops reading', async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull: c => c.enqueue(navPack({ startPtm: 0, endPtm: 45000, vobId: 1, cellId: 1 })),
    cancel: () => {
      cancelled = true;
    },
  });
  const scan = new MenuScan({ vobus: 2, spuBytes: 0 });
  await scan.run(stream, Infinity);
  assert.deepEqual([scan.scanner.vobus.length, scan.complete, cancelled], [2, false, true]);
});

test('a unit is retained at its declared size, not with the rest of its pack', () => {
  const scanner = new VobScanner();
  scanner.push(pesPack(0xbd, [0, 2, ...Array<number>(1000).fill(0)], 0x20));
  assert.equal(scanner.spus.get(0x20)![0].data.buffer.byteLength, 2);
});

test('a subtitle file has a limited number of units', () => {
  const file = new Uint8Array(8 + 200001 * 7);
  file.set([...SUBTITLE_MAGIC].map(c => c.charCodeAt(0)));
  assert.throws(() => parseSubtitles(file), /Too many units/);
});

test('a menu scan keeps only the subpictures a highlight can be drawn from', () => {
  const button = { x1: 0, x2: 9, y1: 0, y2: 9, up: 1, down: 1, left: 1, right: 1, cmd: [0, 0, 0, 0, 0, 0, 0, 0] };
  const nav = (cellId: number, buttons: ButtonSpec[] = []) =>
    navPack({ startPtm: 0, endPtm: 45000, vobId: 1, cellId, buttons });
  const unit = () => pesPack(0xbd, spuUnit(), 0x20);
  // room for a few units, many times fewer than the subtitles before the menu
  const budget = { vobus: 1000, spuBytes: 1000 };
  const scan = new MenuScan(budget);
  for (let cell = 1; cell <= 20; cell++) {
    scan.push(nav(cell));
    for (let i = 0; i < 5; i++) scan.push(unit());
  }
  // the buttons come on after the picture they are lit on
  scan.push(nav(21));
  scan.push(unit());
  scan.push(unit());
  scan.push(nav(21, [button]));
  assert.equal(scan.stateAt('1:21', 100)!.spu!.width, 4);
  assert.deepEqual(
    scan.scanner.spus.get(0x20)!.map(u => u.vobu),
    [20],
  );
  // and in a cell with buttons every picture stays
  scan.push(unit());
  assert.equal(scan.scanner.spus.get(0x20)!.length, 2);
});

test('a scan that is not for highlights alone keeps every subpicture', () => {
  const scanner = new VobScanner();
  scanner.push(navPack({ startPtm: 0, endPtm: 45000, vobId: 1, cellId: 1 }));
  scanner.push(pesPack(0xbd, spuUnit(), 0x20));
  scanner.push(pesPack(0xbd, spuUnit(), 0x20));
  scanner.push(navPack({ startPtm: 45000, endPtm: 90000, vobId: 1, cellId: 2 }));
  assert.equal(scanner.spus.get(0x20)!.length, 2);
});

const BUTTON = { x1: 0, x2: 9, y1: 0, y2: 9, up: 1, down: 1, left: 1, right: 1, cmd: [1, 2, 3, 4, 5, 6, 7, 8] };

test('button tables are parsed when asked for, and only the last few are kept', () => {
  const scanner = new VobScanner();
  const packs = Array.from({ length: 20 }, () =>
    navPack({ startPtm: 0, endPtm: 45000, vobId: 1, cellId: 1, buttons: [BUTTON] }),
  );
  for (const pack of packs) scanner.push(pack);
  for (const pack of packs) pack.fill(0); // the scanner has its own copy
  const [first, ...others] = scanner.vobus.map(v => v.pci.hli);
  const buttons = first.buttons;
  assert.strictEqual(first.buttons, buttons);
  assert.deepEqual([...buttons[0].cmd], BUTTON.cmd);
  for (const hli of others) assert.equal(hli.buttons.length, 1);
  assert.notStrictEqual(first.buttons, buttons);
  assert.deepEqual(first.buttons, buttons);
});

test('a menu scan keeps only the last few decoded subpictures', () => {
  const scan = new MenuScan();
  for (let cell = 1; cell <= 6; cell++) {
    scan.push(navPack({ startPtm: 0, endPtm: 45000, vobId: 1, cellId: cell, buttons: [BUTTON] }));
    scan.push(pesPack(0xbd, spuUnit(), 0x20));
  }
  const spu = (cell: number) => scan.stateAt(`1:${cell}`, 100)!.spu;
  const first = spu(1);
  assert.strictEqual(spu(1), first);
  for (let cell = 2; cell <= 6; cell++) spu(cell);
  assert.notStrictEqual(spu(1), first);
  assert.deepEqual(spu(1), first);
});

// The first and second half of a unit that takes two packs.
function splitUnit() {
  const unit = spuUnit();
  return [pesPack(0xbd, unit.slice(0, 10), 0x20), pesPack(0xbd, unit.slice(10), 0x20)];
}

test('a unit split over packs is put together', () => {
  const scanner = new VobScanner();
  for (const pack of splitUnit()) scanner.push(pack);
  assert.deepEqual([...scanner.spus.get(0x20)![0].data], spuUnit());
});

test('a finished scan drops the units and sectors it has only part of', async () => {
  const [head, tail] = splitUnit();
  const scan = new MenuScan();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(head);
      c.enqueue(tail.slice(0, 100));
      c.close();
    },
  });
  await scan.run(stream, Infinity);
  scan.push(tail);
  assert.equal(scan.scanner.sectors, 2);
  // the second half finds nothing to complete
  assert.ok(!scan.scanner.spus.get(0x20)?.some(u => u.data.length === spuUnit().length));
});

test('every unit costs its holder more than its bytes', () => {
  const budget = { vobus: Infinity, spuBytes: 1024 };
  const scanner = new VobScanner(budget);
  for (let i = 0; i < 20; i++) scanner.push(pesPack(0xbd, [0, 2], 0x20));
  assert.equal(scanner.spus.get(0x20)!.length, 3);
});
