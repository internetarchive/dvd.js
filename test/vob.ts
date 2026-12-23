// Modified by the Internet Archive, 2026-12. See README.md.
// Builders for the packs of a VOB, so the tests need no disc.

export const SECTOR = 2048;

export interface ButtonSpec {
  auto?: number; // 1: activates as soon as it is selected
  colorN?: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  up: number;
  down: number;
  left: number;
  right: number;
  cmd: number[];
}

export function navPack({
  startPtm,
  endPtm,
  vobId,
  cellId,
  buttons = [],
  forcedSelect = 0,
}: {
  startPtm: number;
  endPtm: number;
  vobId: number;
  cellId: number;
  buttons?: ButtonSpec[];
  forcedSelect?: number;
}) {
  const u8 = new Uint8Array(SECTOR);
  const dv = new DataView(u8.buffer);
  u8.set([0, 0, 1, 0xba], 0);
  u8.set([0, 0, 1, 0xbb], 14);
  u8.set([0, 0, 1, 0xbf], 0x26);
  u8.set([0, 0, 1, 0xbf], 0x400);
  u8[0x406] = 1;
  const pci = 0x2d;
  dv.setUint32(pci + 12, startPtm);
  dv.setUint32(pci + 16, endPtm);
  const hl = pci + 96;
  dv.setUint16(hl, buttons.length ? 1 : 0);
  dv.setUint8(hl + 14, 1 << 4);
  dv.setUint8(hl + 17, buttons.length);
  dv.setUint8(hl + 20, forcedSelect);
  dv.setUint32(hl + 22, 0x123400f0);
  buttons.forEach((b, i) => {
    const o = hl + 46 + i * 18;
    dv.setUint32(o, (((b.colorN ?? 1) << 22) | (b.x1 << 12) | b.x2) << 8);
    const y = ((b.auto ?? 0) << 22) | (b.y1 << 12) | b.y2;
    dv.setUint8(o + 3, y >> 16);
    dv.setUint16(o + 4, y & 0xffff);
    u8.set([b.up, b.down, b.left, b.right], o + 6);
    u8.set(b.cmd, o + 10);
  });
  const dsi = 0x407;
  dv.setUint16(dsi + 24, vobId);
  dv.setUint8(dsi + 27, cellId);
  return u8;
}

export function pesPack(streamId: number, payload: number[], substream: number | null = null) {
  const u8 = new Uint8Array(SECTOR);
  u8.set([0, 0, 1, 0xba], 0);
  const body = substream === null ? payload : [substream, ...payload];
  const len = 3 + body.length;
  u8.set([0, 0, 1, streamId, len >> 8, len & 0xff, 0x81, 0x00, 0x00, ...body], 14);
  return u8;
}

// A 4x2 subpicture: top line pixel value 1, bottom line pixel value 2.
export function spuUnit() {
  const rle = [0x00, 0x01, 0x00, 0x02]; // "rest of line" in colour 1, then colour 2
  const ctrl = 4 + rle.length;
  const seq = [
    0x00,
    0x00,
    ctrl >> 8,
    ctrl & 0xff, // delay 0, next = self (last sequence)
    0x00, // forced display
    0x03,
    0x32,
    0x10, // palette
    0x04,
    0xff,
    0xf0, // alpha
    0x05,
    0x00,
    0xa0,
    0x0d,
    0x01,
    0x40,
    0x15, // x 10..13, y 20..21
    0x06,
    0x00,
    0x04,
    0x00,
    0x06, // field offsets
    0xff,
  ];
  const size = ctrl + seq.length;
  return [size >> 8, size & 0xff, ctrl >> 8, ctrl & 0xff, ...rle, ...seq];
}
