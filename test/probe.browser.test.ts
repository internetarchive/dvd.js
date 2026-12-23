// Modified by the Internet Archive, 2026-12. See README.md.
// Reading an mp4's length with a media element, when the source doesn't say
// how long it is. A short WAV file made here stands in for the mp4.

import { assert, test } from 'vitest';
import { Disc } from '../src/disc.ts';
import { FakeSource } from './disc-fixture.ts';

// `seconds` of 8 kHz, 8-bit mono silence.
function wav(seconds: number) {
  const rate = 8000;
  const u8 = new Uint8Array(44 + rate * seconds).fill(128, 44);
  const dv = new DataView(u8.buffer);
  const text = (off: number, value: string) => u8.set(new TextEncoder().encode(value), off);
  text(0, 'RIFF');
  dv.setUint32(4, u8.length - 8, true);
  text(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate, true);
  dv.setUint16(32, 1, true);
  dv.setUint16(34, 8, true);
  text(36, 'data');
  dv.setUint32(40, u8.length - 44, true);
  return URL.createObjectURL(new Blob([u8], { type: 'audio/wav' }));
}

// A title in two VOBs, neither with a known length.
class Untimed extends FakeSource {
  private first: string;
  constructor(first: string) {
    super();
    this.first = first;
  }
  override async mp4(base: string) {
    return /^VTS_01_[12]$/.test(base) ? { url: this.first, duration: null, derivative: false } : null;
  }
}

test('the second VOB starts where the first one is found to end', async () => {
  const disc = await Disc.open(new Untimed(wav(3)));
  assert.equal(disc.sets.get('VTS:1')!.files[1]!.start, 3);
  disc.destroy();
});

test('a file that cannot be loaded fails the load, naming it', async () => {
  const url = URL.createObjectURL(new Blob(['not media']));
  await Disc.open(new Untimed(url)).then(
    () => assert.fail('opened'),
    (err: Error) => assert.equal(err.message, `Could not load ${url}`),
  );
});

test('aborting stops the read of a length', async () => {
  const controller = new AbortController();
  // a source that is never ready
  const source = new Untimed(URL.createObjectURL(new MediaSource()));
  const opening = Disc.open(source, { signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await opening.then(
    () => assert.fail('opened'),
    (err: Error) => assert.equal(err.name, 'AbortError'),
  );
});
