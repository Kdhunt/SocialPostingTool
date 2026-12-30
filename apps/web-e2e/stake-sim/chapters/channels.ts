/** Connecting texts and Facebook, then building audiences. */
import type { Person } from '../browser';
import { apiUrl } from '../env';
import { as, check, remember, step, world } from '../story';
import { pick } from './directory';

async function openAudience(p: Person, name: string): Promise<void> {
  await p.goto(world.notes[`audience ${name}`] ?? '/audiences');
}

export async function newAudience(
  p: Person,
  unit: string,
  name: string,
  description = '',
): Promise<void> {
  await p.goto('/audiences/new');
  await p.fill('Audience name', name);
  if (description) await p.fill('Description (optional)', description);
  await p.press('button', 'Save');
  if (p.route !== '/audiences/:id')
    throw new Error(`${name} was not saved: ${p.alerts().join(' / ')}`);
  world.notes[`audience ${unit} ${name}`] = p.path;
}

export async function setRules(
  p: Person,
  rules: { min?: number; max?: number; genders?: string[]; roles?: string[] },
): Promise<void> {
  await p.fill('Mode', 'Rules (with optional manual adds)');
  if (rules.min !== undefined) await p.fill('Minimum age', String(rules.min));
  if (rules.max !== undefined) await p.fill('Maximum age', String(rules.max));
  for (const gender of rules.genders ?? []) await p.tick(gender);
  for (const role of rules.roles ?? []) await p.tick(role);
  await p.press('button', 'Save rules');
}

export async function memberCount(p: Person): Promise<number> {
  return Number(/Members \((\d+)\)/.exec(p.main())?.[1] ?? -1);
}

async function link(p: Person, destination: RegExp): Promise<void> {
  const select = p.controls().find((c) => c.id === 'destination-select');
  const option = [...select.options].find((o: any) => destination.test(o.textContent));
  if (!option) throw new Error(`No destination ${String(destination)} to link.`);
  await p.fill('Destination', option.value);
  await p.press('button', 'Link destination');
}

