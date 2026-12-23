// Modified by the Internet Archive, 2026-12. See README.md.
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { Disc } from '../src/disc.ts';
import { FakeSource, ifoFiles } from './disc-fixture.ts';
import { buildCADT, buildVMG, buildVTS, buildPGC } from './helpers.ts';

test('a disc loads outside a browser when the source knows the durations', async () => {
  assert.equal(typeof document, 'undefined');
  const disc = await Disc.open(new FakeSource());
  assert.equal(disc.vmg.nrTitleSets, 1);
  assert.deepEqual(
    disc.sets.get('VTS:1')!.files.map(f => f.url),
    ['https://example.org/VTS_01_1.mp4'],
  );
});

class TwoFiles extends FakeSource {
  override async mp4(base: string) {
    return /^VTS_01_[12]$/.test(base) ? { url: `${base}.mp4`, duration: null, derivative: false } : null;
  }
}

test("probeDuration is the source's when it has one", async () => {
  const source = Object.assign(new TwoFiles(), { probeDuration: vi.fn(async () => 7) });
  const disc = await Disc.open(source);
  assert.equal(disc.sets.get('VTS:1')!.files[1].start, 7);
  assert.equal(source.probeDuration.mock.calls.length, 1);
});

test('an unknown duration outside a browser says what is missing', async () => {
  await assert.rejects(Disc.open(new TwoFiles()), /needs probeDuration/);
});

test('destroy() cancels the menu stream and aborts the signal', async () => {
  const source = new FakeSource();
  const disc = await Disc.open(source);
  await vi.waitFor(() => assert.ok(disc.sets.get('VMGM:0')!.scan));
  await new Promise(resolve => setTimeout(resolve));
  disc.destroy();
  disc.destroy();
  await vi.waitFor(() => assert.deepEqual(source.cancelled, ['VIDEO_TS.VOB']));
  assert.equal(disc.signal.aborted, true);
  assert.equal(disc.sets.get('VMGM:0')!.scan!.complete, false);
});

test('a stream that arrives after destroy() is cancelled', async () => {
  let arrive!: () => void;
  const source = new (class extends FakeSource {
    override async openStream(name: string) {
      await new Promise<void>(resolve => (arrive = resolve));
      return super.openStream(name);
    }
  })();
  const disc = await Disc.open(source);
  await vi.waitFor(() => assert.ok(arrive));
  disc.destroy();
  arrive();
  await vi.waitFor(() => assert.deepEqual(source.cancelled, ['VIDEO_TS.VOB']));
});

test('aborting while loading rejects, even if the source ignores the signal', async () => {
  const controller = new AbortController();
  let arrive!: (ifo: Uint8Array) => void;
  const source = new FakeSource();
  const asked: string[] = [];
  source.readFile = name => {
    asked.push(name);
    return new Promise(resolve => (arrive = resolve));
  };
  const opening = Disc.open(source, { signal: controller.signal });
  controller.abort();
  arrive(ifoFiles().get('VIDEO_TS.IFO')!);
  await assert.rejects(opening, { name: 'AbortError' });
  assert.deepEqual(asked, ['VIDEO_TS.IFO']);
});

test('a failed load aborts the requests still in flight', async () => {
  const source = new FakeSource();
  let signal: AbortSignal | undefined;
  source.mp4 = async (_base: string, s?: AbortSignal) => {
    signal = s;
    throw new Error('no');
  };
  await assert.rejects(Disc.open(source), /no/);
  assert.equal(signal!.aborted, true);
});

