// The demo's query parameters:
//   ?item=<identifier>[&iso=<image file name>][&mp4item=<identifier>]
//   ?videots=<url of a VIDEO_TS dir>[&mp4=<url of the mp4 dir>]
// and &debug with either.

export type DiscParams =
  | { kind: 'item'; identifier: string; imageName: string | null; mp4Identifier: string | null }
  | { kind: 'url'; videoTs: string; mp4Dir: string };

export interface DemoParams {
  disc: DiscParams | null; // null: nothing picked yet
  debug: boolean;
}

export function parseParams(search: string): DemoParams {
  const params = new URLSearchParams(search);
  const value = (name: string) => params.get(name)?.trim() || null;
  const debug = params.has('debug');
  const videoTs = value('videots');
  if (videoTs) return { disc: { kind: 'url', videoTs, mp4Dir: value('mp4') ?? videoTs }, debug };
  const identifier = value('item');
  if (!identifier) return { disc: null, debug };
  return { disc: { kind: 'item', identifier, imageName: value('iso'), mp4Identifier: value('mp4item') }, debug };
}

// The query string for what was typed into the form, empty fields left out.
export function itemQuery(fields: { item: string; iso: string; mp4item: string }, debug: boolean) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) {
    if (value.trim()) params.set(name, value.trim());
  }
  if (debug) params.set('debug', '');
  return `?${params}`;
}

// A link's query string with &debug carried over from the current page.
export function withDebug(query: string, debug: boolean) {
  const params = new URLSearchParams(query);
  if (debug) params.set('debug', '');
  return `?${params}`;
}
