// Modified by the Internet Archive, 2026-12. See README.md.
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { ArchiveSource, HttpError, UrlSource, type ArchiveFile } from '../src/archive.ts';

const file = (name: string, source = 'original') => ({ name, source });

function source(files: ArchiveFile[], image = 'Disc 2.iso', images = ['Disc 1.iso', 'Disc 2.iso']) {
  return new ArchiveSource('item', { files }, image, images);
}

test('a disc takes the mp4 in its own directory', async () => {
  const s = source([file('Disc 1/VTS_01_1.mp4'), file('Disc 2/VTS_01_1.mp4')]);
  assert.equal((await s.mp4('VTS_01_1'))!.url, 'https://archive.org/download/item/Disc%202/VTS_01_1.mp4');
});

test("a disc never takes another disc's files", async () => {
  const s = source([file('Disc 1/VTS_01_1.mp4'), file('Disc 1/extras.json')]);
  assert.equal(await s.mp4('VTS_01_1'), null);
  assert.equal(await s.extras('VTS_01_1'), null);
});

test('files outside any disc directory are shared', async () => {
  const s = source([file('dvdjs/VTS_01_1.mp4'), file('Disc 1/VTS_01_1.mp4')]);
  assert.equal((await s.mp4('VTS_01_1'))!.url, 'https://archive.org/download/item/dvdjs/VTS_01_1.mp4');
});

test("the archive's own derivative wins, and extras made for another mp4 are not used", async () => {
  const s = source([file('VTS_01_1.mp4', 'derivative')], 'disc.iso', ['disc.iso']);
  s.mp4Items.push({
    identifier: 'extra',
    files: [file('dvdjs/VTS_01_1.mp4'), file('dvdjs/extras.json')],
  });
  const mp4 = await s.mp4('VTS_01_1');
  assert.equal(mp4!.url, 'https://archive.org/download/item/VTS_01_1.mp4');
  assert.equal(mp4!.derivative, true);
  assert.equal(await s.extras('VTS_01_1'), null);
});

test('extras come from the extras.json beside the mp4', async () => {
  const s = source([], 'disc.iso', ['disc.iso']);
  s.mp4Items.push({
    identifier: 'extra',
    files: [file('dvdjs/VTS_01_1.mp4'), file('dvdjs/extras.json')],
  });
  const fetched: unknown[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    fetched.push(url);
    return Response.json({ VTS_01_1: { main: '80', audio: ['81'], subs: true } });
  });
  const extras = await s.extras('VTS_01_1');
  assert.deepEqual(fetched, ['https://archive.org/cors/extra/dvdjs/extras.json']);
  assert.equal(extras!.main, '80');
  assert.deepEqual([...extras!.audio], [['81', 'https://archive.org/download/extra/dvdjs/VTS_01_1.audio-81.m4a']]);
  assert.equal(extras!.subsUrl, 'https://archive.org/cors/extra/dvdjs/VTS_01_1.spu.bin');
  await s.extras('VTS_01_1');
  assert.equal(fetched.length, 1);
});

test("a VOB's nav file is found in any item, in the disc's own directory", async () => {
  // The disc's item has the mp4; the nav file was only added to the second item.
  const s = source([file('Disc 2/VTS_01_0.mp4', 'derivative')]);
  s.mp4Items.push({
    identifier: 'extra',
    files: [file('Disc 1/VTS_01_0.nav.bin'), file('Disc 2/VTS_01_0.nav.bin')],
  });
  const fetched: unknown[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    fetched.push(url);
    return { ok: true, body: 'stream' } as unknown as Response;
  });
  assert.equal(await s.openNav('VTS_01_0'), 'stream');
  assert.deepEqual(fetched, ['https://archive.org/cors/extra/Disc%202/VTS_01_0.nav.bin']);
  assert.equal(await s.openNav('VTS_02_1'), null);
  assert.equal(fetched.length, 1);
});

const names = ['Disc #1?.iso', '100% sure.iso', 'Ünïcode 映画.iso', 'sub dir/deeper/my disc.iso'];

test.each(names)('URLs for %s', name => {
  const s = ArchiveSource.fromFiles({ identifier: 'item', files: [{ name }] });
  const encoded = name.split('/').map(encodeURIComponent).join('/');
  assert.equal(s.fileUrl(name), `https://archive.org/download/item/${encoded}`);
  const url = new URL(s.discUrl('VIDEO_TS.IFO'));
  assert.equal(url.search + url.hash, '');
  assert.equal(decodeURIComponent(url.pathname), `/download/item/${name}/VIDEO_TS/VIDEO_TS.IFO`);
});

