// Modified by the Internet Archive, 2026-12. See README.md.
// The VM's command set and links, each run as a disc would run it.
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { parseVMG, parseVTS } from '../src/ifo.ts';
import { Domain, DvdVM, type Step } from '../src/vm.ts';
import { buildPGC, buildVMG, buildVTS, cmd, type PgcSpec } from './helpers.ts';

const cell = (cellId: number) => ({ time: 0x00001040, cellId });
const pgc = (spec: PgcSpec = {}) => buildPGC({ cells: [cell(1)], ...spec });

// Title 1 is PGC 1 (three chapters over four cells) then PGC 2; title 2 is
// PGC 3. The main menu has a title menu, a second menu PGC and a root menu in
// the title set.
function disc() {
  const vmg = parseVMG(
    buildVMG({
      firstPlay: buildPGC({ pre: ['3006000000420000'] }),
      titles: [
        { vtsN: 1, vtsTtn: 1 },
        { vtsN: 1, vtsTtn: 2 },
      ],
      menus: [
        { entryId: 0x82, bytes: pgc() },
        { entryId: 0, bytes: pgc() },
      ],
    }),
  );
  const vts = parseVTS(
    buildVTS({
      pgcs: [
        {
          bytes: buildPGC({
            cells: [cell(1), cell(2), cell(3), cell(4)],
            programs: [1, 2, 4],
            next: 2,
            goUp: 3,
          }),
        },
        { bytes: pgc({ prev: 1 }) },
        { bytes: pgc() },
      ],
      ptts: [
        [
          [1, 1],
          [1, 2],
          [1, 3],
          [2, 1],
        ],
        [[3, 1]],
      ],
      menus: [{ entryId: 0x83, bytes: pgc() }],
    }),
  );
  return { vmg, vts: { 1: vts } };
}

const where = (s: Step | null) => (s?.type === 'cell' ? `${s.domain} ${s.pgcN}/${s.cellN}` : (s?.type ?? null));

// A VM playing title 1 from its start.
function inTitle(d = disc()) {
  const vm = new DvdVM(d);
  vm.start();
  vm.jumpTitle(1);
  return vm;
}

const run = (vm: DvdVM, ...cmds: string[]) => vm.evalCommands(cmds.map(cmd));
const word = (n: number) => n.toString(16).padStart(4, '0');
const setG2 = (value: number) => `71000002${word(value)}0000`;

test.each([
  ['=', 1, 10, 3, 3],
  ['+=', 3, 10, 3, 13],
  ['-=', 4, 10, 3, 7],
  ['-= stops at 0', 4, 3, 10, 0],
  ['+= stops at 65535', 3, 0xfff0, 0x100, 0xffff],
  ['*=', 5, 10, 3, 30],
  ['*= stops at 65535', 5, 0x1000, 0x100, 0xffff],
  ['/=', 6, 10, 3, 3],
  ['/= 0 changes nothing', 6, 10, 0, 10],
  ['%=', 7, 10, 3, 1],
  ['%= 0 changes nothing', 7, 10, 0, 10],
  ['&=', 9, 0b1100, 0b1010, 0b1000],
  ['|=', 10, 0b1100, 0b1010, 0b1110],
  ['^=', 11, 0b1100, 0b1010, 0b0110],
])('register arithmetic: g2 %s', (_name, op, start, data, expected) => {
  const vm = new DvdVM(disc());
  vm.gprm[2] = start;
  run(vm, `7${op.toString(16)}000002${word(data)}0000`);
  assert.equal(vm.gprm[2], expected);
});

test('random picks from 1 to the given number', () => {
  const vm = new DvdVM(disc());
  vi.spyOn(Math, 'random').mockReturnValue(0.999);
  run(vm, '7800000200060000');
  assert.equal(vm.gprm[2], 6);
});

test('a set can take its value from a register, and swap two registers', () => {
  const vm = new DvdVM(disc());
  run(vm, setG2(7), '6100000300020000'); // g3 = g2
  assert.equal(vm.gprm[3], 7);
  vm.gprm[4] = 1;
  vm.gprm[5] = 2;
  run(vm, '6200000400050000'); // swap g4 and g5
  assert.deepEqual([vm.gprm[4], vm.gprm[5]], [2, 1]);
});

// "if g2 <op> 5 goto 3", over a command that sets g1 and one that does nothing
test.each([
  ['&', 1, 4, true],
  ['&', 1, 2, false],
  ['==', 2, 5, true],
  ['!=', 3, 5, false],
  ['>=', 4, 5, true],
  ['>', 5, 5, false],
  ['<=', 6, 5, true],
  ['<', 7, 4, true],
])('comparison %s (%d) with g2 = %d is %s', (_name, op, value, holds) => {
  const vm = new DvdVM(disc());
  vm.gprm[2] = value;
  run(vm, `00${(0x80 | (op << 4) | 1).toString(16)}000200050003`, '7100000100010000', '0000000000000000');
  assert.equal(vm.gprm[1], holds ? 0 : 1);
});

