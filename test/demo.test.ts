import { describe, expect, it, vi } from 'vitest';
import { describeDetail } from '../demo/describe.ts';
import { fetchMetadata, itemSource } from '../demo/metadata.ts';
import { itemQuery, parseParams, withDebug } from '../demo/params.ts';

describe('parseParams', () => {
  it('has no disc without item or videots', () => {
    expect(parseParams('')).toEqual({ disc: null, debug: false });
    expect(parseParams('?item=%20&debug')).toEqual({ disc: null, debug: true });
  });

  it('reads item, iso and mp4item', () => {
    expect(parseParams('?item=a&iso=Disc%201.iso&mp4item=b').disc).toEqual({
      kind: 'item',
      identifier: 'a',
      imageName: 'Disc 1.iso',
      mp4Identifier: 'b',
    });
  });

  it('reads videots, which wins over item, with mp4 defaulting to it', () => {
    expect(parseParams('?videots=/v&item=a').disc).toEqual({ kind: 'url', videoTs: '/v', mp4Dir: '/v' });
    expect(parseParams('?videots=/v&mp4=/m').disc).toEqual({ kind: 'url', videoTs: '/v', mp4Dir: '/m' });
  });
});

describe('query strings', () => {
  it('leaves out empty form fields', () => {
    expect(itemQuery({ item: ' a ', iso: '', mp4item: '' }, false)).toBe('?item=a');
    expect(parseParams(itemQuery({ item: 'a', iso: 'b c.iso', mp4item: 'd' }, true))).toEqual({
      disc: { kind: 'item', identifier: 'a', imageName: 'b c.iso', mp4Identifier: 'd' },
      debug: true,
    });
  });

  it('carries debug over to a link', () => {
    expect(withDebug('?item=a', false)).toBe('?item=a');
    expect(parseParams(withDebug('?item=a', true)).debug).toBe(true);
  });
});

const json = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body)));

describe('metadata', () => {
  it('rejects an item that does not exist, and an error status', async () => {
    await expect(fetchMetadata('nope', json({}))).rejects.toThrow('archive.org has no item "nope"');
    await expect(fetchMetadata('a', async () => new Response('', { status: 503 }))).rejects.toThrow('503');
  });

  it('builds a source from both items', async () => {
    const fetch = vi.fn(async (url: string) => {
      const files = url.endsWith('/disc')
        ? [{ name: 'd.iso', format: 'ISO Image', source: 'original' }]
        : [{ name: 'VTS_01_1.mp4' }];
      return new Response(JSON.stringify({ files, metadata: { title: 'A disc' } }));
    });
    const source = await itemSource(
      { kind: 'item', identifier: 'disc', imageName: null, mp4Identifier: 'mp4s' },
      fetch,
    );
    expect(source.title).toBe('A disc');
    expect((await source.mp4('VTS_01_1'))?.url).toBe('https://archive.org/download/mp4s/VTS_01_1.mp4');
  });
});

describe('describeDetail', () => {
  it('writes one line for each kind of detail', () => {
    expect(describeDetail(null)).toBe('');
    expect(describeDetail({ title: 3 })).toBe('title 3');
    expect(describeDetail({ message: 'hi' })).toBe('hi');
    expect(describeDetail({ error: new Error('bad') })).toBe('bad');
  });
});
