/** Twenty-six weeks of ordinary use: a bulletin every Sunday, a message every week, people coming and going. */
import type { Person } from '../browser';
import {
  choose,
  decide,
  draft,
  localIn,
  received,
  schedule,
  sendNow,
  status,
  submit,
} from '../campaigns';
import {
  as,
  closeAll,
  check,
  expected,
  goToDay,
  outside,
  remember,
  step,
  visitor,
  world,
} from '../story';
import { userRow } from './accounts';
import { addContact, addPerson, openTab } from './directory';

const TOPICS = [
  'Building cleaning',
  'Youth activity',
  'Ministering reminder',
  'Ward choir',
  'Temple trip',
  'Food drive',
  'Linger longer',
  'Stake conference',
];

export async function newBulletin(
  p: Person,
  title: string,
  sections: { heading: string; text: string }[],
): Promise<string> {
  await p.goto('/bulletins');
  await p.press('button', 'New bulletin');
  await p.fill('Title', title);
  await p.fill(/^Line above/, 'Fictional Aspen Ward');
  for (const [i, section] of sections.entries()) {
    await p.press(
      'button',
      i === 1 && p.has('button', 'Add side-column section')
        ? 'Add side-column section'
        : 'Add section',
    );
    const boxes = p.document.querySelectorAll('form > fieldset');
    const box = [...boxes]
      .filter((b: any) => /^\s*Section/.test(b.querySelector('legend')?.textContent ?? ''))
      .pop();
    await choose1(p, box, /^(?!None)/);
    await p.fill('Heading', section.heading, box);
    await p.fill(/^Subheading/, 'Sunday 10:00 AM', box);
    await p.write(section.text, box);
  }
  await p.press('button', 'Save');
  if (/unsaved/.test(p.main().slice(0, 200)))
    throw new Error(`Not saved: ${p.problems().join(' / ')}`);
  world.notes[`bulletin ${title}`] = p.path;
  return p.path;
}

async function choose1(p: Person, box: any, want: RegExp): Promise<void> {
  const select = p.controls(box).find((c) => c.tagName === 'SELECT');
  const option = [...select.options].find((o: any) => want.test(o.textContent.trim()));
  await p.fill('Organization', option.value, box);
}

async function publish(p: Person, path: string): Promise<string> {
  await p.goto(path);
  await p.press('button', 'Publish');
  const url = /(https?:\/\/\S+\/[a-z0-9]+\/[0-9a-f-]{36})/.exec(p.main())?.[1];
  if (!url) throw new Error(`No public link: ${p.problems().join(' / ')}`);
  await p.press('button', 'Copy link');
  if (p.copied !== url) throw new Error(`Copied "${p.copied}".`);
  return new URL(url).pathname;
}

async function applyRules(): Promise<void> {
  const admin = await as('aspen.admin');
  for (const name of ['Everyone', 'Adults', 'Youth', 'Relief Society', 'Elders Quorum']) {
    await admin.goto(world.notes[`audience aspen ${name}`] ?? '');
    await admin.press('button', 'Apply rules');
  }
}

