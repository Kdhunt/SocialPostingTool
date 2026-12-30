/** The controls nobody needed in six ordinary months, so that every one has been tried. */
import type { Person } from '../browser';
import { draft } from '../campaigns';
import { PAGES } from '../pages';
import { as, check, outside, remember, step, until, visitor, world } from '../story';
import { userRow } from './accounts';
import { openTab, pick } from './directory';
import { address } from './roles';

const DEAD_END = /not found|doesn’t include access|something went wrong/i;

const followed = new Set<string>();

/** Presses one link of each kind on each page this person can open, tab by tab, unless someone before them did. */
async function followLinks(p: Person, who: string): Promise<void> {
  const lost: string[] = [];
  for (const page of PAGES) {
    await p.goto(address(page));
    if (p.route !== page || DEAD_END.test(p.text())) continue;
    const tabs = p.names('tab');
    for (const tab of tabs.length > 0 ? tabs : ['']) {
      if (tab) await p.press('tab', tab);
      for (const [kind, name] of p.linkKinds(page === '/')) {
        if (followed.has(`${page} ${kind}`)) continue;
        followed.add(`${page} ${kind}`);
        await p.goto(address(page));
        if (tab) await p.press('tab', tab);
        if (!p.has('link', name)) continue;
        await p.press('link', name);
        if (DEAD_END.test(p.text())) lost.push(`"${name}" on ${page} ends at ${p.path}`);
        await p.goto(address(page));
        if (tab) await p.press('tab', tab);
      }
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

  await step('corners.membership', 'Someone can belong to two households at once', async () => {
    const path = Object.entries(world.members).find(
      ([, m]) => m.ward === 'aspen' && m.active && /Hazelnook/.test(m.name),
    )?.[0];
    await admin.goto(path ?? '');
    await openTab(admin, /Household/);
    await pick(admin, /^Choose a household/, 'Marrowby household');
    await admin.tick('End other current household memberships', false);
    await admin.press('button', 'Add to household');
    if (admin.find('button', 'End membership').length !== 2)
      throw new Error(admin.main().slice(-300));
  });
  await step(
    'corners.audience.member',
    'An audience is described, and a picked person can be unpicked',
    async () => {
      await admin.goto(world.notes['audience aspen Ward council'] ?? '');
      await admin.fill('Description', 'Leaders who meet on Sunday');
      await admin.press('button', /^Save/);
      if (!/Audience saved/.test(admin.alerts().join(' ')))
        throw new Error(admin.alerts().join(' / ') || 'no message');
      await pick(admin, /person|member/i, 'Ada Larkspurr');
      await admin.press('button', 'Clear');
    },
  );
  await step(
    'corners.editor',
    'Every tool of the bulletin editor changes the text, and undo takes it back',
    async () => {
      const p = await as('aspen.comms');
      await p.goto('/bulletins');
      await p.press('button', 'New bulletin');
      for (let i = 0; i < 3; i += 1) await p.press('button', 'Add section');
      const boxes = (): any[] =>
        [...p.document.querySelectorAll('form > fieldset')].filter((b: any) =>
          /^\s*Section/.test(b.querySelector('legend')?.textContent ?? ''),
        );
      const box = boxes()[0];
      const text = box.querySelector('[contenteditable="true"]');
      p.promptAnswer = 'https://links.example.test/';
      await p.write('Words to format', box);
      const dead: string[] = [];
      for (const tool of [
        'B Bold',
        'I Italic',
        'U Underline',
        'Heading',
        'Bullets',
        'Numbers',
        'Link',
        'Undo',
        'Redo',
      ]) {
        if (!/Undo|Redo/.test(tool)) text.editor.commands.selectAll();
        const before = text.editor.getHTML();
        await p.press('button', tool, box);
        if (text.editor.getHTML() === before) dead.push(tool);
      }
      text.editor.commands.focus('end');
      await p.press('button', 'Table', box);
      for (const tool of p
        .names('button')
        .filter((name) => /^[+−] (Row|Column)$|^Remove table$/.test(name))) {
        const before = text.editor.getHTML();
        await p.press('button', tool, box);
        if (text.editor.getHTML() === before) dead.push(tool);
      }
      if (dead.length > 0) throw new Error(`These do nothing: ${dead.join(', ')}`);
      await p.fill('Heading', 'First', boxes()[0]);
      await p.fill('Heading', 'Second', boxes()[1]);
      await p.press('button', 'Move up', boxes()[1]);
      await p.press('button', 'Remove', boxes()[2]);
      await p.fill('Column', 'Side', boxes()[1]);
      await p.fill('Language', 'es');
      const order = boxes().map(
        (b) => p.controls(b).find((c) => /heading/i.test(c.id ?? ''))?.value,
      );
      if (order.join() !== 'Second,First') throw new Error(`The order is ${order.join(', ')}`);
      p.dialogs = [];
      await p.press('button', 'Print or save as PDF');
      if (!p.dialogs.includes('[print]')) throw new Error('Print does nothing.');
    },
  );
  await step(
    'corners.units',
    'The stake and the operator help a locked-out administrator, and move a ward',
    async () => {
      for (const [who, page, unit, name] of [
        ['stake.admin', '/admin/units', 'canyon', 'Fictional Canyon Ward'],
        ['operator', '/admin/wards', 'birch', 'Fictional Birch Ward'],
      ] as const) {
        const p = await as(who);
        await p.goto(page);
        const row = (): any => p.row(name, 'li');
        const open = async (): Promise<void> => {
          if (!p.has('button', 'Save path')) await p.press('button', 'Manage', row());
        };
        await open();
        const before = outside('email').length;
        await p.press('button', 'Email reset link', row());
        await until('the reset email', () => outside('email').length > before);
        await open();
        const account = world.accounts[`${unit}.admin`];
        if (!account) throw new Error(`No ${unit}.admin.`);
        await p.fill(new RegExp(`^Set password for ${unit}`), `Fictional-${unit}-Again-1`, row());
        await p.press('button', 'Set password', row());
        if (p.problems().length > 0) throw new Error(p.problems().join(' / '));
        account.password = `Fictional-${unit}-Again-1`;
        await as(`${unit}.admin`);
        await open();
        await p.fill(new RegExp(`^Public page path for ${name}`), `${unit}corner`, row());
        await p.press('button', 'Save path', row());
        if (p.problems().length > 0) throw new Error(p.problems().join(' / '));
        if (p.has('button', 'Close')) await p.press('button', 'Close', row());
      }
      const operator = await as('operator');
      await operator.goto('/admin/wards');
      await operator.press('button', 'Manage', operator.row('Fictional Birch Ward', 'li'));
      await operator.fill(
        'New sign-in code',
        'BIRCH-03',
        operator.row('Fictional Birch Ward', 'li'),
      );
      await operator.press(
        'button',
        'Change sign-in code',
        operator.row('Fictional Birch Ward', 'li'),
      );
      (world.units.birch as { code: string }).code = 'BIRCH-03';
      remember();
      await as('birch.comms');
    },
  );
  await step(
    'corners.folds',
    'Folded parts open, and a finished batch shows who got the message',
    async () => {
      await admin.goto('/admin/provider-credentials');
      await admin.press('button', 'Example JSON shapes');
      await admin.fill('Expires at (optional)', '2030-01-01T09:00');
      const p = await as('aspen.comms');
      const path = await draft(p, {
        name: 'Folds',
        message: 'SIM-Y Folds.',
        audiences: [{ name: 'Ward council' }],
      });
      await p.goto(path);
      await openTab(p, /Content/);
      await p.press('button', 'Images & assets');
      await p.press('button', 'Generate image with AI');
      await p.press(
        'button',
        'Clear',
        p.document.querySelector('#channel-Email').closest('.channel-block'),
      );
      await p.goto(world.notes['campaign Ward temple night'] ?? '');
      await openTab(p, /Approve/);
      await p.press('button', /^Batch/);
      if (!/Recipients in this batch/.test(p.main())) throw new Error(p.main().slice(-300));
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
