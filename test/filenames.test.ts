// Modified by the Internet Archive, 2026-12. See README.md.
// Items whose file names have characters that mean something in a URL, or
// that aren't ASCII, or that sit in subfolders.
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { itemQuery, parseParams } from '../demo/params.ts';
import { ArchiveSource, UrlSource } from '../src/archive.ts';
import { Disc } from '../src/disc.ts';
import { ifoFiles } from './disc-fixture.ts';

// disc image folders and names
const DISCS = [
  ['Show #1', 'Disc #1'],
  ['What? Why?', 'Is this it?'],
  ['100% real', '50%20 off %'],
  ['a b  c', ' leading space'],
  ['фильмы/映画', 'Ünïcode – ดิสก์'],
  ['deep/er/still', "it's & more; (x)+[y]=z"],
] as const;

test.each(DISCS)('a whole disc loads from %s/%s', async (folder, name) => {
  const image = `${folder}/${name}.iso`;
  const beside = (file: string) => `${folder}/${name}/${file}`;
  const files = [
    image,
    beside('VIDEO_TS.mp4'),
    beside('VTS_01_1.mp4'),
    beside('VTS_01_1.nav.bin'),
    beside('extras.json'),
  ];
  const ifos = ifoFiles();
  const asked: URL[] = [];
  // Answer by the path the server would see once it has decoded the URL.
  const fetch = async (address: string) => {
    const url = new URL(address);
    asked.push(url);
    assert.equal(url.search + url.hash, '', address);
    const path = decodeURIComponent(url.pathname).replace(/^\/(download|cors)\/item\//, '');
    if (path === beside('extras.json')) return Response.json({ VTS_01_1: { main: '80', audio: ['81'], subs: true } });
    if (path === beside('VTS_01_1.nav.bin')) return new Response('nav');
    if (path.startsWith(`${image}/VIDEO_TS/`)) return new Response(ifos.get(path.split('/').pop()!)?.slice());
    return new Response('', { status: 404 });
  };
  const source = ArchiveSource.fromFiles({ identifier: 'item', files: files.map(n => ({ name: n })), fetch });
  const disc = await Disc.open(source);

  const served = (address: string) => decodeURIComponent(new URL(address).pathname);
  const [file] = disc.sets.get('VTS:1')!.files;
  assert.equal(served(file!.url), `/download/item/${beside('VTS_01_1.mp4')}`);
  assert.equal(served(file!.extras!.audio.get('81')!), `/download/item/${beside('VTS_01_1.audio-81.m4a')}`);
  assert.equal(served(file!.extras!.subsUrl!), `/cors/item/${beside('VTS_01_1.spu.bin')}`);
  assert.equal(served(disc.sets.get('VMGM:0')!.files[0]!.url), `/download/item/${beside('VIDEO_TS.mp4')}`);
  assert.ok(await source.openNav('VTS_01_1'));
  disc.destroy();
  for (const url of asked) assert.equal(url.search + url.hash, '');
});

test('the item page link and metadata request encode the identifier', async () => {
  const asked: string[] = [];
  const source = await ArchiveSource.open('a b#?%', null, null, {
    fetch: async url => {
      asked.push(url);
      return Response.json({ files: [{ name: 'x.iso' }] });
    },
  });
  assert.deepEqual(asked, ['https://archive.org/metadata/a%20b%23%3F%25']);
  assert.equal(source.link, 'https://archive.org/details/a%20b%23%3F%25');
});

test('UrlSource appends its file names to the directories it was given', async () => {
  const asked: string[] = [];
  const source = new UrlSource('/discs/a%20%23b/VIDEO_TS/', '/discs/%E6%98%A0/mp4/', {
    fetch: async url => {
      asked.push(url);
      return new Response('x');
    },
  });
  await source.readFile('VIDEO_TS.IFO');
  await source.mp4('VTS_01_1');
  assert.deepEqual(asked, ['/discs/a%20%23b/VIDEO_TS/VIDEO_TS.IFO', '/discs/%E6%98%A0/mp4/VTS_01_1.mp4']);
});

test.each(DISCS)('the demo keeps %s/%s through its query string', (folder, name) => {
  const iso = `${folder}/${name.trim()}.iso`;
  const { disc } = parseParams(itemQuery({ item: 'item', iso, mp4item: '' }, false));
  assert.equal(disc?.kind === 'item' && disc.imageName, iso);
});
