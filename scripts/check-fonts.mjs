// Fails if a licensed (non-OFL) font file is in the repository. The Milling typeface (205TF) is licensed to Yondr for
// desktop print use and for one website only; its files must never be committed here (this repository is public) or
// served by the card (font licence, 5 Dec 2026). Fonts here are the brand's OFL fonts (Fraunces, Inter Tight) only.
import { execFileSync } from 'node:child_process';

const FONT = /\.(otf|ttf|woff2?|eot)$/i;
const LICENSED = /milling|205tf/i;
const ALLOWED = /^(fraunces|inter-tight)[\w-]*\.woff2$/i;
let files;
try {
  files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
} catch {
  console.log('check-fonts: not a git checkout, skipped');
  process.exit(0);
}
const bad = files.filter((f) => LICENSED.test(f) || (FONT.test(f) && !ALLOWED.test(f.split('/').pop())));
if (bad.length) {
  console.error('Licensed or unknown font files must not be committed (only the OFL Fraunces and Inter Tight .woff2):');
  for (const f of bad) console.error('  ' + f);
  process.exit(1);
}
console.log(`check-fonts: ${files.filter((f) => FONT.test(f)).length} font files, all OFL brand fonts`);
