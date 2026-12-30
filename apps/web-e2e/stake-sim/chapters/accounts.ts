/** Every unit's people: accounts in every role, first sign-ins, lost passwords, two-factor, people leaving. */
import { createHmac } from 'node:crypto';
import type { Person } from '../browser';
import {
  as,
  check,
  goToDay,
  outside,
  remember,
  signIn,
  step,
  until,
  visitor,
  world,
  type Account,
} from '../story';
import { STAKE_MADE, createUnit } from './units';

const ROLES: Record<string, string> = {
  comms: 'CommunicationsCoordinator',
  writer: 'Contributor',
  viewer: 'Viewer',
};

export function linkIn(text: string, pathname: string): string {
  const match = new RegExp(`https?://[^\\s"<>]*${pathname}[^\\s"<>]*`).exec(
    text.replace(/&amp;/g, '&'),
  );
  if (!match) throw new Error(`No ${pathname} link in the email: ${text.slice(0, 200)}`);
  const url = new URL(match[0]);
  return url.pathname + url.search + url.hash;
}

export async function mailTo(address: string, subject: RegExp, after = 0): Promise<string> {
  const mail = await until(
    `an email to ${address}`,
    () =>
      outside('email')
        .slice(after)
        .reverse()
        .find((m) => String(m.to).includes(address) && subject.test(String(m.subject ?? ''))),
    20_000,
  );
  return String(mail.text ?? mail.body ?? mail.html ?? '');
}

async function confirmEmail(account: Account, after = 0): Promise<void> {
  const page = await visitor(`${account.key} inbox`);
  await page.goto(linkIn(await mailTo(account.email, /confirm|verify/i, after), '/verify-email'));
  if (!/confirmed|verified/i.test(page.text()))
    throw new Error(`After the link the page says: ${page.text().slice(-200)}`);
}

export function userRow(p: Person, username: string): any {
  return p.row(`@${username}`, 'li');
}

async function createUser(
  admin: Person,
  unit: string,
  key: string,
  role: string,
  name: string,
): Promise<void> {
  const account: Account = {
    key: `${unit}.${key}`,
    unit,
    role,
    name,
    username: `${unit}.${key}`,
    email: `${key}@${unit}.example.test`,
    password: `Fictional-${unit}-${key}-1`,
  };
  await admin.goto('/admin/users');
  await admin.fill('Username', account.username);
  await admin.fill('Email', account.email);
  await admin.fill('Display name', name);
  await admin.fill('Password', account.password);
  await admin.tick(role);
  await admin.press('button', 'Create user');
  if (!admin.main().includes(`@${account.username}`))
    throw new Error(`Not created: ${admin.alerts().join(' / ')}`);
  world.accounts[account.key] = account;
  remember();
}

export function totp(secret: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/\s|=/g, '')]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = (digest[19] ?? 0) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function canSignIn(
  username: string,
  password: string,
  code: string,
  says: string,
  id: string,
  expected: boolean,
  kind: 'broke' | 'hard' = 'broke',
): Promise<string> {
  const p = await visitor('front door');
  await p.goto('/login');
  if (p.document.querySelector('.app-shell__main')) await p.press('button', 'Sign out');
  await signIn(p, { username, password }, code);
  const inside = !p.path.startsWith('/login');
  const said = p.alerts().join(' / ');
  check(
    kind,
    id,
    says,
    inside === expected,
    inside ? 'signed in' : said || 'stayed on the sign-in page',
  );
  if (inside) await p.press('button', 'Sign out');
  return said;
}