export async function months(): Promise<void> {
  const first = Math.ceil(world.day / 7) * 7;
  const repeat = Number(process.env.SIM_WEEKS ?? 26);
  for (let week = 0; week < repeat; week += 1) {
    const sunday = first + week * 7;
    if (sunday < world.day) continue;
    await goToDay(sunday);
    const label = `W${String(week + 1).padStart(2, '0')}`;
    const topic = TOPICS[week % TOPICS.length] as string;

    await step(
      `week.${label}.bulletin`,
      `${label}: the Sunday bulletin is written, published and opened by a member`,
      async () => {
        const writer = await as('aspen.writer');
        const path = await newBulletin(writer, `Aspen News ${label}`, [
          { heading: topic, text: `${label} All are welcome.` },
          { heading: 'Hymns', text: 'Opening hymn, sacrament hymn, closing hymn.' },
        ]);
        const page = await publish(await as('aspen.comms'), path);
        const member = await visitor();
        await member.goto('/aspenward');
        await member.press('link', `Aspen News ${label}`);
        if (member.path !== page || !member.text().includes(`${label} All are welcome`))
          throw new Error(member.text().slice(0, 300));
        member.dialogs = [];
        await member.press('button', 'Save as PDF');
        if (!member.dialogs.includes('[print]')) throw new Error('Save as PDF did nothing.');
      },
    );

    if (week % 4 === 1)
      await step(`week.${label}.movein`, `${label}: a new family is typed in`, async () => {
        const clerk = await as('aspen.writer');
        await addPerson(clerk, {
          first: `Mira${week}`,
          last: 'Newcomer',
          gender: 'Female',
          age: 30 + week,
          birthdayIn: 40,
          email: `mira${week}@aspen.example.test`,
        });
        await openTab(clerk, /Contact/);
        await addContact(
          clerk,
          'Email',
          `mira${week}@aspen.example.test`,
          week % 8 === 1 ? 'Grant' : 'Deny',
        );
      });
    if (week % 4 === 2)
      await step(
        `week.${label}.rules`,
        `${label}: the rule audiences are brought up to date by hand`,
        applyRules,
      );

    await step(
      `week.${label}.message`,
      `${label}: the weekly email reaches the right people, once each, at 6 PM Wednesday`,
      async () => {
        const comms = await as('aspen.comms');
        const name = `${topic} ${label}`;
        const path = await draft(comms, {
          name,
          message: `SIM-${label} ${topic} this week.`,
          audiences: [{ name: 'Adults' }],
        });
        await submit(comms, path);
        const approver = await as('aspen.approver');
        await decide(approver, path, 'Approve');
        const wednesday = new Date(Date.now() + 3 * 86_400_000);
        wednesday.setHours(18, 0, 0, 0);
        const typed = localIn((wednesday.getTime() - Date.now()) / 3_600_000);
        await schedule(approver, path, typed);
        await goToDay(world.day + (wednesday.getTime() - Date.now()) / 86_400_000 + 0.003);
        const mail = await received('email', `SIM-${label}`, 5, 25_000);
        const to = mail.map((m) => String(m.to));
        const sentAt = new Date(String(mail[0]?.at));
        if (sentAt.getHours() !== 18)
          throw new Error(`Typed 18:00, went out at ${sentAt.toString()}.`);
        const doubles = to.filter(
          (t, i) => to.indexOf(t) !== i && t !== 'sharewells@aspen.example.test',
        );
        if (doubles.length > 0) throw new Error(`Twice to ${doubles.join(', ')}`);
        const refusers = Object.values(world.members)
          .filter((m) => m.email && m.emailConsent !== 'Grant')
          .map((m) => m.email);
        const wrong = to.filter((t) => refusers.includes(t));
        if (wrong.length > 0) throw new Error(`Sent without consent to ${wrong.join(', ')}`);
        if (week % 4 === 2) {
          const missed = expected('aspen', 18)
            .map((m) => m.email as string)
            .filter((e) => !to.includes(e) && !/^bounce/.test(e));
          if (missed.length > 0) throw new Error(`Never reached ${missed.join(', ')}`);
          const gone = Object.values(world.members).filter(
            (m) => !m.active && m.email && to.includes(m.email),
          );
          check(
            'broke',
            'weekly.inactive',
            'After the audiences are brought up to date, people who moved away get no more mail',
            gone.length === 0,
            gone.map((m) => m.name).join(', '),
          );
        }
        await goToDay(world.day + 0.02);
        const now = await status(await as('aspen.approver'), path);
        if (now !== 'Sent') throw new Error(`It reads ${now} afterwards.`);
      },
    );

    if (week % 4 === 3)
      await Promise.all(
        ['birch', 'canyon', 'dogwood', 'stake', 'juniper'].map((unit) =>
          step(
            `week.${label}.${unit}`,
            `${label}: ${unit} sends its monthly message to its own people only`,
            async () => {
              const p = await as(`${unit}.comms`);
              const audience =
                unit === 'stake' || unit === 'juniper' ? 'Stake leaders' : 'All members';
              const path = await draft(p, {
                name: `${unit} monthly ${label}`,
                message: `SIM-${unit}-${label} Monthly note.`,
                audiences: [{ name: audience }],
              });
              await submit(p, path);
              await decide(p, path, 'Approve');
              await sendNow(p, path);
              const mail = await received('email', `SIM-${unit}-${label}`);
              const strangers = mail.filter((m) => !String(m.to).endsWith(`@${unit}.example.test`));
              if (strangers.length > 0)
                throw new Error(`Reached ${strangers.map((m) => m.to).join(', ')}`);
            },
          ),
        ),
      );

    await event(week, label);
    remember();
    // A month of pages is a lot of memory; people close their browsers too.
    if (week % 4 === 3) await closeAll();
  }

  await step(
    'end.campaigns',
    'After six months an old campaign can still be reached from the list',
    async () => {
      const p = await as('aspen.comms');
      await p.goto('/campaigns');
      const listed = p
        .controls(p.document.querySelector('.app-shell__main'))
        .filter((c) => /^\/campaigns\/[0-9a-f]/.test(c.getAttribute('href') ?? '')).length;
      const made = Object.keys(world.notes).filter((k) => k.startsWith('campaign ')).length;
      world.notes['campaigns listed'] = `${listed} of ${made}`;
      if (!p.main().includes('Ward temple night') && !/more|next|page \d|showing/i.test(p.main()))
        throw new Error(
          `${listed} campaigns are listed; the first ones are gone from the list and nothing says so.`,
        );
    },
  );
  await step(
    'end.bulletins',
    'After six months the first bulletin can still be reached',
    async () => {
      const p = await as('aspen.comms');
      await p.goto('/bulletins');
      if (!p.main().includes('Aspen News W01'))
        throw new Error(
          `The list shows ${p.document.querySelectorAll('.app-shell__main li').length} bulletins and no way to older ones.`,
        );
    },
  );
  await step('end.audit', 'An administrator can look back at who did what', async () => {
    const p = await as('aspen.admin');
    await p.goto('/admin/audit');
    check(
      'hard',
      'audit.times',
      'Times in the audit log are in the ward’s own time',
      !/T\d\d:\d\d:\d\d\.\d{3}Z/.test(p.main()),
      p.main().match(/\S+T\d\d:\d\d\S+Z/)?.[0],
    );
    const rows = p.document.querySelectorAll('tbody tr').length;
    check(
      'missing',
      'audit.older',
      'Older entries can be reached',
      p.has('button', /older|next|more/i) || p.has('link', /older|next page/i) || rows < 20,
      `It shows the latest ${rows} events and stops. There is no date filter and no next page.`,
    );
    await p.fill('Action contains', 'login');
    await p.press('button', 'Apply filters');
    check(
      'broke',
      'audit.contains',
      '"Action contains: login" finds sign-ins',
      /auth\.login/.test(p.main()),
      p.main().slice(-200),
    );
    await p.fill('Action contains', '');
    await p.fill('Entity type', 'Campaign');
    await p.press('button', 'Apply filters');
    if (!/campaign/i.test(p.main())) throw new Error(p.main().slice(-200));
  });
}

