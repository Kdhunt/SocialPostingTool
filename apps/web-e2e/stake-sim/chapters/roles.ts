/** Every role opens every page: what they can reach, what they are refused, and whether a link they are shown lets them down. */
import type { Person } from '../browser';
import { PAGES } from '../pages';
import { as, check, remember, step, visitor, world } from '../story';

const REFUSED = /doesn’t include access/;

export function address(page: string): string {
  const note = (start: string): string =>
    Object.entries(world.notes).find(([k]) => k.startsWith(start))?.[1] ?? '/';
  const examples: Record<string, string> = {
    '/directory/people/:id': note('id ada.bramblewick@aspen'),
    '/audiences/:id': note('audience aspen Adults'),
    '/campaigns/:id': note('campaign Ward temple night'),
    '/bulletins/:id': note('bulletin Aspen News W01'),
    '/directory/households/:id': world.notes.household ?? '/directory/households',
    '/:unit': '/aspenward',
    '/:unit/:bulletin': `/aspenward/${note('bulletin Aspen News W01').split('/').pop()}`,
  };
  return examples[page] ?? page;
}

async function tour(p: Person, who: string): Promise<string[]> {
  const line: string[] = [];
  const refusals: string[] = [];
  for (const page of PAGES) {
    await p.goto(address(page));
    const landed = p.route;
    const refusal = REFUSED.test(p.text());
    line.push(
      `${page} ${landed === page ? (refusal ? 'refused on the page' : 'opened') : `sent to ${landed}`}`,
    );
    for (const tab of p.names('tab')) await p.press('tab', tab);
    if (landed === page && refusal) refusals.push(page);
  }
  check(
    'hard',
    `roles.${who}.refusals`,
    `${who} is not left on a page that only says no`,
    refusals.length === 0,
    `By address, these open with their search box or form and then say "Your role doesn’t include access to this": ${refusals.join(', ')}`,
  );
  await p.goto('/');
  const links = [...p.document.querySelectorAll('nav a')].map(
    (a: any) => a.getAttribute('href') as string,
  );
  for (const href of new Set(links)) {
    await p.goto(href);
    if (REFUSED.test(p.text()) || (p.path !== href && !p.path.startsWith(href)))
      check(
        'broke',
        `roles.${who}.menu.${href}`,
        `Each menu item ${who} is shown opens`,
        false,
        `${href} ends at ${p.path}`,
      );
  }
  world.notes[`menu ${who}`] = [...new Set(links)].join(' ');
  return line;
}

export async function roles(): Promise<void> {
  const admin = await as('aspen.admin');
  await admin.goto('/directory/households');
  world.notes.household =
    admin
      .controls(admin.document.querySelector('.app-shell__main'))
      .map((c) => c.getAttribute('href') ?? '')
      .find((h) => /households\/[0-9a-f]/.test(h)) ?? '';
  for (const who of [
    'aspen.admin',
    'aspen.comms',
    'aspen.writer',
    'aspen.viewer',
    'stake.admin',
    'region.admin',
    'district.admin',
    'operator',
  ]) {
    await step(`roles.${who}`, `${who} opens each page`, async () => {
      const p = await as(who);
      world.notes[`tour ${who}`] = (await tour(p, who)).join('\n');
      await p.goto('/');
      await p.press('button', 'Sign out');
      if (!p.path.startsWith('/login')) throw new Error(`Signing out ends at ${p.path}`);
    });
  }
  await step(
    'roles.visitor',
    'Someone not signed in is sent to sign in, and only sees the public pages',
    async () => {
      const p = await visitor('stranger');
      for (const page of PAGES) {
        await p.goto(address(page));
        const isOpen = [
          '/login',
          '/forgot-password',
          '/reset-password',
          '/verify-email',
          '/:unit',
          '/:unit/:bulletin',
        ].includes(page);
        if (!isOpen && !p.path.startsWith('/login')) throw new Error(`${page} opened at ${p.path}`);
      }
      await p.goto('/nosuchward');
      if (!/not found/i.test(p.text())) throw new Error(p.text().slice(0, 200));
    },
  );
  remember();
}
