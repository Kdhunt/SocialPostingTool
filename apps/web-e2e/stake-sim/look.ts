/** Prints what someone sees: `look.ts stake.admin /admin/units "press:New unit"`. For writing chapters. */
import { as, closeAll, visitor } from './story';
const [who = 'operator', ...steps] = process.argv.slice(2);
const p = who === 'visitor' ? await visitor() : await as(who);
for (const s of steps) {
  try {
    if (s.startsWith('press:')) await p.press('button', new RegExp(s.slice(6)));
    else if (s.startsWith('fill:')) {
      const [l = '', v = ''] = s.slice(5).split('=');
      await p.fill(new RegExp(l), v);
    } else await p.goto(s);
  } catch (e) {
    console.log(String(e));
  }
  const root = p.document.querySelector('.app-shell__main') ?? p.document.body;
  console.log(
    `\n== ${s} @${p.path} [${p.lastRefusal}]\n${p.main().slice(0, 1600)}\n>> ${p
      .controls(root)
      .map((c) => p.describe(c))
      .join(' ; ')
      .slice(0, 2500)}`,
  );
}
if (steps.length === 0) console.log(p.text());
await closeAll();
process.exit();
