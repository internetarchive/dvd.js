// Modified by the Internet Archive, 2026-12. See README.md.
// A made-up disc and a DiscSource for it: a main menu, then one title of two
// cells with two audio tracks and a subtitle track. The title returns to the
// menu, or stops the disc when `post` says so.

import type { DiscSource, Extras, Mp4 } from '../src/archive.ts';
import { buildCADT, buildPGC, buildVMG, buildVTS } from './helpers.ts';

const TEN_SECONDS = 0x00001040;
export const EXIT = '3001000000000000';
const TO_MENU = '3008000001420000'; // CallSS VMGM title menu, resume cell 1

export interface DiscSpec {
  post?: string; // the title's post command
  still?: number; // still time of the title's first cell
}

export function ifoFiles({ post = TO_MENU, still = 0 }: DiscSpec = {}) {
  const menu = buildPGC({ cells: [{ time: TEN_SECONDS }], post: ['2001000000000009'] }); // loops
  const vmg = buildVMG({
    firstPlay: buildPGC({ pre: ['3006000000420000'] }),
    titles: [{ vtsN: 1, vtsTtn: 1 }],
    menus: [{ entryId: 0x82, bytes: menu }],
  });
  const vmgView = new DataView(vmg.buffer);
  vmgView.setUint32(0xc0, 1); // there is a menu VOB
  const title = buildPGC({
    cells: [
      { time: TEN_SECONDS, cellId: 1, still },
      { time: TEN_SECONDS, cellId: 2 },
    ],
    post: [post],
  });
  const titleView = new DataView(title.buffer);
  titleView.setUint16(0x0c, 0x8000); // audio streams 0 and 1
  titleView.setUint16(0x0e, 0x8100);
  titleView.setUint32(0x1c, 0x80000000); // subpicture stream 0
  const vts = buildVTS({ pgcs: [{ bytes: title }] });
  const vtsView = new DataView(vts.buffer);
  vtsView.setUint8(0x203, 2);
  vtsView.setUint8(0x255, 1);
  return new Map([
    ['VIDEO_TS.IFO', withTable(vmg, 0xd8, buildCADT([{ cellId: 1 }]))],
    ['VTS_01_0.IFO', withTable(vts, 0xe0, buildCADT([{ cellId: 1 }, { cellId: 2 }]))],
  ]);
}

// `ifo` with another table in a sector of its own.
function withTable(ifo: Uint8Array, field: number, table: Uint8Array) {
  const sector = Math.ceil(ifo.length / 2048);
  const u8 = new Uint8Array((sector + 1) * 2048);
  u8.set(ifo);
  u8.set(table, sector * 2048);
  new DataView(u8.buffer).setUint32(field, sector);
  return u8;
}

// Records what it was asked for and what became of its streams.
export class FakeSource implements DiscSource {
  title = 'A disc';
  link = null;
  signals: (AbortSignal | undefined)[] = [];
  cancelled: string[] = [];
  private files: Map<string, Uint8Array>;
  private url: (base: string) => string;

  constructor(spec: DiscSpec = {}, url: (base: string) => string = base => `https://example.org/${base}.mp4`) {
    this.files = ifoFiles(spec);
    this.url = url;
  }

  async readFile(name: string, signal?: AbortSignal) {
    this.signals.push(signal);
    return this.files.get(name)!;
  }

  // A menu VOB that never finishes arriving.
  async openStream(name: string, signal?: AbortSignal) {
    this.signals.push(signal);
    return new ReadableStream<Uint8Array>({
      cancel: () => {
        this.cancelled.push(name);
      },
    });
  }

  async mp4(base: string): Promise<Mp4 | null> {
    if (base !== 'VIDEO_TS' && base !== 'VTS_01_1') return null;
    return { url: this.url(base), duration: 20, derivative: true };
  }

  async extras(): Promise<Extras> {
    return { main: '80', audio: new Map([['81', 'data:,']]), subsUrl: 'https://example.org/VTS_01_1.spu.bin' };
  }

  async fetch(url: string, init?: RequestInit) {
    this.signals.push(init?.signal ?? undefined);
    return new Response(new TextEncoder().encode('DVDJSSP1'), { status: url ? 200 : 404 });
  }
}
