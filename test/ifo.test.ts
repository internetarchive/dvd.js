// Modified by the Internet Archive, 2026-12. See README.md.
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { audioStreamId, ifoBudget, parseDvdTime, parseVMG, parseVTS } from '../src/ifo.ts';
import { buildCADT, buildPGC, buildVMG, buildVTS } from './helpers.ts';

test('parseDvdTime reads BCD times at the disc frame rate', () => {
  assert.equal(parseDvdTime(0x00000000), 0);
  assert.equal(parseDvdTime(0x01023040 | 0x05), 3750 + 5 / 25); // PAL 01:02:30.05
  // NTSC counts 30 frames a second, so real time runs 0.1% long
  assert.ok(Math.abs(parseDvdTime(0x001045c0 | 0x15) - (645 + 15 / 30) * 1.001) < 1e-9);
});

test('parseVMG reads the first-play PGC, titles and menus', () => {
  const vmg = parseVMG(
    buildVMG({
      firstPlay: buildPGC({ pre: ['3002000000010000'] }),
      titles: [
        { vtsN: 1, vtsTtn: 1 },
        { vtsN: 1, vtsTtn: 2 },
      ],
      menus: [
        {
          entryId: 0x82,
          bytes: buildPGC({
            cells: [{ time: 0x00000540, first: 0, last: 99 }],
          }),
        },
      ],
    }),
  );
  assert.equal(vmg.nrTitleSets, 1);
  assert.equal(vmg.titles.length, 2);
  assert.deepEqual([vmg.titles[1].vtsN, vmg.titles[1].vtsTtn], [1, 2]);
  assert.equal(vmg.firstPlayPgc!.pre.length, 1);
  assert.equal(vmg.menuUnits[0].lang, 'en');
  assert.equal(vmg.menuUnits[0].pgcit[0].entryId, 0x82);
  assert.equal(vmg.menuUnits[0].pgcit[0].pgc.cells[0].lastSector, 99);
});

test('parseVTS reads title PGCs, cells and chapters', () => {
  const vts = parseVTS(
    buildVTS({
      pgcs: [
        {
          bytes: buildPGC({
            cells: [
              { time: 0x00010040, first: 0, last: 499, cellId: 1 },
              { time: 0x00000240, first: 500, last: 599, cellId: 2, still: 5 },
            ],
          }),
        },
        {
          bytes: buildPGC({
            cells: [{ time: 0x00020040, first: 600, last: 999, vobId: 2, cellId: 1 }],
          }),
        },
      ],
    }),
  );
  assert.equal(vts.pgcit.length, 2);
  assert.deepEqual(vts.ptts, [[{ pgcN: 1, pgN: 1 }], [{ pgcN: 2, pgN: 1 }]]);
  const [a, b] = vts.pgcit[0].pgc.cells;
  assert.equal(a.playbackTime, 60);
  assert.equal(b.firstSector, 500);
  assert.equal(b.stillTime, 5);
  assert.deepEqual(vts.pgcit[1].pgc.cellPositions, [{ vobId: 2, cellId: 1 }]);
});

test('parsers reject files of the wrong kind', () => {
  assert.throws(() => parseVMG(buildVTS({ pgcs: [] })), /VIDEO_TS\.IFO/);
  assert.throws(() => parseVTS(new Uint8Array(4096)), /VTS_xx_0\.IFO/);
});

test('audioStreamId adds the stream number to the base for the format', () => {
  assert.equal(audioStreamId({ format: 'ac3' }, 0x8000), 0x80);
  assert.equal(audioStreamId({ format: 'ac3' }, 0x8300), 0x83);
  assert.equal(audioStreamId({ format: 'lpcm' }, 0x8100), 0xa1);
  assert.equal(audioStreamId({ format: 'mpeg1' }, 0x8000), 0xc0);
  assert.equal(audioStreamId({ format: 'dts' }, 0x8200), 0x8a);
});

// A VTS with one title PGC, and the byte offset of each of its tables.
function oneTitle(pre: string[] = []) {
  const u8 = buildVTS({ pgcs: [{ bytes: buildPGC({ pre }) }] });
  const dv = new DataView(u8.buffer);
  return { u8, dv, ptt: dv.getUint32(0xc8) * 2048, pgcit: dv.getUint32(0xcc) * 2048 };
}

test('a PGC has at most 128 commands, all inside the file', () => {
  const nop = '0000000000000000';
  assert.equal(parseVTS(oneTitle(Array(128).fill(nop)).u8).pgcit[0].pgc.pre.length, 128);
  assert.throws(() => parseVTS(oneTitle(Array(129).fill(nop)).u8), /129 commands/);
  const short = oneTitle([nop]);
  const table = short.pgcit + 16 + 0xec;
  assert.throws(() => parseVTS(short.u8.subarray(0, table + 12)), /command table goes past/);
});