test('break ends a command list', () => {
  const vm = new DvdVM(disc());
  assert.equal(run(vm, '0002000000000000', '3002000000010000'), null);
});

test('SetSTN chooses the audio, subtitle and angle, from values or registers', () => {
  const vm = new DvdVM(disc());
  assert.equal(vm.audioTrack, 15);
  assert.equal(vm.subtitleTrack, null);
  run(vm, '51000081c2830000');
  assert.deepEqual([vm.audioTrack, vm.subtitleTrack, vm.angle], [1, 2, 3]);
  // only the registers whose flag is set change
  run(vm, '5100000005000000');
  assert.deepEqual([vm.audioTrack, vm.subtitleTrack, vm.angle], [1, 2, 3]);
  vm.gprm[4] = 5;
  run(vm, '4100008400000000'); // audio = g4
  assert.equal(vm.audioTrack, 5);
  // switching subtitles off keeps the stream the disc chose
  vm.subtitleTrack = null;
  assert.deepEqual([vm.subtitleTrack, vm.subtitleStream], [null, 2]);
});

test('the other system registers: highlight button, timer and counter mode', () => {
  const vm = new DvdVM(disc());
  run(vm, '5600000008000000');
  assert.equal(vm.highlightedButton, 2);
  run(vm, '5200003c00070000');
  assert.deepEqual([vm.sprm[9], vm.sprm[10]], [60, 7]);
  run(vm, '5300000900040000');
  assert.equal(vm.gprm[4], 9);
});

test('the set-and-link command forms', () => {
  const vm = inTitle();
  vm.jumpCell(2);
  // g1 = 5, then LinkTopC if g1 == 5
  assert.deepEqual(run(vm, '91a1000500050001'), { command: 'LinkTopC', data1: 0, data2: 0, data3: 0 });
  // if g1 == 6 (it isn't): neither the set nor the link
  assert.equal(run(vm, 'b1a1000900060001'), null);
  assert.equal(vm.gprm[1], 5);
  assert.equal(run(vm, 'b1a1000900050001')!.command, 'LinkTopC');
  assert.equal(vm.gprm[1], 9);
  // the last form links even when the condition that guards the set fails
  assert.equal(run(vm, 'd1a1000200640001')!.command, 'LinkTopC');
  assert.equal(vm.gprm[1], 9);
});

// A button press in title 1, chapter 2 (cell 2).
test.each([
  ['LinkTopC', '2001000000000001', 'VTS 1/2'],
  ['LinkNextC', '2001000000000002', 'VTS 1/3'],
  ['LinkPrevC', '2001000000000003', 'VTS 1/1'],
  ['LinkTopPG', '2001000000000005', 'VTS 1/2'],
  ['LinkNextPG', '2001000000000006', 'VTS 1/4'],
  ['LinkPrevPG', '2001000000000007', 'VTS 1/1'],
  ['LinkTopPGC', '2001000000000009', 'VTS 1/1'],
  ['LinkNextPGC', '200100000000000a', 'VTS 2/1'],
  ['LinkGoUpPGC', '200100000000000c', 'VTS 3/1'],
  ['LinkTailPGC (no post commands: the next PGC)', '200100000000000d', 'VTS 2/1'],
  ['LinkPrevPGC (none: the disc stops)', '200100000000000b', 'stop'],
  ['LinkPGCN 3', '2004000000000003', 'VTS 3/1'],
  ['LinkPTTN 3', '2005000000000003', 'VTS 1/4'],
  ['LinkPGN 3', '2006000000000003', 'VTS 1/4'],
  ['LinkCN 3', '2007000000000003', 'VTS 1/3'],
  ['JumpVTS_TT 2', '3003000000020000', 'VTS 3/1'],
  ['JumpVTS_PTT title 1 chapter 3', '3005000300010000', 'VTS 1/4'],
  ['JumpTT 2', '3002000000020000', 'VTS 3/1'],
  ['Exit', '3001000000000000', 'stop'],
  ['JumpSS first play', '3006000000000000', 'VMGM 1/1'],
  ['JumpSS root menu of title set 1', '3006000101830000', 'VTSM 1/1'],
  ['JumpSS main menu PGC 2', '3006000200c00000', 'VMGM 2/1'],
])('%s', (_name, hex, expected) => {
  const vm = inTitle();
  vm.jumpCell(2);
  assert.equal(where(vm.activateButton(cmd(hex))), expected);
});

