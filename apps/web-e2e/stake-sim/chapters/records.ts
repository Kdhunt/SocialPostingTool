/** The clerk's everyday work: finding, correcting and retiring records. Uses the Aspen ward. */
import type { Person } from '../browser';
import { as, check, remember, step, world } from '../story';
import { addContact, addPerson, openTab, pick } from './directory';

export async function records(): Promise<void> {
  const clerk = await as('aspen.admin');

  await step('directory.list', 'The clerk can reach every member from the list', async () => {
    await clerk.goto('/directory');
    const listed = new Set(
      [...clerk.document.querySelectorAll('.app-shell__main li a')].map((a: any) =>
        a.getAttribute('href'),
      ),
    );
    const typedIn = Object.entries(world.notes).filter(
      ([k, v]) => k.startsWith('id ') && k.includes('@aspen.') && v,
    ).length;
    const saysMore = /more|page|showing|of \d+|narrow|next/i.test(clerk.main());
    if (typedIn > listed.size && !saysMore)
      throw new Error(
        `${listed.size} people are listed, at least ${typedIn} were typed in, and nothing says the list is cut short.`,
      );
  });
  const find = async (query: string): Promise<string[]> => {
    await clerk.goto('/directory');
    await clerk.fill('Search by name', query);
    await clerk.press('button', 'Search');
    return clerk
      .find('link', new RegExp(query.split(' ')[0] ?? query, 'i'))
      .map((a) => a.textContent.trim());
  };
  check(
    'broke',
    'directory.search.last',
    'Searching a surname finds the family',
    (await find('Wrenfield')).length > 0,
    clerk.main().slice(0, 200),
  );
  check(
    'hard',
    'directory.search.full',
    'Searching a full name finds the person',
    (await find('Ada Bramblewick')).length > 0,
    clerk.main().slice(-160),
  );
  const barney = await find('Barney');
  check(
    'hard',
    'directory.preferred',
    'Someone with a preferred name is still listed with their surname',
    barney.some((n) => / /.test(n)),
    `Listed as ${barney.join(', ') || 'nothing'}`,
  );
  await clerk.fill('Search by name', 'Peñablanca');
  await clerk.press('button', 'Search');
  check(
    'broke',
    'directory.search.accent',
    'A name with an accent can be found',
    clerk.main().includes('Peñablanca'),
    clerk.main().slice(-200),
  );
  await clerk.fill('Search by name', 'Penablanca');
  await clerk.press('button', 'Search');
  check(
    'hard',
    'directory.search.plain',
    'A name with an accent is found when typed without it',
    clerk.main().includes('Peñablanca'),
    clerk.main().slice(-200),
  );

  await step(
    'directory.households.same',
    'Two families with the same surname can be told apart when choosing a household',
    async () => {
      await clerk.goto(await somebody(clerk));
      await openTab(clerk, /Household/);
      const names = clerk
        .find('option', /household/)
        .map((o) => o.textContent.replace(/\s+/g, ' ').trim());
      const doubles = names.filter((n, i) => names.indexOf(n) !== i);
      if (doubles.length > 0)
        throw new Error(
          `The list shows "${doubles[0]}" twice with nothing else, so a person can be put in the wrong home.`,
        );
    },
  );

  let path = '';
  await step('person.typos', 'Mistakes in a new record are explained', async () => {
    await clerk.goto('/directory/people/new');
    await clerk.press('button', 'Save');
    check(
      'hard',
      'person.blank',
      'A blank name is explained',
      clerk.path.endsWith('/new') &&
        /name/i.test(`${clerk.alerts().join(' ')} ${clerk.items('.field__error').join(' ')}`),
      `${clerk.alerts().join(' / ')} ${clerk.items('.field__error').join(' / ')}`,
    );
    await clerk.fill('First name', 'Tomorrow');
    await clerk.fill('Last name', 'Fictional');
    await clerk.fill(/^Date of birth/, '2091-01-01');
    await clerk.press('button', 'Save');
    check(
      'hard',
      'person.future',
      'A birth date in the future is refused',
      clerk.path.endsWith('/new'),
      `Saved: ${clerk.path}`,
    );
  });
  await step('person.new', 'A new move-in is added', async () => {
    path = await addPerson(clerk, {
      first: 'Prudence',
      last: 'Moveworthy',
      gender: 'Female',
      age: 40,
      birthdayIn: 50,
      email: 'prudence@aspen.example.test',
    });
    await openTab(clerk, /Contact/);
    await clerk.fill('Type', 'Email');
    await clerk.fill('Value', 'not an email');
    await clerk.press('button', 'Add contact method');
    check(
      'hard',
      'contact.bademail',
      'A mistyped email is explained',
      /email/i.test(clerk.alerts().join(' ')),
      clerk.alerts().join(' / ') || clerk.main().slice(-200),
    );
    await clerk.fill('Type', 'Phone');
    await clerk.fill('Value', '12');
    await clerk.press('button', 'Add contact method');
    check(
      'hard',
      'contact.badphone',
      'A mistyped phone number is explained',
      /phone/i.test(clerk.alerts().join(' ')),
      clerk.alerts().join(' / ') || clerk.main().slice(-200),
    );
    await clerk.goto(path);
    await openTab(clerk, /Contact/);
    await addContact(clerk, 'Email', 'prudence@aspen.example.test', 'Grant');
    await addContact(clerk, 'Phone', '(801) 555-0198', 'Grant');
  });
  await step(
    'person.duplicate',
    'Typing in someone who is already there brings a warning',
    async () => {
      clerk.dialogs = [];
      await addPerson(clerk, {
        first: 'Prudence',
        last: 'Moveworthy',
        gender: 'Female',
        age: 40,
        birthdayIn: 50,
      });
      const twin = clerk.path;
      const warned = /already/i.test(`${clerk.text()} ${clerk.dialogs.join(' ')}`);
      await clerk.press('button', 'Mark inactive');
      if (world.members[twin]) (world.members[twin] as { active: boolean }).active = false;
      if (!warned)
        throw new Error(
          `A second identical record was saved without a word (${twin === path ? 'same' : 'different'} record).`,
        );
    },
  );
  await step('person.edit', 'The clerk corrects a name, a gender and a birth date', async () => {
    await clerk.goto(path);
    await clerk.fill('Last name', 'Moveworthy-Jones');
    await clerk.fill('Preferred name', 'Pru');
    await clerk.fill('Date of birth', '1985-04-04');
    await clerk.press('button', 'Save profile');
    const told = clerk.alerts().join(' / ');
    check(
      'hard',
      'person.edit.told',
      'Saving a profile says it was saved',
      /saved|updated/i.test(told),
      told || 'no message',
    );
    await clerk.goto(path);
    const last = clerk.document.querySelector('#edit-last-name').value;
    if (last !== 'Moveworthy-Jones') throw new Error(`The surname is ${last}.`);
    await clerk.fill('Preferred name', '');
    await clerk.press('button', 'Save profile');
    await clerk.goto(path);
    check(
      'broke',
      'person.clearpreferred',
      'A preferred name can be taken off again',
      clerk.document.querySelector('#edit-preferred-name').value === '',
      `Still ${clerk.document.querySelector('#edit-preferred-name').value}`,
    );
  });
  await step(
    'person.consent',
    'Consent is recorded, refused, and a contact is removed',
    async () => {
      await clerk.goto(path);
      await openTab(clerk, /Contact/);
      await clerk.press('button', 'Deny', clerk.row('prudence@aspen'));
      if (!/Denied/.test(clerk.row('prudence@aspen').textContent))
        throw new Error(clerk.row('prudence@aspen').textContent);
      await clerk.press('button', 'Grant', clerk.row('prudence@aspen'));
      await clerk.press('button', 'Remove', clerk.row(/555-?0198|5550198/));
      if (/5550198|555-0198/.test(clerk.main()))
        throw new Error('The phone number is still listed.');
    },
  );
  await step('person.family', 'The clerk links a family', async () => {
    await clerk.goto(path);
    await openTab(clerk, /Family/);
    await pick(clerk, /related person/i, 'Ada Larkspurr');
    await clerk.fill('Relationship', 'Parent');
    await clerk.press('button', 'Add relationship');
    if (!/Parent of/.test(clerk.main())) throw new Error(clerk.alerts().join(' / '));
    const other = clerk.find('link', /Ada Larkspurr/)[0].getAttribute('href');
    await clerk.goto(other);
    await openTab(clerk, /Family/);
    check(
      'hard',
      'person.family.bothways',
      "A relationship shows on both people's records",
      /Moveworthy/.test(clerk.main()),
      'The other person’s Family tab shows nothing.',
    );
    await clerk.goto(path);
    await openTab(clerk, /Family/);
    await clerk.press('button', 'End relationship');
    if (/Parent of/.test(clerk.main())) throw new Error('The relationship is still listed.');
  });
  await step('household.edit', 'The clerk corrects a household', async () => {
    await clerk.goto('/directory/households');
    await clerk.press('link', /^Wrenfield household/);
    const labels = clerk
      .controls(clerk.document.querySelector('.app-shell__main'))
      .map((c) => clerk.describe(c))
      .join(' ');
    check(
      'missing',
      'household.state',
      'A household’s state and postcode can be corrected',
      /State/.test(labels) && /Postal/.test(labels),
      'The form for a new household asks for them; the edit form has only name, address and city.',
    );
    await clerk.fill('Address', '9 E Fictional Court');
    await clerk.press('button', 'Save');
    await clerk.goto(clerk.path);
    check(
      'broke',
      'household.address',
      'A corrected address is kept',
      clerk.document.querySelector('#edit-address').value === '9 E Fictional Court',
      clerk.document.querySelector('#edit-address').value,
    );
    await clerk.fill('Address', '');
    await clerk.press('button', 'Save');
    await clerk.goto(clerk.path);
    check(
      'broke',
      'household.clear',
      'An address can be cleared',
      clerk.document.querySelector('#edit-address').value === '',
      `Still "${clerk.document.querySelector('#edit-address').value}" after saving it empty.`,
    );
    await clerk.press('button', 'Mark inactive');
    check(
      'missing',
      'household.restore',
      'A household marked inactive by mistake can be brought back',
      clerk.has('button', /active|restore/i),
      'There is no button for it, and the household list has no way to show inactive ones.',
    );
  });
  await step(
    'person.inactive',
    'Someone who moved away is marked inactive, found again, and restored',
    async () => {
      await clerk.goto(path);
      await clerk.press('button', 'Mark inactive');
      await clerk.goto('/directory');
      await clerk.fill('Search by name', 'Moveworthy');
      await clerk.press('button', 'Search');
      if (clerk.find('link', /Moveworthy-Jones/).length > 0)
        throw new Error('Still listed among active members.');
      await clerk.tick('Include inactive members');
      await clerk.press('button', 'Search');
      await clerk.press('link', /Moveworthy-Jones/);
      await clerk.press('button', 'Mark active');
    },
  );

  for (const role of ['comms', 'writer', 'viewer']) {
    await step(
      `minor.${role}`,
      `A ${world.accounts[`aspen.${role}`]?.role} can't see a child's contact details or birth date`,
      async () => {
        const p = await as(`aspen.${role}`);
        await p.goto('/directory');
        if (/doesn’t include access/.test(p.main())) return;
        await p.fill('Search by name', 'Poppy');
        await p.press('button', 'Search');
        await p.press('link', /^Poppy/);
        const text = await allTabs(p);
        if (/poppy\.[a-z]+@/.test(text) || p.document.querySelector('#edit-dob'))
          throw new Error(`Shown: ${text.slice(0, 300)}`);
        // Contributors keep the directory, so only the other two are read-only here.
        if (role !== 'writer')
          check(
            'broke',
            `person.readonly.${role}`,
            `A ${p.role} can't change a member's record`,
            !p.has('button', 'Save profile'),
            'Save profile is offered',
          );
      },
    );
  }
  await step(
    'minor.save',
    'A contributor who saves a child’s record neither sees nor erases what is hidden from them',
    async () => {
      const child =
        Object.entries(world.members)
          .filter(([, m]) => m.ward === 'aspen' && m.email)
          .sort(([, a], [, b]) => b.born.localeCompare(a.born))[0]?.[0] ?? '';
      const p = await as('aspen.writer');
      await p.goto(child);
      await p.press('button', 'Save profile');
      const shown = await allTabs(p);
      check(
        'broke',
        'minor.save.leak',
        'Saving does not reveal the child’s email or birth date',
        !shown.includes(world.members[child]?.email ?? '@') &&
          !p.document.querySelector('#edit-dob'),
        'After pressing Save profile, the hidden email address and birth date appear.',
      );
      const admin = await as('aspen.admin');
      await admin.goto(child);
      const born = admin.document.querySelector('#edit-dob')?.value;
      if (born !== world.members[child]?.born)
        throw new Error(
          `The birth date was ${world.members[child]?.born}; now it is ${born || 'empty'}. The child no longer counts as a minor.`,
        );
    },
  );
  remember();
}

async function allTabs(p: Person): Promise<string> {
  let text = p.main();
  for (const tab of [/Contact/, /Household/, /Family/, /Profile/]) {
    await openTab(p, tab);
    text += p.main();
  }
  return text;
}

async function somebody(p: Person): Promise<string> {
  await p.goto('/directory');
  return p.document.querySelector('.app-shell__main li a').getAttribute('href');
}