export async function accounts(): Promise<void> {
  await goToDay(0.2);
  const stake = await as('stake.admin');
  await stake.goto('/admin/units');
  for (const u of STAKE_MADE) await createUnit(stake, u);

  const units = Object.keys(world.units);
  for (const unit of units) {
    if (unit === 'district') continue;
    const admin = world.accounts[`${unit}.admin`] as Account;
    await step(
      `account.confirm.${unit}`,
      `${unit}'s first administrator confirms their email from the link`,
      () => confirmEmail(admin),
    );
  }
  await Promise.all(
    units.map(async (unit) => {
      await step(
        `account.roles.${unit}`,
        `${unit}'s administrator adds a user in every role`,
        async () => {
          const admin = await as(`${unit}.admin`);
          for (const [key, role] of Object.entries(ROLES))
            await createUser(admin, unit, key, role, `${unit} ${key}`);
          if (unit === 'aspen' || unit === 'stake')
            await createUser(
              admin,
              unit,
              'approver',
              'CommunicationsCoordinator',
              `${unit} approver`,
            );
        },
      );
    }),
  );
  for (const unit of units) {
    await goToDay(world.day + 0.02);
    for (const key of Object.keys(ROLES)) {
      await step(
        `account.first.${unit}.${key}`,
        `${unit}.${key} confirms their email and signs in`,
        async () => {
          await confirmEmail(world.accounts[`${unit}.${key}`] as Account);
          await as(`${unit}.${key}`);
        },
      );
    }
  }

  await goToDay(3);
  await step(
    'account.confirm.late',
    'Someone who opens their confirmation link three days later can ask for another',
    async () => {
      const late = world.accounts['district.admin'] as Account;
      const p = await visitor('late inbox');
      await p.goto(linkIn(await mailTo(late.email, /confirm|verify/i), '/verify-email'));
      if (!/expired/i.test(p.text())) throw new Error(p.text().slice(-200));
      const before = outside('email').length;
      const theirs = await as('district.admin');
      await theirs.goto('/settings/account');
      await theirs.press('button', 'Resend confirmation email');
      await confirmEmail(late, before);
    },
  );

  const admin = await as('aspen.admin');
  await admin.goto('/admin/users');
  await createUser(admin, 'aspen', 'helper', 'Contributor', 'Helper Fictional');
  const said = admin.alerts().join(' / ');
  check(
    'hard',
    'account.create.message',
    'Creating a user says so, and what to pass on',
    said !== '',
    said || 'no message',
  );

  check(
    'hard',
    'account.roles.explained',
    'The list of roles says what each one may do',
    /read-only|drafts campaigns|maintains/i.test(admin.main()),
    'It shows only the names: CommunicationsCoordinator, Contributor, Viewer, WardAdmin.',
  );
  const helper = world.accounts['aspen.helper'] as Account;
  const code = world.units.aspen?.code ?? '';
  await canSignIn(
    helper.username,
    'wrong-password-1',
    code,
    'A wrong password is refused',
    'signin.wrongpassword',
    false,
  );
  await canSignIn(
    helper.username,
    helper.password,
    'WRONG-01',
    'A wrong unit code is refused',
    'signin.wrongcode',
    false,
  );
  await canSignIn(
    helper.username,
    helper.password,
    world.units.birch?.code ?? '',
    "Another ward's code is refused",
    'signin.othercode',
    false,
  );
  await canSignIn(
    'Aspen.Helper',
    helper.password,
    code,
    'A username typed with capitals (phones add them) still signs in',
    'signin.capitals',
    true,
    'hard',
  );
  await canSignIn(
    ` ${helper.username} `,
    helper.password,
    code,
    'A space after the username (phones add it) still signs in',
    'signin.space',
    true,
    'hard',
  );
  await canSignIn(
    helper.username,
    helper.password,
    code.toLowerCase(),
    'A unit code typed in lower case still signs in',
    'signin.codecase',
    true,
    'hard',
  );
  await canSignIn(
    helper.username,
    helper.password,
    '',
    'A forgotten unit code is explained',
    'signin.nocode',
    false,
  );

  await step('admin.setpassword', 'An administrator sets a new password and it works', async () => {
    await admin.goto('/admin/users');
    await admin.press('button', 'Set password', userRow(admin, helper.username));
    await admin.fill(/^New password for/, 'Fictional-helper-Second-2');
    await admin.press('button', 'Save new password');
    const told = admin.alerts().join(' / ');
    check(
      'hard',
      'admin.setpassword.message',
      'Setting a password says it worked',
      /password/i.test(told),
      told || 'no message',
    );
    helper.password = 'Fictional-helper-Second-2';
    remember();
    await as('aspen.helper');
  });
  await step(
    'admin.resetlink',
    'An administrator emails a reset link and the person picks a password',
    async () => {
      const before = outside('email').length;
      await admin.goto('/admin/users');
      await admin.press('button', 'Email reset link', userRow(admin, helper.username));
      const link = linkIn(await mailTo(helper.email, /reset|password/i, before), '/reset-password');
      const p = await visitor('helper inbox');
      await p.goto(link);
      await p.fill('New password', 'Fictional-helper-Third-3');
      await p.fill('Confirm password', 'Fictional-helper-Thrid-3');
      await p.press('button', 'Update password');
      check(
        'hard',
        'reset.mismatch',
        'Two different new passwords are explained',
        /match/i.test(p.alerts().join(' ')),
        p.alerts().join(' / '),
      );
      await p.fill('Confirm password', 'Fictional-helper-Third-3');
      await p.press('button', 'Update password');
      helper.password = 'Fictional-helper-Third-3';
      remember();
      await as('aspen.helper');
      await p.goto(link);
      await p.fill('New password', 'Fictional-helper-Fourth-4');
      await p.fill('Confirm password', 'Fictional-helper-Fourth-4');
      await p.press('button', 'Update password');
      check(
        'broke',
        'reset.reuse',
        'A used reset link is refused',
        /expired|invalid|used/i.test(p.alerts().join(' ')),
        p.alerts().join(' / '),
      );
    },
  );
  await step(
    'admin.changeemail',
    "An administrator corrects someone's email and it is confirmed again",
    async () => {
      const before = outside('email').length;
      await admin.goto('/admin/users');
      await admin.press('button', 'Change email', userRow(admin, helper.username));
      await admin.fill(/^Email for/, 'helper.new@aspen.example.test');
      await admin.press('button', 'Save email');
      helper.email = 'helper.new@aspen.example.test';
      remember();
      await admin.goto('/admin/users');
      if (admin.find('button', 'Resend confirmation', userRow(admin, helper.username)).length > 0) {
        await admin.press('button', 'Resend confirmation', userRow(admin, helper.username));
      }
      await confirmEmail(helper, before);
    },
  );
  await step(
    'admin.disable',
    'A disabled user is signed out and kept out until enabled',
    async () => {
      const theirs = await as('aspen.helper');
      await admin.goto('/admin/users');
      await admin.press('button', 'Disable', userRow(admin, helper.username));
      await theirs.goto('/campaigns');
      check(
        'broke',
        'admin.disable.session',
        'A disabled user is signed out at once',
        theirs.path.startsWith('/login'),
        theirs.path,
      );
      await canSignIn(
        helper.username,
        helper.password,
        code,
        'A disabled user cannot sign in',
        'admin.disable.signin',
        false,
      );
      await admin.goto('/admin/users');
      await admin.press('button', 'Enable', userRow(admin, helper.username));
      await as('aspen.helper');
    },
  );
  await step('admin.roles', "Changing someone's role changes what they can do", async () => {
    await admin.goto('/admin/users');
    await admin.press('button', 'Edit roles', userRow(admin, helper.username));
    const row = userRow(admin, helper.username);
    await admin.tick('Contributor', false, row);
    await admin.tick('Viewer', true, row);
    await admin.press('button', 'Save roles', row);
    const theirs = await as('aspen.helper');
    await theirs.goto('/campaigns');
    check(
      'broke',
      'admin.roles.effect',
      'A Contributor made Viewer can no longer start campaigns',
      !theirs.has('link', 'Create campaign'),
      'Create campaign is still offered',
    );
    (world.accounts['aspen.helper'] as Account).role = 'Viewer';
    remember();
  });

  // A person looks after their own account.
  await step('self.password', 'Someone changes their own password', async () => {
    const theirs = await as('aspen.writer');
    const me = world.accounts['aspen.writer'] as Account;
    await theirs.goto('/settings/account');
    await theirs.fill('Current password', 'not-my-password-1');
    await theirs.fill('New password', 'Fictional-writer-Second-2');
    await theirs.press('button', 'Update password');
    check(
      'hard',
      'self.password.wrong',
      'A wrong current password is explained',
      /password/i.test(theirs.alerts().join(' ')),
      theirs.alerts().join(' / '),
    );
    await theirs.fill('Current password', me.password);
    await theirs.fill('New password', 'Fictional-writer-Second-2');
    await theirs.press('button', 'Update password');
    me.password = 'Fictional-writer-Second-2';
    remember();
    check(
      'hard',
      'self.password.told',
      'After a password change, the person is told it worked and why they were signed out',
      /password/i.test(theirs.alerts().join(' ')),
      `Lands on ${theirs.path} with ${theirs.alerts().join(' / ') || 'no message'}`,
    );
    await as('aspen.writer');
  });
  await step('self.email', 'Someone changes their own email and confirms it', async () => {
    const before = outside('email').length;
    const theirs = await as('aspen.writer');
    const me = world.accounts['aspen.writer'] as Account;
    await theirs.goto('/settings/account');
    await theirs.fill('Email', 'writer.new@aspen.example.test');
    await theirs.press('button', 'Update email');
    me.email = 'writer.new@aspen.example.test';
    remember();
    if (theirs.has('button', 'Resend confirmation email'))
      await theirs.press('button', 'Resend confirmation email');
    await confirmEmail(me, before);
    await theirs.goto('/settings/account');
    check(
      'broke',
      'self.email.shown',
      'The account page shows the new email as confirmed',
      /writer\.new@aspen\.example\.test.*confirmed/i.test(theirs.main()) &&
        !/unconfirmed/i.test(theirs.main()),
      theirs.main().slice(0, 300),
    );
  });
  await step(
    'forgot',
    'Someone who forgot their password gets back in from the sign-in page',
    async () => {
      const before = outside('email').length;
      const me = world.accounts['aspen.viewer'] as Account;
      const p = await visitor('forgetful viewer');
      await p.goto('/login');
      await p.press('link', 'Forgot password?');
      await p.fill('Email', me.email);
      await p.press('button', 'Email reset link');
      const link = linkIn(await mailTo(me.email, /reset|password/i, before), '/reset-password');
      await p.goto(link);
      await p.fill('New password', 'Fictional-viewer-Second-2');
      await p.fill('Confirm password', 'Fictional-viewer-Second-2');
      await p.press('button', 'Update password');
      me.password = 'Fictional-viewer-Second-2';
      remember();
      await as('aspen.viewer');
      await p.goto('/forgot-password');
      await p.fill('Email', 'nobody@nowhere.example.test');
      await p.press('button', 'Email reset link');
      check(
        'broke',
        'forgot.unknown',
        'The page does not reveal whether an address has an account',
        !/no account|not found/i.test(p.text()),
        p.alerts().join(' / '),
      );
    },
  );

  await step(
    'twofactor',
    'An administrator turns on two-factor, signs in with it, and turns it off',
    async () => {
      const theirs = await as('birch.admin');
      const me = world.accounts['birch.admin'] as Account;
      await theirs.goto('/settings/security');
      await theirs.press('button', 'Set up authenticator app');
      const secret = /Setup key:\s*([A-Z2-7]+)/.exec(theirs.main())?.[1] ?? '';
      const promisesQr = /scan the qr code/i.test(theirs.main());
      const hasQr =
        [
          ...theirs.document.querySelectorAll(
            '.app-shell__main [role="img"] svg, .app-shell__main canvas, .app-shell__main img',
          ),
        ].length > 0;
      check(
        'broke',
        'twofactor.qr',
        'The page that says "Scan the QR code" shows one',
        !promisesQr || hasQr,
        'There is no picture on the page, only the setup key.',
      );
      await theirs.fill('Verification code', '000000');
      await theirs.press('button', 'Confirm and enable');
      check(
        'hard',
        'twofactor.wrong',
        'A wrong code is explained',
        theirs.alerts().length > 0,
        theirs.alerts().join(' / '),
      );
      await theirs.fill('Verification code', totp(secret));
      await theirs.press('button', 'Confirm and enable');
      check(
        'hard',
        'twofactor.told',
        'After two-factor is turned on, the person is told it worked and why they were signed out',
        /two-factor/i.test(theirs.alerts().join(' ')),
        `Lands on ${theirs.path} with ${theirs.alerts().join(' / ') || 'no message'}`,
      );
      check(
        'missing',
        'twofactor.recovery',
        'Turning on two-factor gives recovery codes for a lost phone',
        /recovery|backup/i.test(theirs.text()),
        'No codes are shown, and no administrator can turn it off for someone who loses their phone.',
      );

      const p = await visitor('front door');
      await signIn(p, me, world.units.birch?.code ?? '');
      if (!p.has('textbox', 'Authenticator code'))
        throw new Error('The sign-in did not ask for the code.');
      await goToDay(world.day + 0.0012);
      await p.fill('Authenticator code', totp(secret));
      await p.press('button', 'Verify code');
      if (p.path.startsWith('/login'))
        throw new Error(`The code was refused: ${p.alerts().join(' / ')}`);
      await p.goto('/settings/security');
      await goToDay(world.day + 0.0012);
      await p.fill('Password', me.password);
      await p.fill('Authenticator code', totp(secret));
      await p.press('button', 'Disable two-factor authentication');
      await as('birch.admin');
    },
  );

  await goToDay(world.day + 0.05);
  await step(
    'confirm.wifi',
    'Twelve leaders on one building’s wifi can confirm their emails in the same quarter hour',
    async () => {
      const p = await visitor('leaders on wifi');
      for (let i = 1; i <= 12; i += 1) {
        await p.goto('/verify-email?token=' + 'x'.repeat(43));
        if (/too many/i.test(p.text()))
          throw new Error(`Person ${i} is told "Too many attempts. Please wait and try again."`);
      }
    },
  );
  await goToDay(world.day + 0.05);

  // The only administrator locks everyone out.
  await step('lastadmin', 'A unit can never be left without an administrator', async () => {
    const juniper = await as('juniper.admin');
    await juniper.goto('/admin/units');
    await createUnit(juniper, {
      key: 'elm',
      level: 'Ward',
      name: 'Fictional Elm Ward',
      slug: 'elmward',
      code: 'ELM-01',
      parent: 'juniper',
      timeZone: 'America/Denver',
      admin: {
        username: 'elm.admin',
        name: 'Elm Admin',
        email: 'admin@elm.example.test',
        password: 'Fictional-elm-Admin-1',
      },
    });
    const only = await as('elm.admin');
    await only.goto('/admin/users');
    await only.press('button', 'Edit roles', userRow(only, 'elm.admin'));
    const row = userRow(only, 'elm.admin');
    await only.tick('WardAdmin', false, row);
    await only.tick('Viewer', true, row);
    await only.press('button', 'Save roles', row);
    const told = only.alerts().join(' / ');
    await only.goto('/admin/users');
    const demoted =
      !only.main().includes('WardAdmin') || only.path === '/' || only.path.startsWith('/login');
    check(
      'broke',
      'lastadmin.role',
      'The only administrator cannot take away their own administrator role',
      !demoted,
      told || 'It was saved, and the unit now has no administrator.',
    );
    if (!demoted) {
      await only.press('button', 'Disable', userRow(only, 'elm.admin'));
      const answer = only.alerts().join(' / ');
      const p = await visitor('front door');
      await signIn(p, world.accounts['elm.admin'] as Account, 'ELM-01');
      check(
        'broke',
        'lastadmin.disable',
        'The only administrator cannot disable their own account',
        !p.path.startsWith('/login'),
        answer || p.alerts().join(' / '),
      );
    } else {
      await juniper.goto('/admin/units');
      check(
        'missing',
        'lastadmin.rescue',
        'The stake can give a ward a new administrator',
        false,
        'The stake sees "No administrators" and has no way to add one.',
      );
    }
  });
}
