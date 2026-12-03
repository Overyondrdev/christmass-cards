// "Registration closes at" is set in Pacific Time (the card team's clock) and stored as an exact UTC moment.
// Plain functions, no DOM: used by the admin Settings tab and the tests.
export const TZ = 'America/Los_Angeles';

// Wall-clock parts of a UTC moment in a time zone.
function parts(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const o = Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour, mi: +o.minute };
}

/** "2026-12-03" + "17:00" Pacific → "2026-12-04T01:00:00.000Z". Empty or invalid date → "". */
export function pacificToIso(date, time = '17:00', tz = TZ) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
  const tm = /^(\d{2}):(\d{2})$/.exec(time || '17:00');
  if (!dm || !tm) return '';
  const want = Date.UTC(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2]);
  let guess = want;
  for (let i = 0; i < 3; i++) { // converge on the zone's offset (handles daylight saving)
    const p = parts(guess, tz);
    guess += want - Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
  }
  return new Date(guess).toISOString();
}

/** UTC ISO → { date: "2026-12-03", time: "17:00" } in Pacific Time ({ date: "", time: "17:00" } when empty). */
export function isoToPacific(iso, tz = TZ) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return { date: '', time: '17:00' };
  const p = parts(t, tz);
  const z = (n) => String(n).padStart(2, '0');
  return { date: `${p.y}-${z(p.mo)}-${z(p.d)}`, time: `${z(p.h)}:${z(p.mi)}` };
}

/** "Thursday, December 3, 5:00 PM PT" */
export function pacificLabel(iso, tz = TZ) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleString('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' PT';
}
