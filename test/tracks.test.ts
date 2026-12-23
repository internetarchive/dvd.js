// Modified by the Internet Archive, 2026-12. See README.md.
// What a disc offers the player: its audio and subtitle tracks, and which
// pieces of mp4 make up a cell.
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { Disc } from '../src/disc.ts';
import { UrlSource } from '../src/archive.ts';
import { readCapped } from '../src/download.ts';
import type { AudioAttr, SubpAttr, VTS } from '../src/ifo.ts';
import type { CellStep } from '../src/vm.ts';
import { FakeSource } from './disc-fixture.ts';

async function tracks(
  audio: Partial<AudioAttr>[],
  subp: Partial<SubpAttr>[],
  { aspect = '4:3' as '4:3' | '16:9', subpControl = subp.map((_, n) => 0x80000000 + (n << 24) + ((n + 8) << 16)) } = {},
) {
  const disc = await Disc.open(new FakeSource());
  disc.destroy();
  const attrs: VTS['attrs'] = disc.vts[1]!.attrs;
  attrs.video.aspect = aspect;
  attrs.audio = audio.map(a => ({ format: 'ac3', lang: '', channels: 2, codeExtension: 0, ...a }));
  attrs.subp = subp.map(s => ({ lang: '', codeExtension: 0, ...s }));
  const step = {
    vtsN: 1,
    pgc: { audioControl: audio.map((_, n) => 0x8000 | (n << 8)), subpControl },
  } as unknown as CellStep;
  const file = disc.sets.get('VTS:1')!.files[0]!;
  file.extras = null;
  return disc.tracks(step, file);
}

test('audio tracks are labelled by language, purpose, format and channels', async () => {
  const { audio } = await tracks(
    [
      { lang: 'de', channels: 6, format: 'dts' },
      { lang: 'ja', channels: 8, format: 'lpcm', codeExtension: 2 },
      { lang: '', channels: 4, format: 'mpeg1' },
      { lang: '\u0000\u0000', channels: 1, format: 'sdds', codeExtension: 4 },
    ],
    [],
  );
  assert.deepEqual(
    audio.map(t => [t.label, t.id, t.available]),
    [
      ['German (DTS 5.1)', '88', true],
      // without extras.json only the first track is known to be in the mp4
      ['Japanese for the visually impaired (PCM 7.1)', 'a1', false],
      ['Track 3 (MPEG 4 ch)', 'c2', false],
      ['Track 4 commentary 2 (sdds 1.0)', '83', false],
    ],
  );
});

test('tracks that would read the same are numbered', async () => {
  const { audio, subs } = await tracks(
    [{ lang: 'en' }, { lang: 'en' }],
    [{ lang: 'en' }, { lang: 'en' }, { lang: 'en', codeExtension: 5 }, { codeExtension: 9 }],
  );
  assert.deepEqual(
    audio.map(t => [t.label, t.short]),
    [
      ['English (Dolby Digital 2.0) 1', 'English 1'],
      ['English (Dolby Digital 2.0) 2', 'English 2'],
    ],
  );
  assert.deepEqual(
    subs.map(t => t.label),
    ['English 1', 'English 2', 'English captions', 'Track 4 forced'],
  );
});

test('a subtitle track uses the stream for the picture shape, if the PGC has it', async () => {
  const subp = [{ lang: 'en' }, { lang: 'fr' }];
  assert.deepEqual(
    (await tracks([], subp)).subs.map(t => t.id),
    [0x20, 0x21],
  );
  assert.deepEqual(
    (await tracks([], subp, { aspect: '16:9' })).subs.map(t => t.id),
    [0x28, 0x29],
  );
  const { subs } = await tracks([], subp, { subpControl: [0, 0x80000000] });
  assert.deepEqual(
    subs.map(t => t.n),
    [1],
  );
});

test('a cell is cut where its VOB is, and a sliver at the seam is dropped', async () => {
  const disc = await Disc.open(new FakeSource());
  disc.destroy();
  const file = (start: number) => ({ start, url: '', base: '', duration: 10, derivative: true, extras: null });
  const set = { ...disc.sets.get('VTS:1')!, files: [file(0), file(10)] };
  const cut = (start: number, end: number) => {
    set.cells = new Map([['1:1', { start, end }]]);
    return disc.segments(set, { vobId: 1, cellId: 1 }).map(s => [s.file.start, s.from, s.to]);
  };
  assert.deepEqual(cut(5, 15), [
    [0, 5, 10],
    [10, 0, 5],
  ]);
  assert.deepEqual(cut(9.95, 15), [[10, 0, 5]]);
  assert.deepEqual(cut(5, 5.05), [[0, 5, 5.05]]); // a very short cell is kept
  assert.deepEqual(disc.segments(set, { vobId: 9, cellId: 9 }), []);
});

test('UrlSource reports the files a folder doesn’t have as null', async () => {
  const source = new UrlSource('ts', 'mp4', { fetch: async () => new Response('', { status: 404 }) });
  assert.equal(await source.mp4('VTS_01_1'), null);
  assert.equal(await source.openNav('VTS_01_1'), null);
  assert.equal(await source.extras('VTS_01_1'), null);
});

test('a body from a fetch with no streams is held to the size limit too', async () => {
  const bare = (length: number) =>
    ({ body: null, headers: undefined, arrayBuffer: async () => new ArrayBuffer(length) }) as unknown as Response;
  assert.equal((await readCapped(bare(4), 4, 'u')).length, 4);
  await assert.rejects(readCapped(bare(5), 4, 'u'), /u is larger than 4 bytes/);
});

test('a menu VOB or nav file that cannot be read leaves the disc playable', async () => {
  const source = new FakeSource();
  source.openStream = () => Promise.reject(new Error('gone'));
  const disc = await Disc.open(Object.assign(source, { openNav: () => Promise.reject(new Error('no nav')) }));
  const menu = disc.sets.get('VMGM:0')!;
  await vi.waitFor(() => assert.match(String(menu.scan!.error), /gone/));
  assert.equal(await disc.openNav('VTS_01_1'), null);
  assert.equal(disc.menuState(menu, { vobId: 1, cellId: 1 }, 0), null);
  assert.equal(disc.segments(menu, { vobId: 1, cellId: 1 }).length, 1);
});