test.each([
  ['the first-play PGC', '3008000002000000', 'VMGM 1/1'],
  ['the title menu', '3008000002420000', 'VMGM 1/1'],
  ['the root menu', '3008000002830000', 'VTSM 1/1'],
  ['a main menu PGC', '3008000202c00000', 'VMGM 2/1'],
])('CallSS to %s saves where to resume', (_name, hex, expected) => {
  const vm = inTitle();
  vm.highlightedButton = 3;
  assert.equal(where(vm.activateButton(cmd(hex))), expected);
  vm.highlightedButton = 1;
  assert.equal(where(vm.resume()), 'VTS 1/2'); // the resume cell it names
  assert.equal(vm.highlightedButton, 3);
});

test('LinkRSM with nothing to resume stops the disc', () => {
  const vm = inTitle();
  assert.equal(where(vm.activateButton(cmd('2001000000000010'))), 'stop');
});

test('a link with a button number highlights that button', () => {
  const vm = inTitle();
  assert.equal(vm.activateButton(cmd('2001000000000c00')), null); // LinkNoLink, button 3
  assert.equal(vm.highlightedButton, 3);
  vm.activateButton(cmd('2007000000000801')); // LinkCN 1, button 2
  assert.equal(vm.highlightedButton, 2);
});

test('chapters: next and previous move through programs and keep count', () => {
  const vm = inTitle();
  assert.deepEqual([vm.pgN, vm.sprm[7]], [1, 1]);
  assert.equal(where(vm.nextProgram()), 'VTS 1/2');
  assert.deepEqual([vm.pgN, vm.sprm[7]], [2, 2]);
  vm.cellEnded(); // still chapter 2
  assert.deepEqual([vm.cellN, vm.pgN], [3, 2]);
  assert.equal(where(vm.nextProgram()), 'VTS 1/4');
  assert.equal(vm.nextProgram(), null); // the PGC's last chapter
  assert.equal(where(vm.prevProgram()), 'VTS 1/2');
  assert.equal(where(vm.prevProgram()), 'VTS 1/1');
  assert.equal(where(vm.prevProgram()), 'VTS 1/1'); // from the first: its start
  assert.equal(where(vm.cellEnded()), 'VTS 1/2');
});

test('nothing to navigate before the disc starts', () => {
  const vm = new DvdVM(disc());
  assert.equal(vm.nextProgram(), null);
  assert.equal(vm.prevProgram(), null);
  assert.equal(vm.jumpCell(1), null);
  assert.equal(vm.resume(), null);
  assert.equal(vm.jumpTitle(0), null);
  assert.equal(vm.jumpTitle(3), null);
});

test('a cell command runs when its cell ends', () => {
  const d = disc();
  d.vts[1].pgcit[0].pgc.cellCmds = [cmd('2007000000000004'), cmd('7100000100070000')]; // LinkCN 4; g1 = 7
  d.vts[1].pgcit[0].pgc.cells[0]!.cmdNr = 2;
  d.vts[1].pgcit[0].pgc.cells[1]!.cmdNr = 1;
  const vm = inTitle(d);
  assert.equal(where(vm.cellEnded()), 'VTS 1/2');
  assert.equal(vm.gprm[1], 7);
  assert.equal(where(vm.cellEnded()), 'VTS 1/4');
});

test('menu calls the disc has no menu for do nothing', () => {
  const vm = inTitle();
  assert.equal(vm.menuCall(5, 3), null); // no audio menu
  assert.equal(vm.rsm, null);
  assert.equal(where(vm.menuCall(3, 3)), 'VTSM 1/1');
  assert.equal(vm.domain, Domain.VTSM);
});

test('menus come in the asked-for language, or the first one there is', () => {
  const d = disc();
  const en = d.vmg.menuUnits[0]!;
  d.vmg.menuUnits = [en, { ...en, lang: 'fr', pgcit: [en.pgcit[1]!, en.pgcit[0]!] }];
  assert.equal(where(new DvdVM(d, { menuLang: 'fr' }).start()), 'VMGM 2/1');
  assert.equal(where(new DvdVM(d, { menuLang: 'de' }).start()), 'VMGM 1/1');
});

test('a disc that points at things it does not have throws, saying what', () => {
  const vm = inTitle();
  assert.throws(() => vm.activateButton(cmd('2004000000000009')), /No PGC 9/);
  assert.throws(() => vm.activateButton(cmd('2005000000000063')), /No part 99/);
  assert.throws(() => vm.activateButton(cmd('3006000000450000')), /No menu 5/);
  assert.throws(() => vm.setTitle(9), /No title 9/);
  vm.vtsN = 4;
  assert.throws(() => vm.vts, /Title set 4 is not loaded/);
});
