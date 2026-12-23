// Modified by the Internet Archive, 2026-12. See README.md.
// The package's public entry point.

export {
  ArchiveSource,
  UrlSource,
  type ArchiveFile,
  type ArchiveMetadata,
  type DiscSource,
  type Extras,
  type ExtrasEntry,
  type ExtrasManifest,
  type Mp4,
} from './archive.ts';
export {
  Disc,
  type AudioTrack,
  type DiscFile,
  type MenuState,
  type Segment,
  type SubtitleTrack,
  type TimeSpan,
  type Tracks,
  type VobSet,
} from './disc.ts';
export {
  audioStreamId,
  parseDvdTime,
  parseVMG,
  parseVTS,
  type AudioAttr,
  type AudioFormat,
  type Cell,
  type CellAddress,
  type CellPosition,
  type LanguageUnit,
  type MenuAttrs,
  type PaletteEntry,
  type PartOfTitle,
  type PGC,
  type PGCSearchPointer,
  type SubpAttr,
  type Title,
  type VideoAttr,
  type VMG,
  type VTS,
} from './ifo.ts';
export {
  VobScanner,
  decodeSpu,
  paletteToRgb,
  parseSubtitles,
  scanVob,
  type Button,
  type HighlightInfo,
  type NavPack,
  type Spu,
  type SpuUnit,
  type SubtitleUnit,
  type Vobu,
} from './nav.ts';
export { DvdPlayer, type DvdPlayerOptions } from './player.ts';
export {
  Domain,
  DvdVM,
  type CellStep,
  type Step,
  type VmDisc,
  type VmOptions,
} from './vm.ts';