test('fromFiles takes the item, its title, another item and another base URL', async () => {
  const s = ArchiveSource.fromFiles({
    identifier: 'item',
    title: 'A title',
    files: [{ name: 'a.iso' }, { name: 'b.iso', source: 'original' }],
    imageName: 'b.iso',
    extraItems: [{ identifier: 'more', files: [{ name: 'b/VTS_01_1.mp4', length: '1:05' }] }],
    baseUrl: 'https://mirror.example/ia/',
  });
  assert.equal(s.title, 'A title');
  assert.equal(s.link, 'https://mirror.example/ia/details/item');
  assert.deepEqual(await s.mp4('VTS_01_1'), {
    url: 'https://mirror.example/ia/download/more/b/VTS_01_1.mp4',
    duration: 65,
    derivative: false,
  });
  assert.throws(() => ArchiveSource.fromFiles({ identifier: 'item', files: [] }), /no DVD disc image/);
});

test('every request goes to the given fetch, called bare', async () => {
  const urls: string[] = [];
  const global = vi.spyOn(globalThis, 'fetch');
  async function fetch(this: unknown, url: string) {
    assert.equal(this, undefined);
    urls.push(url);
    if (url.includes('/metadata/'))
      return Response.json({
        files: [
          { name: 'a.iso', source: 'original' },
          { name: 'VTS_01_1.mp4' },
          { name: 'VTS_01_0.nav.bin' },
          { name: 'extras.json' },
        ],
        metadata: { title: 'T' },
      });
    return Response.json({});
  }
  const s = await ArchiveSource.open('item', null, null, { fetch, baseUrl: 'https://m.example' });
  await s.readFile('VIDEO_TS.IFO');
  await s.openStream('VIDEO_TS.VOB');
  await s.openNav('VTS_01_0');
  await s.extras('VTS_01_1');
  assert.deepEqual(urls, [
    'https://m.example/metadata/item',
    'https://m.example/download/item/a.iso/VIDEO_TS%2FVIDEO_TS.IFO',
    'https://m.example/download/item/a.iso/VIDEO_TS%2FVIDEO_TS.VOB',
    'https://m.example/cors/item/VTS_01_0.nav.bin',
    'https://m.example/cors/item/extras.json',
  ]);
  const local = new UrlSource('ts', 'mp4', { fetch });
  await local.mp4('VTS_01_1');
  await local.extras('VTS_01_1');
  assert.deepEqual(urls.slice(5), ['mp4/VTS_01_1.mp4', 'mp4/extras.json']);
  assert.equal(global.mock.calls.length, 0);
});

test('an HTTP failure is an HttpError with the status and URL', async () => {
  const fetch = async () => new Response('', { status: 404, statusText: 'Not Found' });
  await assert.rejects(ArchiveSource.open('item', null, null, { fetch }), err => {
    assert.ok(err instanceof HttpError);
    assert.equal(err.status, 404);
    assert.equal(err.url, 'https://archive.org/metadata/item');
    assert.equal(err.message, '404 Not Found for https://archive.org/metadata/item');
    return true;
  });
});

test('an aborted extras request is asked again next time', async () => {
  let calls = 0;
  const fetch = async (_url: string, init?: RequestInit) => {
    calls++;
    init?.signal?.throwIfAborted();
    return Response.json({ VTS_01_1: { main: '80' } });
  };
  const s = ArchiveSource.fromFiles({
    identifier: 'item',
    files: [{ name: 'a.iso' }, { name: 'VTS_01_1.mp4' }, { name: 'extras.json' }],
    fetch,
  });
  await assert.rejects(s.extras('VTS_01_1', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal((await s.extras('VTS_01_1'))!.main, '80');
  assert.equal(calls, 2);
});

test.each(['../a.iso', 'a/./b.iso', 'a/..'])('a "." or ".." segment is refused (%s)', name => {
  const s = source([]);
  assert.throws(() => s.fileUrl(name), /Bad file name/);
  assert.throws(() => s.corsUrl(name), /Bad file name/);
  assert.throws(() => s.fileUrl('a.iso', '..'), /Bad file name/);
  assert.throws(() => s.discUrl(name), /Bad file name/);
});

test('UrlSource refuses them too, and extras ids that are not stream ids are dropped', async () => {
  const fetch = async () => Response.json({ VTS_01_1: { audio: ['81', '../../x', '%2e%2e'] } });
  const local = new UrlSource('ts', 'mp4', { fetch });
  await assert.rejects(local.readFile('../x'), /Bad file name/);
  await assert.rejects(local.mp4('..\u002fx'), /Bad file name/);
  assert.deepEqual([...(await local.extras('VTS_01_1'))!.audio.keys()], ['81']);
});

test('an IFO over the size limit is not downloaded whole', async () => {
  let cancelled = false;
  const big = () =>
    new Response(
      new ReadableStream({
        pull: c => c.enqueue(new Uint8Array(1024 * 1024)),
        cancel: () => {
          cancelled = true;
        },
      }),
    );
  await assert.rejects(new UrlSource('ts', 'mp4', { fetch: async () => big() }).readFile('a.IFO'), /larger than/);
  assert.equal(cancelled, true);
  const declared = async () => new Response('x', { headers: { 'content-length': '99999999999' } });
  await assert.rejects(new UrlSource('ts', 'mp4', { fetch: declared }).readFile('a.IFO'), /larger than/);
  assert.equal((await new UrlSource('ts', 'mp4', { fetch: async () => new Response('ab') }).readFile('a')).length, 2);
});
