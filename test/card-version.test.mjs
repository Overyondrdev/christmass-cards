// The card's index.html loads card.js / card.css with ?v=<hash of both files>. Browsers cache those files for an hour,
// so a stale version would run the old script against the new page. Update the ?v= value whenever either file changes:
//   V=$(cat card/card.js card/card.css | sha256sum | cut -c1-10)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

test('card.js and card.css are loaded with the current version', () => {
  const v = createHash('sha256').update(Buffer.concat([readFileSync('card/card.js'), readFileSync('card/card.css')])).digest('hex').slice(0, 10);
  const html = readFileSync('card/index.html', 'utf8');
  assert.ok(html.includes(`card.js?v=${v}`), `card/index.html must load card.js?v=${v}`);
  assert.ok(html.includes(`card.css?v=${v}`), `card/index.html must load card.css?v=${v}`);
});
