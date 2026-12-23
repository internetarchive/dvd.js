// Modified by the Internet Archive, 2026-12. See README.md.
// The types of src/archive.ts.

export interface Mp4 {
  url: string;
  duration: number | null;
  derivative: boolean;
}

export interface Extras {
  main: string | null;
  audio: Map<string, string>; // stream id -> m4a url
  subsUrl: string | null;
}

// Implement this to decide for yourself where every file of a disc comes from
// (the "file resolver" route). A method given an AbortSignal should stop when
// it aborts.
export interface DiscSource {
  title: string;
  link: string | null;
  readFile(name: string, signal?: AbortSignal): Promise<Uint8Array>;
  openStream(name: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  openNav?(base: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | null>;
  mp4(base: string, signal?: AbortSignal): Promise<Mp4 | null>;
  extras?(base: string, signal?: AbortSignal): Promise<Extras | null>;
  // The length in seconds of an mp4 whose Mp4.duration is null. Without it a
  // <video> element reads it, which needs a DOM.
  probeDuration?(url: string, signal?: AbortSignal): Promise<number>;
  // What the player fetches this source's URLs (subtitle files) with, instead
  // of the global fetch. It is called as a method of the source.
  fetch?(url: string, init?: RequestInit): Promise<Response>;
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface SourceOptions {
  fetch?: Fetch;
}

export interface ArchiveSourceOptions extends SourceOptions {
  // Where archive.org is: a proxy or a mirror of it, without a trailing slash.
  baseUrl?: string;
}

export interface FromFilesOptions extends ArchiveSourceOptions {
  identifier: string;
  title?: string;
  files: ArchiveFile[]; // the item's /metadata file list
  imageName?: string | null;
  extraItems?: Mp4Item[]; // further items to take mp4s and their extras from
}

// One entry of an item's file list: the fields the player reads. Both the
// /metadata JSON and @internetarchive/elements' item-metadata File satisfy it.
export interface ArchiveFile {
  name: string;
  source?: string;
  format?: string;
  length?: string | number;
}

export interface ArchiveMetadata {
  files: ArchiveFile[];
  metadata?: { title?: string };
}

export interface Mp4Item {
  identifier: string;
  files: ArchiveFile[];
}

// One VOB's entry in extras.json.
export interface ExtrasEntry {
  main?: string;
  audio?: string[];
  subs?: boolean;
}

export type ExtrasManifest = Record<string, ExtrasEntry>;