async function event(week: number, label: string): Promise<void> {
  if (week === 3)
    await step('code.rotate', 'The unit code is changed; people need the new one', async () => {
      const admin = await as('aspen.admin');
      const others = await as('aspen.viewer');
      await admin.goto('/admin/ward-code');
      await admin.fill('New ward code', 'BIRCH-01');
      await admin.press('button', 'Rotate ward code');
      check(
        'hard',
        'code.taken',
        'A code another unit uses is refused with a reason',
        admin.problems().length > 0,
        admin.main().slice(-200),
      );
      await admin.fill('New ward code', 'ASPEN-02');
      await admin.press('button', 'Rotate ward code');
      if (admin.problems().length > 0) throw new Error(admin.problems().join(' / '));
      (world.units.aspen as { code: string }).code = 'ASPEN-02';
      remember();
      await others.goto('/directory');
      world.notes['rotation effect'] = others.path;
      const p = await visitor('front door');
      await p.goto('/login');
      await p.fill(/^Unit code/, 'ASPEN-01');
      await p.fill(/^Username/, 'aspen.viewer');
      await p.fill(/^Password/, world.accounts['aspen.viewer']?.password ?? '');
      await p.press('button', 'Sign in');
      if (!p.path.startsWith('/login')) throw new Error('The old code still signs people in.');
      await as('aspen.viewer');
    });
  if (week === 7)
    await step(
      'calling.released',
      'A coordinator is released and someone else takes over their unfinished message',
      async () => {
        const old = await as('aspen.comms');
        const path = await draft(old, {
          name: 'Left unfinished',
          message: 'SIM-X Unfinished.',
          audiences: [{ name: 'Ward council' }],
        });
        const admin = await as('aspen.admin');
        await admin.goto('/admin/users');
        await admin.press('button', 'Disable', userRow(admin, 'aspen.comms'));
        const next = await as('aspen.approver');
        await submit(next, path);
        await admin.goto('/admin/users');
        await admin.press('button', 'Enable', userRow(admin, 'aspen.comms'));
      },
    );
  if (week === 9)
    await step(
      'unit.move',
      'The operator moves a ward to another stake and back, and changes a page path',
      async () => {
        const operator = await as('operator');
        await operator.goto('/admin/wards');
        const row = (): any => operator.row('Fictional Birch Ward', 'li');
        await operator.press('button', 'Manage', row());
        await choose(
          operator,
          'Place Fictional Birch Ward under (Stake)',
          'Fictional Juniper Stake',
        );
        await operator.press('button', 'Move', row());
        if (!/now sits under Fictional Juniper Stake/.test(operator.main()))
          throw new Error(operator.alerts().join(' / '));
        if (!operator.has('combobox', 'Place Fictional Birch Ward under (Stake)'))
          await operator.press('button', 'Manage', row());
        await choose(
          operator,
          'Place Fictional Birch Ward under (Stake)',
          'Fictional Cedar Ridge Stake',
        );
        await operator.press('button', 'Move', row());
        if (!operator.has('textbox', 'Public page path for Fictional Birch Ward'))
          await operator.press('button', 'Manage', row());
        await operator.fill('Public page path for Fictional Birch Ward', 'birchnew');
        await operator.press('button', 'Save path', row());
        const p = await visitor();
        await p.goto('/birchnew');
        if (!/Fictional Birch Ward/.test(p.text())) throw new Error(p.text().slice(0, 200));
        await p.goto('/birchward');
        check(
          'hard',
          'unit.oldpath',
          'A page address already printed or shared still leads somewhere useful after it changes',
          !/not found/i.test(p.text()),
          'The old address says "Ward page not found".',
        );
      },
    );
  if (week === 11)
    await step(
      'bulletin.spanish',
      'A bulletin gets a Spanish edition, and members can switch',
      async () => {
        const p = await as('aspen.comms');
        await p.goto(world.notes[`bulletin Aspen News ${label}`] ?? '');
        await choose(p, 'Start another edition in', /Español/);
        await p.press('button', 'Copy to translate');
        await p.fill('Title', `Noticias ${label}`);
        await p.press('button', 'Save');
        const page = await publish(p, p.path);
        const member = await visitor();
        await member.goto(page);
        if (!member.has('button', 'Guardar como PDF')) throw new Error(member.text().slice(0, 300));
        await member.press('link', /English/);
        if (!member.text().includes(`Aspen News ${label}`))
          throw new Error(member.text().slice(0, 300));
      },
    );
  if (week === 12)
    await step(
      'bulletin.fix',
      'A published bulletin is taken down, fixed, reordered, and put back',
      async () => {
        const p = await as('aspen.comms');
        const path = world.notes[`bulletin Aspen News ${label}`] ?? '';
        const page = await publish(p, path).catch(() => '');
        await p.goto(path);
        await p.press('button', 'Unpublish');
        const member = await visitor();
        await member.goto(page || `/aspenward/${path.split('/').pop()}`);
        if (!/not found/i.test(member.text()))
          throw new Error(`Still public: ${member.text().slice(0, 200)}`);
        await p.press('button', 'Move down');
        await p.fill('Layout', 'SingleColumn');
        await p.press('button', 'Save');
        await p.press('button', 'Publish');
        await p.fill('Title', `Aspen News ${label} corrected`);
        p.dialogs = [];
        await p.press('link', 'Home');
        if (p.dialogs.length === 0 && p.path === '/')
          throw new Error('Leaving with unsaved changes loses them without a word.');
      },
    );
  if (week === 13)
    await step('bulletin.delete', 'A bulletin started by mistake is deleted', async () => {
      const p = await as('aspen.comms');
      await p.goto('/bulletins');
      await p.press('button', 'New bulletin');
      const path = p.path;
      await p.fill('Title', 'Started by mistake');
      await p.press('button', 'Save');
      p.dialogs = [];
      await p.press('button', 'Delete bulletin');
      if (p.dialogs.length === 0) throw new Error('It is deleted without asking.');
      await p.goto(path);
      if (!/not found|no longer exists/i.test(p.main())) throw new Error('It is still there.');
    });
  if (week === 14)
    await step('bulletin.copy', 'This week’s bulletin can start from last week’s', async () => {
      const p = await as('aspen.comms');
      await p.goto(world.notes[`bulletin Aspen News ${label}`] ?? '');
      if (!p.controls().some((c) => /duplicate|copy this|start next/i.test(p.describe(c))))
        throw new Error(
          'Every Sunday starts from an empty page; only a translation can be copied.',
        );
    });
  if (week === 13)
    await step(
      'birthday',
      'Someone who turned 18 leaves the Youth audience and joins Adults',
      async () => {
        const grown = Object.values(world.members).find(
          (m) => m.ward === 'aspen' && m.born.startsWith('2009'),
        );
        if (!grown) throw new Error('No seventeen-year-old in the made-up ward.');
        const admin = await as('aspen.admin');
        await admin.goto(world.notes['audience aspen Adults'] ?? '');
        const byItself = admin.main().includes(grown.name);
        await applyRules();
        await admin.goto(world.notes['audience aspen Adults'] ?? '');
        if (!admin.main().includes(grown.name))
          throw new Error(
            `${grown.name}, born ${grown.born}, is not in Adults even after Apply rules.`,
          );
        check(
          'hard',
          'birthday.byitself',
          'It happens without anyone pressing Apply rules',
          byItself,
          `${grown.name} turned 18 and stayed in Youth only, until someone pressed Apply rules.`,
        );
      },
    );
  if (week === 16)
    await step('organizations', 'The unit renames, adds and removes an organization', async () => {
      const p = await as('aspen.admin');
      await p.goto('/admin/organizations');
      await p.fill('Add an organization', 'Fictional Activities');
      await p.press('button', 'Add');
      await p.goto('/admin/organizations');
      // The list is drawn again after each change, so the row is looked up each time.
      const row = (name: string): any =>
        [...p.document.querySelectorAll('.app-shell__main li input')]
          .find((i: any) => i.value === name)
          ?.closest('li');
      if (!row('Fictional Activities')) throw new Error('Not added.');
      const item = row('Fictional Activities');
      await p.fill('Name', 'Fictional Fun Committee', item);
      await p.press('button', 'Rename', item);
      p.dialogs = [];
      await p.press('button', 'Remove', row('Fictional Fun Committee'));
      await p.goto('/admin/organizations');
      if (
        [...p.document.querySelectorAll('input')].some(
          (i: any) => i.value === 'Fictional Fun Committee',
        )
      )
        throw new Error('Not removed.');
    });
  if (week === 18)
    await step(
      'code.unit',
      'The stake changes a ward’s code and resets its administrator’s password',
      async () => {
        const stake = await as('stake.admin');
        await stake.goto('/admin/units');
        const row = (): any => stake.row('Fictional Canyon Ward', 'li');
        await stake.press('button', 'Manage', row());
        await stake.fill('New sign-in code', 'CANYON-02');
        await stake.press('button', 'Change sign-in code', row());
        if (stake.problems().length > 0) throw new Error(stake.problems().join(' / '));
        (world.units.canyon as { code: string }).code = 'CANYON-02';
        remember();
        world.notes['manage panel'] = stake
          .controls(row())
          .map((c) => stake.describe(c))
          .join(' ; ');
        await as('canyon.comms');
      },
    );
  if (week === 20)
    await step(
      'isolation',
      'One ward can never open another ward’s records, even with the link',
      async () => {
        const p = await as('dogwood.admin');
        const theirs = (key: string): string =>
          Object.entries(world.notes).find(([k]) => k.startsWith(key))?.[1] ?? '';
        for (const path of [
          theirs('id ada.bramblewick@aspen'),
          world.notes['audience aspen Adults'] ?? '',
          world.notes['campaign Ward temple night'] ?? '',
          world.notes['bulletin Aspen News W01'] ?? '',
        ]) {
          await p.goto(path);
          if (!/not found|no longer exists/i.test(p.main()))
            throw new Error(`${path} shows: ${p.main().slice(0, 200)}`);
        }
        const stake = await as('juniper.admin');
        await stake.goto('/admin/units');
        if (/Aspen|Birch/.test(stake.main()))
          throw new Error('A stake sees another stake’s wards.');
      },
    );
  if (week === 22)
    await step('timezone', 'A ward in another time zone schedules in its own time', async () => {
      const p = await as('canyon.comms');
      const path = await draft(p, {
        name: 'Central time',
        message: 'SIM-canyon-tz Six o’clock.',
        audiences: [{ name: 'All members' }],
      });
      await submit(p, path);
      await decide(p, path, 'Approve');
      await p.goto(path);
      await openTab(p, /Approve/);
      if (!/time zone|Chicago|Central/i.test(p.main()))
        throw new Error(
          'The ward is on Central time and the person’s laptop on Mountain time. The time typed is taken as the laptop’s, and the page does not say so.',
        );
    });
  void outside;
}