test('a cell no PGC times is guessed from the VOBUs in its sectors, in any order', async () => {
  const vts = buildVTS({ pgcs: [{ bytes: buildPGC() }] });
  const dv = new DataView(vts.buffer);
  dv.setUint32(0xe0, 3);
  vts.set(buildCADT([{ cellId: 1 }, { cellId: 2 }]), 3 * 2048); // sectors 0-99 and 100-199
  const admap = [150, 0, 99, 100, 50, 200];
  const table = vts.length - 1024;
  const padded = new Uint8Array(5 * 2048);
  padded.set(vts.subarray(0, table));
  const view = new DataView(padded.buffer);
  view.setUint32(0xe4, 4);
  view.setUint32(4 * 2048, 4 + admap.length * 4 - 1);
  admap.forEach((s, i) => view.setUint32(4 * 2048 + 4 + i * 4, s));
  const source = new FakeSource();
  source.readFile = async name => (name === 'VIDEO_TS.IFO' ? buildVMG({}) : padded);
  const disc = await Disc.open(source);
  assert.deepEqual(
    [...disc.sets.get('VTS:1')!.cells.values()],
    [
      { start: 0, end: 1.5 },
      { start: 1.5, end: 2.5 },
    ],
  );
});

// Two title sets with menus as well as the main menu; streams stay open until
// they are ended.
class ThreeMenus extends FakeSource {
  opened: string[] = [];
  end = new Map<string, () => void>();
  override async readFile(name: string) {
    if (name === 'VIDEO_TS.IFO') {
      const vmg = buildVMG({ nrTitleSets: 2 });
      new DataView(vmg.buffer).setUint32(0xc0, 1);
      return vmg;
    }
    const vts = buildVTS({ pgcs: [] });
    new DataView(vts.buffer).setUint32(0xc0, 1);
    return vts;
  }
  override async openStream(name: string) {
    this.opened.push(name);
    return new ReadableStream<Uint8Array>({
      start: c => {
        this.end.set(name, () => c.close());
      },
    });
  }
}

test('menus are read one at a time, and the one on screen at once', async () => {
  const source = new ThreeMenus();
  const disc = await Disc.open(source);
  const settle = () => new Promise(resolve => setTimeout(resolve));
  await settle();
  assert.deepEqual(source.opened, ['VIDEO_TS.VOB']);
  disc.scanSet(disc.sets.get('VTSM:2')!);
  disc.scanSet(disc.sets.get('VTSM:2')!);
  await settle();
  assert.deepEqual(source.opened, ['VIDEO_TS.VOB', 'VTS_02_0.VOB']);
  source.end.get('VIDEO_TS.VOB')!();
  await settle();
  assert.deepEqual(source.opened, ['VIDEO_TS.VOB', 'VTS_02_0.VOB', 'VTS_01_0.VOB']);
  disc.destroy();
});

test('a PGC that several search pointers name is laid out once', async () => {
  const pgc = buildPGC({ cells: [{ time: 0x00001040 }] });
  const vts = buildVTS({ pgcs: [{ bytes: pgc }, { bytes: pgc }] });
  const dv = new DataView(vts.buffer);
  const pgcit = dv.getUint32(0xcc) * 2048;
  dv.setUint32(pgcit + 20, dv.getUint32(pgcit + 12));
  const source = new FakeSource();
  source.readFile = async name => (name === 'VIDEO_TS.IFO' ? buildVMG({}) : vts);
  const walk = vi.spyOn(Array.prototype, 'forEach');
  const disc = await Disc.open(source);
  const { cells } = disc.vts[1].pgcit[0].pgc;
  assert.equal(walk.mock.contexts.filter(list => list === cells).length, 1);
  walk.mockRestore();
});

// `count` title sets whose IFOs are each `size` bytes long.
function bigDisc(count: number, size: number) {
  const source = new FakeSource();
  const stats = { reading: 0, most: 0 };
  const vts = new Uint8Array(size);
  vts.set(buildVTS({ pgcs: [] }));
  source.readFile = async name => {
    if (name === 'VIDEO_TS.IFO') return buildVMG({ nrTitleSets: count });
    stats.most = Math.max(stats.most, ++stats.reading);
    await new Promise(resolve => setTimeout(resolve));
    stats.reading--;
    return vts;
  };
  return { source, stats };
}

test('a disc’s IFOs are limited in size together, and read a few at a time', async () => {
  const fits = bigDisc(12, 4 * 1024 * 1024);
  assert.equal(Object.keys((await Disc.open(fits.source)).vts).length, 12);
  assert.equal(fits.stats.most, 4);
  await assert.rejects(Disc.open(bigDisc(99, 4 * 1024 * 1024).source), /larger than/);
});
