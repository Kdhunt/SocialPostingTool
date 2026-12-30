/** Clerks type in the wards: households, people, contacts, consent, families. */
import type { Person } from '../browser';
import { bornOn, households, type MadeUpHousehold, type MadeUpPerson } from '../people';
import { as, remember, step, world } from '../story';

/** Aspen is over fifty people, so a list that stops at fifty shows. */
const SIZES: Record<string, number> = {
  aspen: 26,
  birch: 7,
  canyon: 4,
  dogwood: 3,
  stake: 2,
  juniper: 1,
};

export async function openTab(p: Person, name: string | RegExp): Promise<void> {
  await p.press('tab', name);
}

export async function addPerson(p: Person, who: MadeUpPerson): Promise<string> {
  await p.goto('/directory/people/new');
  await p.fill('First name', who.first);
  await p.fill('Last name', who.last);
  if (who.preferred) await p.fill(/^Preferred name/, who.preferred);
  await p.fill('Gender', who.gender);
  const born = bornOn(who, new Date());
  await p.fill(/^Date of birth/, born);
  await p.press('button', 'Save');
  if (p.route !== '/directory/people/:id')
    throw new Error(`${who.first} ${who.last} was not saved: ${p.alerts().join(' / ')}`);
  world.members[p.path] = {
    ward: p.who.split('.')[0] ?? '',
    name: `${who.first} ${who.last}`,
    gender: who.gender,
    born,
    active: true,
  };
  world.notes[`id ${who.email ?? `${who.first} ${who.last}`}`] = p.path;
  return p.path;
}

export async function addContact(
  p: Person,
  type: 'Email' | 'Phone',
  value: string,
  consent?: 'Grant' | 'Deny',
): Promise<void> {
  await p.fill('Type', type);
  await p.fill('Value', value);
  await p.press('button', 'Add contact method');
  const digits = value.replace(/\D/g, '').slice(-7);
  const row = p.row(type === 'Email' ? value : new RegExp(digits.split('').join('\\D*')));
  if (consent) await p.press('button', consent, row);
  const member = world.members[p.path];
  if (member && type === 'Email') Object.assign(member, { email: value, emailConsent: consent });
  if (member && type === 'Phone') Object.assign(member, { phone: value, phoneConsent: consent });
}

async function addHousehold(p: Person, home: MadeUpHousehold): Promise<void> {
  await p.goto('/directory/households/new');
  await p.fill('Household name', home.name);
  await p.fill('Address (optional)', home.address);
  await p.fill('City', home.city);
  await p.fill('State', 'CO');
  await p.fill('Postal code', '80000');
  await p.press('button', 'Save');
  if (p.route !== '/directory/households/:id')
    throw new Error(`${home.name} was not saved: ${p.alerts().join(' / ')}`);
}

export async function joinHousehold(
  p: Person,
  name: string,
  role: 'Head of household' | 'Member' = 'Member',
): Promise<void> {
  await openTab(p, /Household/);
  await pick(p, /^Choose a household/, name);
  await p.fill('Role in this household', role);
  await p.press('button', 'Add to household');
  if (!p.main().includes(name)) throw new Error(`Not added to ${name}: ${p.alerts().join(' / ')}`);
}

/** Types in a search box and picks the first answer that matches. */
export async function pick(p: Person, label: RegExp, name: string): Promise<void> {
  await p.fill(label, name.split(' ')[0] ?? name);
  await new Promise((resolve) => setTimeout(resolve, 350));
  await p.settle();
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await p.press('option', new RegExp(escaped));
}

async function family(p: Person, home: MadeUpHousehold): Promise<void> {
  await addHousehold(p, home);
  const paths: string[] = [];
  for (const who of home.people) {
    paths.push(await addPerson(p, who));
    if (who.email || who.phone) {
      await openTab(p, /Contact/);
      if (who.email) await addContact(p, 'Email', who.email, who.emailConsent);
      if (who.phone) await addContact(p, 'Phone', who.phone, who.phoneConsent);
    }
    await joinHousehold(p, home.name, who === home.people[0] ? 'Head of household' : 'Member');
  }
}

export async function directory(): Promise<void> {
  const jobs = Object.entries(SIZES).flatMap(([ward, count]) => {
    const homes = households(ward, count);
    // Administrators and contributors keep the directory; Aspen's contributor uses two devices.
    const typists =
      ward === 'aspen' ? ['aspen.admin', 'aspen.writer', 'aspen.writer#2'] : [`${ward}.admin`];
    return typists.map((typist, t) => ({
      typist,
      ward,
      homes: homes.filter((_, i) => i % typists.length === t),
    }));
  });
  await Promise.all(
    jobs.map(async ({ typist, ward, homes }) => {
      const p = await as(typist);
      for (const home of homes)
        await step(`directory.${ward}.${home.name}`, `${typist} types in the ${home.name}`, () =>
          family(p, home),
        );
      remember();
    }),
  );
}
