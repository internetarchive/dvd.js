// Adds what the Pages site serves beside the built demo in ghpages/: the atlas
// at /atlas/.
//
//   node tools/ghpages.mjs

import { cpSync, writeFileSync } from 'node:fs';

cpSync('atlas', 'ghpages/atlas', { recursive: true });
writeFileSync('ghpages/.nojekyll', '');
