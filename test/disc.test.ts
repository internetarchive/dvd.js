// Modified by the Internet Archive, 2026-12. See README.md.
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { Disc } from '../src/disc.ts';
import { FakeSource, ifoFiles } from './disc-fixture.ts';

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
