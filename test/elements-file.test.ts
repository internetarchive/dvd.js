// Modified by the Internet Archive, 2026-12. See README.md.
import type { File } from '@internetarchive/elements/services/item-metadata/models/file';
import { expectTypeOf, test } from 'vitest';
import { ArchiveSource, type ArchiveFile } from '../src/archive.ts';

// `pnpm typecheck` is what checks this one.
test("elements' File can be handed to fromFiles as it is", () => {
  expectTypeOf<File>().toExtend<ArchiveFile>();
});

// Elements' File reads its fields through getters, and parses `length` into a
// number of seconds. The /metadata JSON has it as a string.
test('a file is read through getters, with its length in either form', async () => {
  class Getters {
    private readonly raw: ArchiveFile;
    constructor(raw: ArchiveFile) {
      this.raw = raw;
    }
    get name() {
      return this.raw.name;
    }
    get source() {
      return this.raw.source;
    }
    get format() {
      return this.raw.format;
    }
    get length() {
      return this.raw.length;
    }
  }
  const durations = [];
  for (const length of [647.42, '647.42', '10:47']) {
    const source = ArchiveSource.fromFiles({
      identifier: 'item',
      files: [
        new Getters({ name: 'disc.iso', source: 'original', format: 'ISO Image' }),
        new Getters({ name: 'VTS_01_1.mp4', source: 'derivative', length }),
      ],
    });
    durations.push((await source.mp4('VTS_01_1'))!.duration);
  }
  expectTypeOf(durations).toExtend<(number | null)[]>();
  if (durations.join() !== '647.42,647.42,647') throw new Error(`durations: ${durations.join()}`);
});