export async function channels(): Promise<void> {
  const admin = await as('aspen.admin');

  await step(
    'sms.connect',
    'An administrator connects the ward’s text-message account',
    async () => {
      await admin.goto('/admin/provider-credentials');
      await admin.fill('Channel', 'Sms');
      await admin.fill('Provider account reference', 'aspen-texts');
      await admin.fill('Credentials JSON', '{accountSid: AC1}');
      await admin.press('button', 'Save credentials');
      check(
        'hard',
        'sms.badjson',
        'A slip in the pasted credentials is explained',
        admin.alerts().length > 0,
        admin.alerts().join(' / ') || 'no message',
      );
      await admin.fill(
        'Credentials JSON',
        '{"accountSid":"ACfictional","authToken":"fictional-token","fromNumber":"+18015550150"}',
      );
      await admin.press('button', 'Save credentials');
      if (!/Sms.*aspen-texts/.test(admin.main())) throw new Error(admin.alerts().join(' / '));
      check(
        'hard',
        'sms.form',
        'Connecting texts asks for the account’s three values in plain fields',
        !admin.main().includes('Credentials JSON'),
        'The form wants hand-typed JSON and a "provider account reference".',
      );
    },
  );
  await step('sms.revoke', 'A mistaken text-message account can be revoked', async () => {
    await admin.fill('Channel', 'Sms');
    await admin.fill('Provider account reference', 'mistake');
    await admin.fill(
      'Credentials JSON',
      '{"accountSid":"ACwrong","authToken":"wrong","fromNumber":"+18015550151"}',
    );
    await admin.press('button', 'Save credentials');
    await admin.press('button', 'Revoke', admin.row('mistake'));
    if (!/Revoked/.test(admin.row('mistake').textContent))
      throw new Error(admin.row('mistake').textContent);
  });

  await step(
    'facebook.oauth',
    'The stake connects its Facebook Page by signing in to Facebook',
    async () => {
      const stake = await as('stake.admin');
      await stake.goto('/admin/facebook-page');
      await stake.press('button', 'Connect Facebook Page');
      const asked = new URL(stake.leftFor);
      if (asked.hostname !== 'www.facebook.com') throw new Error(`Sent to ${stake.leftFor}`);
      // Facebook sends the person back with a code; the site's own rewrite passes that to the API.
      const back = new URL(asked.searchParams.get('redirect_uri') ?? '');
      const callback = `${apiUrl}${back.pathname.replace(/^\/api\/v1/, '')}?code=fictional-code&state=${encodeURIComponent(asked.searchParams.get('state') ?? '')}`;
      await stake.page.goto(callback);
      await stake.goto('/admin/facebook-page?choose=1');
      await stake.press('button', 'Connect this page', stake.row('Fictional Cedar Ridge Stake'));
      if (!/Page id 555000111/.test(stake.main()))
        throw new Error(`${stake.alerts().join(' / ')} ${stake.main().slice(-300)}`);
    },
  );
  await step(
    'facebook.token',
    'The ward connects its Page with a token, disconnects a wrong one',
    async () => {
      await admin.goto('/admin/facebook-page');
      await admin.fill('Page name (optional)', 'Fictional Aspen Ward');
      await admin.fill('Page id', '555000333');
      await admin.fill('Page access token', 'fictional-aspen-token');
      await admin.press('button', 'Save page for this ward');
      await admin.fill('Page name (optional)', 'Wrong page');
      await admin.fill('Page id', '555000999');
      await admin.fill('Page access token', 'fictional-wrong-token');
      await admin.press('button', 'Save page for this ward');
      await admin.press('button', 'Disconnect', admin.row('Wrong page'));
      if (/Wrong page/.test(admin.main())) throw new Error('The wrong page is still connected.');
    },
  );

  await step('destinations', 'The ward sets up where messages go', async () => {
    await admin.goto('/audiences/destinations');
    for (const [name, channel, ref] of [
      ['Ward email', 'Email', ''],
      ['Ward texts', 'SMS', 'aspen-texts'],
      ['Ward Facebook', 'Facebook Page', '555000333'],
      ['Mistyped', 'Email', ''],
    ]) {
      await admin.fill('Name', name ?? '');
      await admin.fill('Channel', channel ?? '');
      await admin.fill('Provider account reference (optional)', ref ?? '');
      await admin.press('button', 'Add destination');
    }
    await admin.press('button', 'Archive', admin.row('Mistyped'));
    if (!/Archived/.test(admin.row('Mistyped').textContent)) throw new Error('Not archived.');
    check(
      'missing',
      'destinations.fix',
      'A mistyped destination can be renamed, or brought back after archiving',
      admin.controls(admin.row('Mistyped')).length > 0,
      'An archived destination has no buttons, and none can be renamed.',
    );
  });

  const groups: [string, Parameters<typeof setRules>[1], RegExp[]][] = [
    ['Everyone', { min: 0 }, [/Ward email/]],
    ['Adults', { min: 18 }, [/Ward email/, /Ward texts/]],
    ['Youth', { min: 11, max: 17 }, [/Ward email/]],
    ['Relief Society', { min: 18, genders: ['Female'] }, [/Ward email/]],
    ['Elders Quorum', { min: 18, genders: ['Male'] }, [/Ward email/]],
    ['Heads of household', { roles: ['Head'] }, [/Ward email/]],
  ];
  for (const [name, rules, destinations] of groups) {
    await step(`audience.${name}`, `An audience for ${name} is built by rules`, async () => {
      await newAudience(admin, 'aspen', name, `Made-up ${name}`);
      await setRules(admin, rules);
      await admin.press('button', 'Preview matches');
      const preview = Number(/Preview: (\d+) match/.exec(admin.main())?.[1] ?? -1);
      await admin.press('button', 'Apply rules');
      const count = await memberCount(admin);
      world.notes[`count ${name}`] = String(count);
      if (count !== preview)
        throw new Error(`Preview promised ${preview}, the audience has ${count}.`);
      if (count === 0) throw new Error('The rule matches nobody.');
      for (const destination of destinations) await link(admin, destination);
    });
  }
  await step('audience.council', 'A ward council audience is picked by hand', async () => {
    await newAudience(admin, 'aspen', 'Ward council');
    for (const name of [
      'Ada Larkspurr',
      'Alder Larkspurr',
      'Barnaby Copperpot',
      'Ephraim Finchley',
    ]) {
      const first = name.split(' ') as [string, string];
      await admin.goto(world.notes['audience aspen Ward council'] ?? '');
      await pick(admin, /member to add/i, name).catch(async () =>
        pick(admin, /member to add/i, first[0]),
      );
      await admin.press('button', 'Add member');
    }
    const count = await memberCount(admin);
    if (count < 3) throw new Error(`${count} members after adding four.`);
    await admin.press(
      'button',
      'Remove',
      admin.document.querySelector('#members-heading').closest('section'),
    );
    if ((await memberCount(admin)) !== count - 1) throw new Error('Removing a member did nothing.');
    await link(admin, /Ward email/);
    await link(admin, /Ward texts/);
    await admin.press('button', 'Unlink', admin.row(/Ward texts/));
    if (/Destinations \(2\)/.test(admin.main())) throw new Error('Unlinking did nothing.');
  });
  await step('audience.facebook', 'An audience posts to the ward’s Facebook Page', async () => {
    await newAudience(admin, 'aspen', 'Facebook followers');
    await link(admin, /Ward Facebook/);
  });
  await step(
    'audience.retire',
    'An unused audience is renamed, archived, brought back and deleted',
    async () => {
      await newAudience(admin, 'aspen', 'Practice group');
      await admin.fill('Name', 'Practice group two');
      await admin.press('button', 'Save');
      const told = admin.alerts().join(' / ');
      check(
        'hard',
        'audience.told',
        'Saving an audience says it was saved',
        /saved|updated/i.test(told),
        told || 'no message',
      );
      await admin.press('button', 'Archive');
      await admin.press('button', 'Restore');
      await admin.press('button', 'Delete permanently');
      await admin.goto('/audiences');
      if (/Practice group/.test(admin.main())) throw new Error('It is still listed.');
    },
  );
  await step(
    'audience.delete.used',
    'Deleting an audience that is in use is refused with a reason',
    async () => {
      await openAudience(admin, 'aspen Adults');
      await admin.press('button', 'Delete permanently');
      if (admin.route !== '/audiences/:id' || admin.alerts().length === 0)
        throw new Error(`${admin.path}: ${admin.alerts().join(' / ')}`);
    },
  );

  for (const [unit, name] of [
    ['birch', 'All members'],
    ['canyon', 'All members'],
    ['dogwood', 'All members'],
    ['stake', 'Stake leaders'],
    ['juniper', 'Stake leaders'],
  ] as const) {
    await step(`audience.${unit}`, `${unit} sets up email and an audience`, async () => {
      const p = await as(`${unit}.admin`);
      await p.goto('/audiences/destinations');
      await p.fill('Name', 'Email');
      await p.fill('Channel', 'Email');
      await p.press('button', 'Add destination');
      await newAudience(p, unit, name);
      await setRules(p, { min: 0 });
      await p.press('button', 'Apply rules');
      await link(p, /Email/);
    });
  }
  await step('audience.stakewide', 'A stake can send to the members of its wards', async () => {
    const stake = await as('stake.admin');
    await stake.goto(world.notes['audience stake Stake leaders'] ?? '');
    const reach = await memberCount(stake);
    if (reach < 20)
      throw new Error(
        `The stake's audience can only hold the ${reach} people typed into the stake itself. Its wards hold over 80, and the stake has no way to include them.`,
      );
  });
  remember();
}
