/** The controls nobody needed in six ordinary months, so that every one has been tried. */
import type { Person } from '../browser';
import { draft } from '../campaigns';
import { PAGES } from '../pages';
import { as, check, remember, step, visitor, world } from '../story';
import { userRow } from './accounts';
import { openTab, pick } from './directory';
import { address } from './roles';

const DEAD_END = /not found|doesn’t include access|something went wrong/i;

const followed = new Set<string>();

/** Presses one link of each kind on each page this person can open, unless someone before them did. The menu is tried in the roles chapter. */
async function followLinks(p: Person, who: string): Promise<void> {
  const lost: string[] = [];
  for (const page of PAGES) {
    await p.goto(address(page));
    if (p.route !== page || DEAD_END.test(p.text())) continue;
    for (const [kind, name] of p.linkKinds()) {
      if (followed.has(`${page} ${kind}`)) continue;
      followed.add(`${page} ${kind}`);
      await p.goto(address(page));
      if (!p.has('link', name)) continue;
      await p.press('link', name);
      if (DEAD_END.test(p.text())) lost.push(`"${name}" on ${page} ends at ${p.path}`);
    }
  }
  check(
    'broke',
    `corners.links.${who}`,
    `The links ${who} is offered lead somewhere`,
    lost.length === 0,
    lost.join('; '),
  );
}

