// The page fetches items' metadata itself, as a host that already has it would,
// and hands the file lists to ArchiveSource.fromFiles.

import { ArchiveSource, HttpError, type ArchiveMetadata, type Fetch } from '@internetarchive/dvd.js';
import type { DiscParams } from './params.ts';

export async function fetchMetadata(identifier: string, fetch: Fetch, signal?: AbortSignal): Promise<ArchiveMetadata> {
  const url = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new HttpError(res.status, res.statusText, url);
  const meta = await res.json();
  if (!meta.files) throw new Error(`archive.org has no item "${identifier}"`);
  return meta;
}

export async function itemSource(disc: Extract<DiscParams, { kind: 'item' }>, fetch: Fetch, signal?: AbortSignal) {
  const { identifier, imageName, mp4Identifier } = disc;
  const [meta, mp4Meta] = await Promise.all([
    fetchMetadata(identifier, fetch, signal),
    mp4Identifier ? fetchMetadata(mp4Identifier, fetch, signal) : null,
  ]);
  return ArchiveSource.fromFiles({
    identifier,
    title: meta.metadata?.title,
    files: meta.files,
    imageName,
    extraItems: mp4Meta ? [{ identifier: mp4Identifier!, files: mp4Meta.files }] : [],
  });
}
