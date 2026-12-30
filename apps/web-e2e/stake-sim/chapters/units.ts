/** Setting up: the platform operator and the stake build every unit through the screens. */
import { Person } from '../browser';
import { OPERATOR } from '../env';
import { as, check, goToDay, remember, step, world, type UnitState } from '../story';

interface NewUnit extends UnitState {
  admin: { username: string; name: string; email: string; password: string };
}

const unit = (
  key: string,
  level: string,
  name: string,
  slug: string,
  code: string,
  parent?: string,
  timeZone = 'America/Denver',
): NewUnit => ({
  key,
  level,
  name,
  slug,
  code,
  parent,
  timeZone,
  admin: {
    username: `${key}.admin`,
    name: `${name.split(' ')[1]} Admin`,
    email: `admin@${key}.example.test`,
    password: `Fictional-${key}-Admin-1`,
  },
});

export const UNITS: NewUnit[] = [
  unit('district', 'District', 'Fictional Rocky Peaks District', 'rockypeaks', 'PEAKS-01'),
  unit('region', 'Region', 'Fictional High Plains Region', 'highplains', 'PLAINS-01', 'district'),
  unit('stake', 'Stake', 'Fictional Cedar Ridge Stake', 'cedarridge', 'CEDAR-01', 'region'),
  unit('juniper', 'Stake', 'Fictional Juniper Stake', 'juniper', 'JUNIPER-01', 'region'),
  unit('aspen', 'Ward', 'Fictional Aspen Ward', 'aspenward', 'ASPEN-01', 'stake'),
  unit('dogwood', 'Ward', 'Fictional Dogwood Ward', 'dogwoodward', 'DOGWOOD-01', 'juniper'),
];
/** Created by the stake's own administrator rather than the operator. */
export const STAKE_MADE: NewUnit[] = [
  unit('birch', 'Ward', 'Fictional Birch Ward', 'birchward', 'BIRCH-01', 'stake'),
  unit(
    'canyon',
    'Ward',
    'Fictional Canyon Ward',
    'canyonward',
    'CANYON-01',
    'stake',
    'America/Chicago',
  ),
];

async function fillUnit(p: Person, u: NewUnit): Promise<void> {
  if (p.find('combobox', 'Level').length > 0) await p.fill('Level', u.level);
  if (u.parent && p.find('combobox', /^Belongs under/).some((el) => !el.disabled)) {
    await p.fill(/^Belongs under/, world.units[u.parent]?.name ?? '');
  }
  await p.fill('Name', u.name);
  await p.fill('Time zone', u.timeZone);
  await p.fill(/^Public page path \(optional\)/, u.slug);
  await p.fill(/admin username/i, u.admin.username);
  await p.fill(/admin display name/i, u.admin.name);
  await p.fill(/admin email/i, u.admin.email);
  await p.fill(/admin password/i, u.admin.password);
  await p.fill(/Initial sign-in code/i, u.code);
}

export async function createUnit(p: Person, u: NewUnit): Promise<void> {
  await step(`unit.create.${u.key}`, `${p.role} creates ${u.name}`, async () => {
    if (p.has('button', 'New unit') || p.has('button', /^(Add|New) ward/))
      await p.press('button', /^(New unit|Add ward|New ward)$/);
    await fillUnit(p, u);
    await p.press('button', /^Create (ward|stake|region|district)$/);
    if (
      !p.main().includes(u.name) ||
      p.find('button', /^Create (ward|stake|region|district)$/).length > 0
    ) {
      throw new Error(`The form did not go through. ${p.alerts().join(' / ')} ${p.lastRefusal}`);
    }
    const { admin, ...state } = u;
    world.units[u.key] = state;
    world.accounts[`${u.key}.admin`] = {
      key: `${u.key}.admin`,
      unit: u.key,
      role: 'WardAdmin',
      ...admin,
    };
    remember();
  });
}

export async function units(): Promise<void> {
  world.accounts.operator = {
    key: 'operator',
    unit: '',
    role: 'Superadmin',
    name: 'Operator',
    email: '',
    ...OPERATOR,
  };
  const operator = await as('operator');
  await operator.press('link', /^Wards|^Units/);

  // Mistakes a person makes first.
  const good = UNITS[0] as NewUnit;
  const refused = async (
    id: string,
    says: string,
    change: Partial<NewUnit>,
    hint: RegExp,
  ): Promise<void> => {
    await operator.goto('/admin/wards');
    await operator.press('button', 'New unit');
    await fillUnit(operator, { ...good, ...change, admin: { ...good.admin, ...change.admin } });
    await operator.press('button', /^Create /);
    const said = `${operator.alerts().join(' / ')} ${operator.items('.field__error').join(' / ')}`;
    check('hard', id, says, hint.test(said), said || 'no message');
  };
  await refused(
    'unit.refuse.timezone',
    'A mistyped time zone is explained',
    { timeZone: 'Denver' },
    /time zone/i,
  );
  await refused(
    'unit.refuse.password',
    'A short first password is explained',
    { admin: { ...good.admin, password: 'short' } },
    /password|12/i,
  );
  await refused(
    'unit.refuse.slug',
    'A page path with spaces is explained',
    { slug: 'rocky peaks!' },
    /path|letters/i,
  );
  await refused(
    'unit.refuse.reserved',
    'A page path the app uses itself is explained',
    { slug: 'admin' },
    /path|reserved|taken|use/i,
  );
  await refused('unit.refuse.blank', 'A blank name is explained', { name: '   ' }, /name/i);
  await operator.goto('/admin/wards');

  for (const u of UNITS) await createUnit(operator, u);

  await step(
    'unit.tenwards',
    'The operator can set up a stake with ten wards in one sitting',
    async () => {
      // Six were made above, after five mistakes that never left the page.
      for (let i = 1; i <= 6; i += 1) {
        await operator.goto('/admin/wards');
        await operator.press('button', 'New unit');
        await fillUnit(operator, {
          ...good,
          level: 'Ward',
          parent: undefined,
          name: `Fictional Practice ${i} Ward`,
          slug: `practice${i}`,
          code: `PRACTICE-${i}`,
          admin: {
            ...good.admin,
            username: `practice${i}`,
            email: `admin@practice${i}.example.test`,
          },
        });
        await operator.press('button', /^Create /);
        if (/too many/i.test(operator.alerts().join(' ')))
          throw new Error(`Unit ${UNITS.length + i} is refused: ${operator.alerts().join(' / ')}`);
      }
    },
  );
  await goToDay(world.day + 0.02);
  await refused(
    'unit.refuse.code',
    'A sign-in code another unit uses is explained',
    { name: 'Fictional Other Ward', slug: 'otherward', code: 'ASPEN-01', level: 'Ward' },
    /code/i,
  );
  await refused(
    'unit.refuse.name',
    'A name already in use is explained',
    { slug: 'another', code: 'OTHER-99' },
    /name/i,
  );
  await refused(
    'unit.refuse.slugtaken',
    'A page path already in use is explained',
    { name: 'Fictional Third Ward', slug: 'aspenward', code: 'OTHER-98', level: 'Ward' },
    /path/i,
  );
}
