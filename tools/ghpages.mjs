// Puts the demo, which is plain static files, in ghpages/.
//
//   node tools/ghpages.mjs

import { cpSync, writeFileSync } from 'node:fs';

for (const path of ['index.html', 'dvd.css', 'src', 'atlas']) cpSync(path, `ghpages/${path}`, { recursive: true });
writeFileSync('ghpages/.nojekyll', '');