test('the number of PGCs and language units is limited', () => {
  const many = oneTitle();
  many.dv.setUint16(many.pgcit, 10001);
  assert.throws(() => parseVTS(many.u8), /10001 PGCs/);
  const vmg = buildVMG({ menus: [{ bytes: buildPGC() }] });
  const dv = new DataView(vmg.buffer);
  dv.setUint16(dv.getUint32(0xc8) * 2048, 101);
  assert.throws(() => parseVMG(vmg), /101 language units/);
});

test('there are at most 99 title sets', () => {
  assert.equal(parseVMG(buildVMG({ nrTitleSets: 99 })).nrTitleSets, 99);
  assert.throws(() => parseVMG(buildVMG({ nrTitleSets: 100 })), /100 title sets/);
});

test('the chapter table is limited, and out-of-order offsets are tolerated', () => {
  const titles = oneTitle();
  titles.dv.setUint16(titles.ptt, 100);
  assert.throws(() => parseVTS(titles.u8), /100 titles/);
  const parts = oneTitle();
  parts.dv.setUint32(parts.ptt + 4, 12 + 1000 * 4 - 1);
  assert.throws(() => parseVTS(parts.u8), /1000 chapters/);
  const order = buildVTS({ pgcs: [{ bytes: buildPGC() }, { bytes: buildPGC() }] });
  const dv = new DataView(order.buffer);
  dv.setUint32(dv.getUint32(0xc8) * 2048 + 12, 8);
  assert.deepEqual(parseVTS(order).ptts[0], []);
});

test.each([
  [0xd8, 'cell address table'],
  [0xdc, 'VOBU address map'],
])('a table longer than the file is rejected (%s)', (field, name) => {
  const { u8, dv } = oneTitle();
  const sector = 3;
  dv.setUint32(field, sector);
  const table = buildCADT([{ cellId: 1 }]);
  u8.set(table, sector * 2048);
  // the length is at 4 in a cell address table, at 0 in an address map
  dv.setUint32(sector * 2048 + (field === 0xd8 ? 4 : 0), 9000);
  assert.throws(() => parseVTS(u8), new RegExp(name));
});

test('pointers to one PGC share it, and a disc’s PGCs are limited together', () => {
  const nop = '0000000000000000';
  const { u8, dv, pgcit } = oneTitle([nop, nop]);
  dv.setUint16(pgcit, 2);
  dv.setUint32(pgcit + 20, dv.getUint32(pgcit + 12)); // the same PGC again
  const budget = ifoBudget();
  const before = budget.entries;
  const [a, b] = parseVTS(u8, budget).pgcit;
  assert.strictEqual(a.pgc, b.pgc);
  // two commands and one chapter, two search pointers and the PGC itself
  assert.equal(before - budget.entries, 2 + 1 + 2 + 16);
  assert.throws(() => parseVTS(u8, { entries: 20 }), /too many entries/);
});

test('there are at most 99 titles', () => {
  const titles = Array(100).fill({ vtsN: 1, vtsTtn: 1 });
  assert.throws(() => parseVMG(buildVMG({ titles })), /100 titles/);
});

test('cell addresses, chapters and empty PGCs count against the disc’s budget', () => {
  const { u8, dv } = oneTitle();
  u8.set(buildCADT([{ cellId: 1 }, { cellId: 2 }]), 3 * 2048);
  dv.setUint32(0xd8, 3);
  dv.setUint32(0xe0, 3); // the same table, parsed twice
  const budget = ifoBudget();
  const before = budget.entries;
  parseVTS(u8, budget);
  // the PGC, its search pointer, its chapter, and two addresses twice
  assert.equal(before - budget.entries, 16 + 1 + 1 + 4);
  assert.throws(() => parseVTS(u8, { entries: before - budget.entries - 1 }), /too many entries/);
});

test('a chapter table read over and over runs out of budget', () => {
  const u8 = new Uint8Array(2048 + 8 + 99 * 4 + 999 * 4 + 16);
  const dv = new DataView(u8.buffer);
  u8.set([...'DVDVIDEO-VTS'].map(c => c.charCodeAt(0)));
  dv.setUint32(0xc8, 1);
  dv.setUint16(2048, 99);
  const first = 8 + 99 * 4;
  // offsets alternate, so every other title has the same 999 chapters
  for (let i = 0; i < 99; i++) dv.setUint32(2048 + 8 + i * 4, i % 2 ? first + 999 * 4 : first);
  dv.setUint32(2048 + 4, first + 999 * 4 - 1);
  const budget = ifoBudget();
  assert.throws(() => {
    for (let set = 0; set < 99; set++) parseVTS(u8, budget);
  }, /too many entries/);
});
