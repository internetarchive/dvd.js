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

export interface DiscSource {
  title: string;
  link: string | null;
  readFile(name: string): Promise<Uint8Array>;
  openStream(name: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  openNav?(base: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | null>;
  mp4(base: string): Promise<Mp4 | null>;
  extras?(base: string): Promise<Extras | null>;
}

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
