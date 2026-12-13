// Fails if a licensed (non-OFL) font file is in the repository. The brand fonts Exposure and Milling (205TF) are
// licensed: their files must never be committed here (this repository is public) and never served by the public card.
// The staff pages and /admin get them from the private R2 bucket at /fonts/205tf-* after the sign-in (src/yondr-fonts.js;
// owner's decision of 11 Dec 2026, overyondr-website-v1 handbook 13 "Brand type"). Fonts here are the brand's OFL fonts
// (Fraunces, Inter Tight) only. Also: both shared brand-type files are unchanged copies of overyondr-website-v1
// scripts/shared (CI compares them byte for byte), and the YONDR_FONTS bucket is only ever read.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const FONT = /\.(otf|ttf|woff2?|eot)$/i;
const LICENSED = /milling|205tf/i;
const LICENSED_FONT = /(milling|205tf|exposure)[^/]*\.(otf|ttf|woff2?|eot)$/i;
const ALLOWED = /^(fraunces|inter-tight)[\w-]*\.woff2$/i;
let files;
try {
  files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
} catch {
  console.log('check-fonts: not a git checkout, skipped');
  process.exit(0);
}
const bad = files.filter((f) => LICENSED.test(f) || LICENSED_FONT.test(f) || (FONT.test(f) && !ALLOWED.test(f.split('/').pop())));
if (bad.length) {
  console.error('Licensed or unknown font files must not be committed (only the OFL Fraunces and Inter Tight .woff2):');
  for (const f of bad) console.error('  ' + f);
  process.exit(1);
}
const copies = [['src/yondr-fonts.js', 'fonts.js'], ['public/yondr-type.css', 'yondr-type.css'], ['public/yondr-tour.js', 'yondr-tour.js'], ['public/yondr-tour.css', 'yondr-tour.css']]
  .filter(([f, src]) => !readFileSync(f, 'utf8').includes(`Source of truth: overyondr-website-v1/scripts/shared/${src}`));
const writes = files.filter((f) => /^src\/.*\.js$/.test(f) && /YONDR_FONTS\s*\.\s*(put|delete|createMultipartUpload)\b/.test(readFileSync(f, 'utf8')));
if (copies.length || writes.length) {
  for (const [f, src] of copies) console.error(`${f}: must be an unchanged copy of overyondr-website-v1/scripts/shared/${src}`);
  for (const f of writes) console.error(`${f}: the YONDR_FONTS bucket is read only`);
  process.exit(1);
}
console.log(`check-fonts: ${files.filter((f) => FONT.test(f)).length} font files, all OFL brand fonts`);