export async function corners(): Promise<void> {
  const admin = await as('aspen.admin');

  await step(
    'corners.household',
    'A household is found, corrected throughout, retired and brought back',
    async () => {
      await admin.goto('/directory/households');
      await admin.fill('Search by name or address', 'Ivywright');
      await admin.press('link', /^Ivywright household/);
      const path = admin.path;
      await admin.fill('Name', 'Ivywright-Fern household');
      await admin.fill('City', 'Fictionville');
      await admin.fill('State', 'CO');
      await admin.fill('Postal code', '80001');
      await admin.press('button', 'Save');
      await admin.goto(path);
      const kept = ['#edit-name', '#edit-city', '#edit-state', '#edit-postal-code'].map(
        (id) => admin.document.querySelector(id).value,
      );
      if (kept.join('|') !== 'Ivywright-Fern household|Fictionville|CO|80001')
        throw new Error(`Kept: ${kept.join(', ')}`);
      await admin.press('button', 'Mark inactive');
      await admin.goto('/directory/households');
      if (admin.has('link', /^Ivywright-Fern/))
        throw new Error('Still listed among active households.');
      await admin.tick('Include inactive households');
      await admin.press('link', /^Ivywright-Fern/);
      await admin.press('button', 'Mark active');
      if (!admin.has('button', 'Mark inactive')) throw new Error(admin.alerts().join(' / '));
    },
  );

  await step(
    'corners.person',
    'Someone moves to another household, and their first name and gender are corrected',
    async () => {
      const [path, member] =
        Object.entries(world.members).find(
          ([, m]) => m.ward === 'aspen' && m.active && /Copperpot/.test(m.name),
        ) ?? [];
      if (!path || !member) throw new Error('No Copperpots.');
      await admin.goto(path);
      await admin.fill('First name', 'Corrected');
      await admin.fill('Gender', 'Not specified');
      await admin.press('button', 'Save profile');
      await openTab(admin, /Household/);
      await pick(admin, /^Choose a household/, 'Marrowby household');
      await admin.press('button', 'Clear');
      await pick(admin, /^Choose a household/, 'Marrowby household');
      await admin.tick('End other current household memberships');
      await admin.press('button', 'Add to household');
      if (!/Ended/.test(admin.row(/Copperpot household/).textContent))
        throw new Error('They are still in the old household too.');
      await admin.press('button', 'End membership', admin.row(/Marrowby household/));
      if (admin.has('button', 'End membership')) throw new Error('The membership did not end.');
      await admin.goto(path);
      if (!admin.main().includes('Corrected Copperpot'))
        throw new Error(admin.main().slice(0, 200));
    },
  );
  await step('directory.more', 'The clerk pages through the whole directory', async () => {
    await admin.goto('/directory');
    for (let i = 0; i < 6 && admin.has('button', 'Show more people'); i += 1)
      await admin.press('button', 'Show more people');
    const listed = new Set(
      [...admin.document.querySelectorAll('.app-shell__main li a')].map((a: any) =>
        a.getAttribute('href'),
      ),
    );
    const missing = Object.entries(world.members).filter(
      ([path, m]) => m.ward === 'aspen' && m.active && !listed.has(path),
    );
    if (missing.length > 0)
      throw new Error(`Never listed: ${missing.map(([, m]) => m.name).join(', ')}`);
  });

  await step(
    'corners.audiences',
    'An audience is searched for, archived, found again and its rules changed',
    async () => {
      await admin.goto('/audiences');
      await admin.fill('Search by name', 'Youth');
      await admin.press('button', 'Search');
      if (admin.has('link', /^Adults/)) throw new Error('The search did nothing.');
      await admin.press('link', /^Youth/);
      await admin.press('button', 'Archive');
      await admin.goto('/audiences');
      if (admin.has('link', /^Youth/)) throw new Error('Archived, and still listed.');
      await admin.tick('Include archived');
      await admin.press('button', 'Search');
      await admin.press('link', /^Youth/);
      await admin.press('button', 'Restore');
      await admin.tick('Member');
      await admin.tick('Not specified');
      await admin.press('button', 'Preview matches');
      if (!/Preview: \d+ match/.test(admin.main())) throw new Error(admin.alerts().join(' / '));
      await admin.goto('/audiences');
      await admin.press('link', 'Create audience');
      await admin.fill('Audience name', 'Made by mistake');
      await admin.press('button', /^(Save|Create)/);
      admin.dialogs = [];
      await admin.press('button', 'Delete permanently');
      if (admin.dialogs.length === 0) throw new Error('Deleted for good without asking.');
      if (admin.path !== '/audiences') throw new Error(admin.alerts().join(' / '));
    },
  );

  await step(
    'corners.campaign',
    'A draft is renamed, loses an audience, and gets its own email and Facebook wording',
    async () => {
      const p = await as('aspen.comms');
      const path = await draft(p, {
        name: 'Working title',
        message: 'SIM-Z Draft.',
        audiences: [{ name: 'Ward council' }, { name: 'Facebook followers' }],
      });
      await p.goto(path);
      await p.fill('Campaign name', 'Final title');
      await p.press('button', 'Save name');
      await p.press('button', 'Remove', p.row('Ward council'));
      await openTab(p, /Content/);
      for (const [channel, text] of [
        ['Email', 'SIM-Z By email.'],
        ['FacebookPage', 'SIM-Z On Facebook.'],
      ] as const) {
        const block = p.document.querySelector(`#channel-${channel}`).closest('.channel-block');
        await p.fill(/./, text, block);
        await p.press('button', 'Save', block);
      }
      await p.goto(path);
      if (!p.text().includes('Final title')) throw new Error('The new name is not kept.');
      if (p.main().includes('Remove Ward council')) throw new Error('The audience is still there.');
      await openTab(p, /Content/);
      const kept = p.controls().filter((c) => /^SIM-Z (By|On)/.test(c.value ?? '')).length;
      if (kept !== 2) throw new Error(`${kept} of 2 channel texts are kept.`);
    },
  );

  await step(
    'corners.cancel',
    'Every form that can be opened can be closed again without saving',
    async () => {
      await admin.goto('/admin/users');
      for (const button of ['Change email', 'Set password', 'Edit roles']) {
        await admin.press('button', button, userRow(admin, 'aspen.viewer'));
        await admin.press('button', 'Cancel');
      }
      if (admin.has('button', 'Cancel')) throw new Error('A form is still open.');
      const operator = await as('operator');
      await operator.goto('/admin/wards');
      await operator.press('button', 'New unit');
      await operator.press('button', 'Cancel');
      if (operator.has('button', 'Cancel')) throw new Error('The new unit form is still open.');
      const stake = await as('stake.admin');
      await stake.goto('/admin/units');
      await stake.press('button', /^(New unit|Add ward|New ward)$/);
      await stake.press('button', 'Cancel');
    },
  );

  for (const who of [
    'aspen.admin',
    'aspen.comms',
    'aspen.writer',
    'aspen.viewer',
    'stake.admin',
    'operator',
  ]) {
    await followLinks(await as(who), who);
  }
  await followLinks(await visitor(), 'a visitor');
  remember();
}
