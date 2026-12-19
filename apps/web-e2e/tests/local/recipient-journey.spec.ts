/**
 * UAT: the recipient's side of the hub (docs/uat/recipient-journey.md).
 *
 * The journey the product owner asked for, end to end:
 *   1. A ward admin uploads the ward list in one go.
 *   2. The hub emails every member "we've set this up — click here to manage your preferences".
 *   3. The link signs that one member in (a magic link), and they can set a password.
 *   4. In their own profile they pick their preferred channel and what they will receive.
 *   5. Ward emails link to the full message hosted on the ward's page, and honour their choices on the next send.
 *
 * The parts the hub already does are tested for real below. The parts it does not do yet are
 * `test.fixme`, each naming the GitHub issue that tracks it, so the gap is visible in every run and
 * the test turns on once the feature lands. Everything is fictional (.test addresses); email runs
 * simulated, account email goes to the local mail catcher, never to a real inbox.
 */
import type { APIRequestContext } from '@playwright/test';
import { unitByKey } from '../../mock-ward/fixture';
import type { MockWardState } from '../../mock-ward/state';
import { expect, open, test, unique } from './helpers/fixtures';
import { as } from './helpers/sessions';

interface Member {
  personId: string;
  contactMethodId: string;
  email: string;
}

/** A fictional member with one email address and the given ward-local consent. */
async function addMember(
  api: APIRequestContext,
  consent: 'Granted' | 'Denied' | 'Withdrawn' | null,
): Promise<Member> {
  const tag = unique();
  const created = await api.post('/directory/people', {
    data: { firstName: 'Fictional', lastName: `Recipient ${tag}`, dateOfBirth: '1985-04-02' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const personId = ((await created.json()) as { id: string }).id;
  const email = `recipient.${tag}@example.test`;
  const withContact = await api.post(`/directory/people/${personId}/contact-methods`, {
    data: { type: 'Email', value: email },
  });
  expect(withContact.ok(), await withContact.text()).toBe(true);
  const detail = (await withContact.json()) as { contactMethods: { id: string; value: string }[] };
  const contactMethodId = detail.contactMethods.find((method) => method.value === email)?.id ?? '';
  expect(contactMethodId).not.toBe('');
  if (consent) await setConsent(api, { personId, contactMethodId, email }, consent);
  return { personId, contactMethodId, email };
}

async function setConsent(
  api: APIRequestContext,
  member: Member,
  status: 'Granted' | 'Denied' | 'Withdrawn',
): Promise<void> {
  const response = await api.patch(
    `/directory/people/${member.personId}/contact-methods/${member.contactMethodId}/consent`,
    { data: { status, source: 'Fictional UAT' } },
  );
  expect(response.ok(), await response.text()).toBe(true);
}

/** An audience of exactly these members, linked to the ward's email list. */
async function audienceOf(
  api: APIRequestContext,
  ward: MockWardState,
  members: Member[],
): Promise<string> {
  const created = await api.post('/audiences', {
    data: { name: `Fictional UAT Audience ${unique()}` },
  });
  expect(created.status(), await created.text()).toBe(201);
  const id = ((await created.json()) as { id: string }).id;
  for (const member of members) {
    const added = await api.post(`/audiences/${id}/members`, {
      data: { personId: member.personId },
    });
    expect(added.ok(), await added.text()).toBe(true);
  }
  const linked = await api.post(`/audiences/${id}/destinations`, {
    data: { destinationId: ward.destinations.email },
  });
  expect(linked.ok(), await linked.text()).toBe(true);
  return id;
}

interface Recipient {
  personId: string | null;
  channel: string;
  status: string;
  skipReason: string | null;
}

/** Writes, approves and sends a campaign to the audience; returns its email recipients once delivery settles. */
async function sendCampaign(
  api: APIRequestContext,
  audienceId: string,
  name: string,
  message: string,
): Promise<{ id: string; recipients: Recipient[] }> {
  const created = await api.post('/campaigns', { data: { name, baseMessage: message } });
  expect(created.status(), await created.text()).toBe(201);
  const id = ((await created.json()) as { id: string }).id;
  const added = await api.post(`/campaigns/${id}/audiences`, {
    data: { audienceGroupId: audienceId },
  });
  expect(added.ok(), await added.text()).toBe(true);
  for (const step of ['submit', 'approve', 'send-now']) {
    const response = await api.post(
      `/campaigns/${id}/${step}`,
      step === 'approve' ? { data: {} } : {},
    );
    expect(response.ok(), `${step}: ${await response.text()}`).toBe(true);
  }
  let recipients: Recipient[] = [];
  await expect
    .poll(
      async () => {
        const batches = (await (await api.get(`/campaigns/${id}/delivery-batches`)).json()) as {
          items?: { id: string }[];
          batches?: { id: string }[];
        };
        const batchId = (batches.items ?? batches.batches ?? [])[0]?.id;
        if (!batchId) return 'no batch';
        const detail = (await (
          await api.get(`/campaigns/${id}/delivery-batches/${batchId}`)
        ).json()) as {
          recipients: Recipient[];
        };
        recipients = detail.recipients.filter((recipient) => recipient.channel === 'Email');
        return recipients.every(
          (recipient) => !['Pending', 'Queued', 'Sending', 'Retrying'].includes(recipient.status),
        )
          ? 'settled'
          : 'sending';
      },
      { timeout: 30_000 },
    )
    .toBe('settled');
  return { id, recipients };
}

test.describe('UAT · recipients: what the hub does today', () => {
  test.use(as('wardAdmin'));

  test('UAT-R05 a member who agreed to email is sent the message; one who said no is skipped', async ({
    api,
    ward,
  }) => {
    const admin = await api('wardAdmin');
    const yes = await addMember(admin, 'Granted');
    const no = await addMember(admin, 'Denied');
    const unknown = await addMember(admin, null);
    const audience = await audienceOf(admin, ward, [yes, no, unknown]);
    const { recipients } = await sendCampaign(
      admin,
      audience,
      `Fictional UAT Consent ${unique()}`,
      'A fictional message.',
    );
    const statusOf = (member: Member): string | undefined =>
      recipients.find((recipient) => recipient.personId === member.personId)?.status;
    expect(statusOf(yes)).toBe('Sent');
    // Consent is never assumed from being on a list (AGENTS.md #8).
    expect(['Skipped', undefined]).toContain(statusOf(no));
    expect(['Skipped', undefined]).toContain(statusOf(unknown));
  });

  test('UAT-R07 a member who withdraws is not emailed on the next send', async ({ api, ward }) => {
    const admin = await api('wardAdmin');
    const member = await addMember(admin, 'Granted');
    const audience = await audienceOf(admin, ward, [member]);
    const first = await sendCampaign(admin, audience, `Fictional UAT Before ${unique()}`, 'First.');
    expect(
      first.recipients.find((recipient) => recipient.personId === member.personId)?.status,
    ).toBe('Sent');

    // Today only an admin can record this (there is no member self-service yet: see UAT-R04).
    await setConsent(admin, member, 'Withdrawn');
    const second = await sendCampaign(
      admin,
      audience,
      `Fictional UAT After ${unique()}`,
      'Second.',
    );
    expect(['Skipped', undefined]).toContain(
      second.recipients.find((recipient) => recipient.personId === member.personId)?.status,
    );
  });

  test('UAT-R06 the full message is on the ward’s public page, readable without signing in, on a phone', async ({
    api,
    ward,
    browser,
  }) => {
    const admin = await api('wardAdmin');
    const member = await addMember(admin, 'Granted');
    const audience = await audienceOf(admin, ward, [member]);
    const name = `Fictional UAT Hosted ${unique()}`;
    const message =
      'Fictional ward picnic this Saturday at 5pm at the Maple Hollow park pavilion. Bring a side dish and a chair.';
    await sendCampaign(admin, audience, name, message);

    // A member is never signed in when they arrive from their inbox.
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      const page = await phone.newPage();
      await open(page, `/${unitByKey('ward').publicSlug}`);
      await expect(page.getByRole('heading', { name })).toBeVisible();
      await expect(page.getByText(message)).toBeVisible();
      // No member contact data on the public page (AGENTS.md #14).
      await expect(page.getByText(member.email)).toHaveCount(0);
      // Readable on a phone: nothing wider than the screen.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
      await expect(page.locator('html')).toHaveAttribute('lang', /.+/);
    } finally {
      await phone.close();
    }
  });
});

test.describe('UAT · recipients: the pages a member lands on', () => {
  for (const path of [
    `/${unitByKey('ward').publicSlug}`,
    '/login',
    '/forgot-password',
    '/reset-password',
  ]) {
    test(`UAT-R09 ${path} works with a screen reader: page language, one main heading, named fields, image text`, async ({
      page,
    }) => {
      await open(page, path);
      await expect(page.locator('html')).toHaveAttribute('lang', /^[a-z]{2}/);
      await expect(page.locator('h1')).toHaveCount(1);
      const unnamed = await page.evaluate(() =>
        Array.from(document.querySelectorAll('input:not([type=hidden]), select, textarea'))
          .filter((field) => {
            const element = field as HTMLInputElement;
            const labelled = element.labels && element.labels.length > 0;
            return (
              !labelled &&
              !element.getAttribute('aria-label') &&
              !element.getAttribute('aria-labelledby')
            );
          })
          .map((field) => field.outerHTML.slice(0, 120)),
      );
      expect(unnamed, 'fields with no label').toEqual([]);
      await expect(page.locator('img:not([alt])')).toHaveCount(0);
    });
  }
});

test.describe('UAT · recipients: what the hub does not do yet', () => {
  test.fixme('UAT-R01 an admin uploads the whole ward list as a CSV; good rows are added, duplicates and bad emails are reported row by row (#14)', async () =>
    undefined);
  test.fixme('UAT-R02 the hub emails every member a "manage your preferences" invitation with their own sign-in link (#15)', async () =>
    undefined);
  test.fixme('UAT-R03 the invitation link signs in only that member, once, and expires; a used, expired or forwarded link is refused kindly (#15)', async () =>
    undefined);
  test.fixme('UAT-R03b after the link, the member can set a password and sign in with it later (#15)', async () =>
    undefined);
  test.fixme('UAT-R04 a signed-in member chooses their preferred channel and what they receive, and the next send honours it (#16)', async () =>
    undefined);
  test.fixme('UAT-R06b every ward email links to the full message on the ward’s page, straight to that message (#17)', async () =>
    undefined);
  test.fixme('UAT-R08 every ward email carries a one-click "manage preferences / unsubscribe" link for that member (#18)', async () =>
    undefined);
});
