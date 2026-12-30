/** Each promise the campaign screens make, tried once with care. */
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
import { as, check, goToDay, outside, remember, step, visitor, world } from '../story';
import { addContact, addPerson, openTab } from './directory';
import { outsideUrl } from '../env';

/** Written by the coordinator, passed by the approver. */
async function ready(plan: Parameters<typeof draft>[1]): Promise<string> {
  const comms = await as('aspen.comms');
  const path = await draft(comms, plan);
  await submit(comms, path);
  await decide(await as('aspen.approver'), path, 'Approve');
  return path;
}

export async function sending(): Promise<void> {
  await goToDay(Math.max(world.day + 0.5, 6));
  const comms = await as('aspen.comms');
  const approver = await as('aspen.approver');

  await step('send.first', 'A first message reaches each adult with consent, once', async () => {
    const path = await ready({
      name: 'Ward temple night',
      message: 'SIM-A Temple night is Friday at 6:00 PM.',
      audiences: [{ name: 'Adults' }],
      channelText: { SMS: 'SIM-A Temple night Fri 6 PM' },
    });
    await sendNow(approver, path);
    const mail = await received('email', 'SIM-A');
    const texts = await received('sms', 'SIM-A');
    const to = mail.map((m) => String(m.to));
    check(
      'broke',
      'send.once',
      'Nobody gets the same email twice',
      new Set(to).size === to.length,
      to.filter((t, i) => to.indexOf(t) !== i).join(', '),
    );
    const numbers = texts.map((m) => String(m.to));
    check(
      'broke',
      'send.sms.once',
      'Nobody gets the same text twice',
      new Set(numbers).size === numbers.length,
      numbers.filter((t, i) => numbers.indexOf(t) !== i).join(', '),
    );
    check(
      'broke',
      'send.status',
      'The campaign reads Sent afterwards',
      (await status(approver, path)) === 'Sent',
      await status(approver, path),
    );
    check(
      'hard',
      'send.sms.footer',
      'A short text stays one message long (160 characters)',
      texts.every((t) => String(t.body).length <= 160),
      `${String(texts[0]?.body).length} characters: ${String(texts[0]?.body)}`,
    );
  });

  await step('send.banner', 'The campaigns page describes the site people are on', async () => {
    await comms.goto('/campaigns');
    if (/Local development/.test(comms.main()))
      throw new Error(
        'It says "Local development uses the provider simulator — no messages are sent", although messages are sent.',
      );
  });

  await step(
    'content.unsaved',
    'Someone who edits the message and submits sends the edit, or is stopped',
    async () => {
      const path = await draft(comms, {
        name: 'Potluck',
        message: 'SIM-B Potluck is at 5.',
        audiences: [{ name: 'Ward council' }],
      });
      await comms.goto(path);
      await openTab(comms, /Content/);
      await comms.fill('Message', 'SIM-B Potluck is at SIX.');
      await openTab(comms, /Approve/);
      await comms.press('button', 'Submit for approval');
      const warned = /unsaved|save/i.test(comms.alerts().join(' ')) || comms.dialogs.length > 0;
      if (warned) return;
      await decide(approver, path, 'Approve');
      await sendNow(approver, path);
      const mail = await received('email', 'SIM-B');
      if (!JSON.stringify(mail[0]).includes('SIX'))
        throw new Error('The old text went out, and nothing said the edit had not been saved.');
    },
  );

  await step(
    'overlap.prefer',
    'Someone in two audiences gets the message the overlap setting promises',
    async () => {
      const path = await ready({
        name: 'Conference',
        message: 'SIM-C General version.',
        audiences: [
          { name: 'Adults', override: 'SIM-C For all adults.' },
          { name: 'Relief Society', override: 'SIM-C For the Relief Society.' },
        ],
        overlap: { strategy: /specific|prefer.*audience/i, prefer: 'Relief Society' },
      });
      await comms.goto(path);
      await openTab(comms, /Review/);
      await comms.press('button', 'Load preview');
      const promised = /Uses Relief Society/.test(comms.main());
      await sendNow(approver, path);
      const mail = await received('email', 'SIM-C');
      const women = mail.filter((m) =>
        /^(ada|beatriz|clementine|dorothea|esperanza|fern|greta|hyacinth|ione|juniper)\./.test(
          String(m.to),
        ),
      );
      const wrong = women.filter((m) => !JSON.stringify(m).includes('For the Relief Society'));
      if (wrong.length > 0)
        throw new Error(
          `${promised ? 'The preview says "Uses Relief Society". ' : ''}${wrong.length} of ${women.length} women got another version: ${String(wrong[0]?.body).slice(0, 80)}`,
        );
    },
  );
  await step(
    'overlap.base',
    '"Prefer base" sends people in two audiences the general message',
    async () => {
      const path = await ready({
        name: 'Conference two',
        message: 'SIM-D General version.',
        audiences: [
          { name: 'Adults', override: 'SIM-D For all adults.' },
          { name: 'Relief Society', override: 'SIM-D For the Relief Society.' },
        ],
        overlap: { strategy: /base/i },
      });
      await sendNow(approver, path);
      const mail = await received('email', 'SIM-D');
      const ada = mail.filter((m) => /^ada\./.test(String(m.to)));
      if (!ada.every((m) => JSON.stringify(m).includes('General version')))
        throw new Error(`Ada got: ${String(ada[0]?.body).slice(0, 80)}`);
    },
  );

  await step('text.long', 'A text that is too long is caught before it is sent', async () => {
    const long = `SIM-E ${'Please remember the building cleaning on Saturday. '.repeat(5)}`;
    const path = await draft(comms, {
      name: 'Long text',
      message: long,
      audiences: [{ name: 'Adults' }],
    });
    await comms.goto(path);
    await openTab(comms, /Review/);
    await comms.press('button', 'Load preview');
    const flagged = /Exceeds limit/.test(comms.main());
    await comms.press('button', 'Check readiness');
    const passed = /Ready to submit/.test(comms.main());
    if (passed)
      throw new Error(
        `The readiness check says "Ready to submit" for a ${long.length}-character text (the limit is 160)${flagged ? '; only the preview mentions the limit' : ''}.`,
      );
  });

  await step(
    'schedule.send',
    'A scheduled message goes out at its time and not before',
    async () => {
      const path = await ready({
        name: 'Scheduled cleaning',
        message: 'SIM-F Building cleaning.',
        audiences: [{ name: 'Ward council' }],
      });
      await schedule(approver, path, localIn(30));
      await goToDay(world.day + 1);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      if (outside('email').some((m) => JSON.stringify(m).includes('SIM-F')))
        throw new Error('It went out early.');
      await goToDay(world.day + 0.5);
      await received('email', 'SIM-F');
      await goToDay(world.day + 0.01);
      const now = await status(await as('aspen.approver'), path);
      if (now !== 'Sent') throw new Error(`It reads ${now}.`);
    },
  );
  await step('schedule.past', 'A time in the past is refused', async () => {
    const path = await ready({
      name: 'Past',
      message: 'SIM-G Past.',
      audiences: [{ name: 'Ward council' }],
    });
    await schedule(await as('aspen.approver'), path, localIn(-48)).then(
      () => {
        throw new Error('It was accepted.');
      },
      (error: Error) => {
        if (!/future|past/i.test(error.message)) throw error;
      },
    );
  });
  await step('schedule.change', 'A scheduled message can be moved to another time', async () => {
    const path = await ready({
      name: 'Moved activity',
      message: 'SIM-H Activity.',
      audiences: [{ name: 'Ward council' }],
    });
    const p = await as('aspen.approver');
    await schedule(p, path, localIn(40));
    await p.goto(path);
    await openTab(p, /Approve/);
    if (!p.has('textbox', 'Send at'))
      throw new Error(
        'Once scheduled, the only choices are Send now, Cancel and Archive. Changing the time means cancelling and writing it again.',
      );
    await p.fill('Send at', localIn(10));
    await p.press('button', 'Move to this time');
    if (p.problems().length > 0) throw new Error(p.problems().join(' / '));
    await goToDay(world.day + 0.45);
    const first = (await received('email', 'SIM-H')).length;
    await goToDay(world.day + 1.5);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const again = outside('email').filter((m) => JSON.stringify(m).includes('SIM-H')).length;
    if (again !== first)
      throw new Error(
        `It went out at the new time (${first} emails) and again at the old one (${again}).`,
      );
  });
  await step(
    'schedule.sendnow',
    '"Send now" on a scheduled message sends it once and it reads Sent',
    async () => {
      const path = await ready({
        name: 'Early send',
        message: 'SIM-I Early.',
        audiences: [{ name: 'Ward council' }],
      });
      const p = await as('aspen.approver');
      await schedule(p, path, localIn(20));
      await sendNow(p, path);
      const first = (await received('email', 'SIM-I')).length;
      const now = await status(p, path);
      await goToDay(world.day + 1.2);
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const again = outside('email').filter((m) => JSON.stringify(m).includes('SIM-I')).length;
      check(
        'broke',
        'schedule.sendnow.once',
        'It does not go out a second time at the scheduled hour',
        again === first,
        `${first} emails, then ${again}`,
      );
      const later = await status(await as('aspen.approver'), path);
      if (later !== 'Sent')
        throw new Error(
          `Everyone has it, but it reads ${now}, and ${later} the day after its scheduled time.`,
        );
    },
  );
  await step(
    'schedule.cancel',
    'A cancelled message is not sent and its history says cancelled',
    async () => {
      const path = await ready({
        name: 'Called off',
        message: 'SIM-J Called off.',
        audiences: [{ name: 'Ward council' }],
      });
      const p = await as('aspen.approver');
      await schedule(p, path, localIn(10));
      await p.goto(path);
      await openTab(p, /Approve/);
      p.dialogs = [];
      await p.press('button', 'Cancel campaign');
      check(
        'hard',
        'cancel.confirm',
        'Cancelling (which cannot be undone) asks first',
        p.dialogs.length > 0 || /are you sure/i.test(p.main()),
        'One press cancels it for good.',
      );
      const history = p.main().slice(p.main().indexOf('History'));
      await goToDay(world.day + 0.6);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      if (outside('email').some((m) => JSON.stringify(m).includes('SIM-J')))
        throw new Error('It was sent.');
      if (!/Cancelled/.test(history))
        throw new Error(`Nothing was sent, but the history still says: ${history.slice(0, 200)}`);
    },
  );

  await step(
    'approve.reject',
    'A rejected message goes back, is corrected and passes',
    async () => {
      const writer = await as('aspen.writer');
      const path = await draft(writer, {
        name: 'Service project',
        message: 'SIM-K Bring a shovle.',
        audiences: [{ name: 'Ward council' }],
      });
      await submit(writer, path);
      await decide(await as('aspen.approver'), path, 'Reject', 'Shovel is misspelled.');
      await writer.goto(path);
      await openTab(writer, /Approve/);
      if (!/Shovel is misspelled/.test(writer.main()))
        throw new Error('The writer cannot see why.');
      await writer.press('button', 'Reopen as draft');
      await openTab(writer, /Content/);
      await writer.fill('Message', 'SIM-K Bring a shovel.');
      await writer.press('button', 'Save content');
      await submit(writer, path);
      await decide(await as('aspen.approver'), path, 'Approve', 'Thank you');
      await sendNow(await as('aspen.approver'), path);
      const mail = await received('email', 'SIM-K');
      if (JSON.stringify(mail).includes('shovle')) throw new Error('The old text went out.');
    },
  );
  await step('approve.told', 'An approver hears that something is waiting', async () => {
    const p = await as('aspen.approver');
    await draftWaiting(p);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const told = outside('email').some(
      (m) => String(m.to).startsWith('approver@aspen') && /approv/i.test(String(m.subject)),
    );
    if (!told)
      throw new Error(
        'No email goes to the people who can approve. They find out by opening the hub and looking.',
      );
  });
  await step('approve.own', 'Someone cannot approve their own message', async () => {
    const p = await as('aspen.comms');
    const path = await draft(p, {
      name: 'Own approval',
      message: 'SIM-L Own.',
      audiences: [{ name: 'Ward council' }],
    });
    await submit(p, path);
    await openTab(p, /Approve/);
    if (p.has('button', 'Approve'))
      throw new Error('The person who wrote and submitted it is offered Approve.');
  });

  await step(
    'contact.moved',
    'Someone marked inactive after moving away stops getting messages',
    async () => {
      const clerk = await as('aspen.admin');
      const path =
        world.notes['id ione.marrowby@aspen.example.test'] ??
        Object.entries(world.notes).find(([k]) =>
          /^id (ada|dorothea|fern)\..*@aspen/.test(k),
        )?.[1] ??
        '';
      const address =
        Object.entries(world.notes)
          .find(([k, v]) => k.startsWith('id ') && v === path)?.[0]
          .slice(3) ?? '';
      await clerk.goto(path);
      await clerk.press('button', 'Mark inactive');
      if (world.members[path]) (world.members[path] as { active: boolean }).active = false;
      world.notes['moved away'] = address;
      const send = await ready({
        name: 'After the move',
        message: 'SIM-M Hello.',
        audiences: [{ name: 'Adults' }],
      });
      await sendNow(await as('aspen.approver'), send);
      const mail = await received('email', 'SIM-M');
      if (mail.some((m) => m.to === address))
        throw new Error(`${address} was marked inactive and still got the next email.`);
    },
  );
  await step(
    'audience.moveins',
    'A new member joins the audiences whose rules they meet',
    async () => {
      const clerk = await as('aspen.admin');
      await addPerson(clerk, {
        first: 'Newbury',
        last: 'Freshly',
        gender: 'Male',
        age: 34,
        birthdayIn: 100,
        email: 'newbury@aspen.example.test',
      });
      await openTab(clerk, /Contact/);
      await addContact(clerk, 'Email', 'newbury@aspen.example.test', 'Grant');
      const send = await ready({
        name: 'Welcome',
        message: 'SIM-N Welcome.',
        audiences: [{ name: 'Adults' }],
      });
      await sendNow(await as('aspen.approver'), send);
      const mail = await received('email', 'SIM-N');
      if (!mail.some((m) => m.to === 'newbury@aspen.example.test'))
        throw new Error(
          'A 34-year-old added today is not in "Adults" (18 and over) until someone opens it and presses Apply rules. Nothing says so.',
        );
    },
  );
  await step('contact.shared', 'A couple sharing one email address get one copy', async () => {
    const clerk = await as('aspen.admin');
    for (const first of ['Olive', 'Otto']) {
      await addPerson(clerk, {
        first,
        last: 'Sharewell',
        gender: first === 'Olive' ? 'Female' : 'Male',
        age: 60,
        birthdayIn: 200,
      });
      await openTab(clerk, /Contact/);
      await addContact(clerk, 'Email', 'sharewells@aspen.example.test', 'Grant');
    }
    await clerk.goto(world.notes['audience aspen Adults'] ?? '');
    await clerk.press('button', 'Apply rules');
    const send = await ready({
      name: 'Couples',
      message: 'SIM-O Couples.',
      audiences: [{ name: 'Adults' }],
    });
    await sendNow(await as('aspen.approver'), send);
    const copies = (await received('email', 'SIM-O')).filter(
      (m) => m.to === 'sharewells@aspen.example.test',
    ).length;
    if (copies !== 1) throw new Error(`${copies} copies arrived.`);
  });
  await step(
    'contact.bounce',
    'A refused address and an invalid number show as failed, and the rest still go',
    async () => {
      const clerk = await as('aspen.admin');
      await addPerson(clerk, {
        first: 'Bounce',
        last: 'Backley',
        gender: 'Male',
        age: 44,
        birthdayIn: 200,
      });
      await openTab(clerk, /Contact/);
      await addContact(clerk, 'Email', 'bounce@aspen.example.test', 'Grant');
      await addContact(clerk, 'Phone', '(801) 555-0100', 'Grant');
      await addPerson(clerk, {
        first: 'Slow',
        last: 'Backley',
        gender: 'Male',
        age: 45,
        birthdayIn: 200,
      });
      await openTab(clerk, /Contact/);
      await addContact(clerk, 'Email', 'slow@aspen.example.test', 'Grant');
      await clerk.goto(world.notes['audience aspen Adults'] ?? '');
      await clerk.press('button', 'Apply rules');
      const path = await ready({
        name: 'Bounces',
        message: 'SIM-P Bounces.',
        audiences: [{ name: 'Adults' }],
        channelText: { SMS: 'SIM-P text' },
      });
      const p = await as('aspen.approver');
      await sendNow(p, path);
      await received('email', 'SIM-P');
      for (let i = 0; i < 4; i += 1) {
        await goToDay(world.day + 0.05);
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      const slow = outside('email').filter(
        (m) => m.to === 'slow@aspen.example.test' && JSON.stringify(m).includes('SIM-P'),
      ).length;
      check(
        'broke',
        'contact.slow',
        'An address that is busy at first gets the message on a later try',
        slow === 1,
        `${slow} copies arrived`,
      );
      const seen = await as('aspen.approver');
      await seen.goto(path);
      await openTab(seen, /Approve/);
      await seen.press('button', 'Refresh results');
      await seen.press('button', /^Batch/);
      const row = seen.row(/Bounce Backley.*Email|Bounce Backley/).textContent.replace(/\s+/g, ' ');
      if (!/failed|dead|not delivered/i.test(row)) throw new Error(`No failure is shown. ${row}`);
      check(
        'hard',
        'results.words',
        'Results use words a ward leader knows',
        !/dead letter/i.test(seen.main()),
        'A message that could not be delivered is labelled "Dead lettered".',
      );
      check(
        'hard',
        'results.reason',
        'A failed message says why in plain words',
        /—/.test(seen.row(/Bounce Backley/).textContent),
        row,
      );
      world.notes['results text'] = seen.main().slice(-900);
    },
  );

  await step('facebook.post', 'A Facebook campaign posts once to the ward’s own Page', async () => {
    const path = await ready({
      name: 'Open house',
      message: 'SIM-Q Open house Saturday.',
      audiences: [{ name: 'Facebook followers' }],
    });
    await sendNow(await as('aspen.approver'), path);
    const posts = await received('facebook', 'SIM-Q');
    if (posts.length !== 1 || !JSON.stringify(posts[0]).includes('555000333'))
      throw new Error(JSON.stringify(posts).slice(0, 300));
  });
  await step(
    'facebook.expired',
    'When Facebook has withdrawn access, the campaign says so and can be sent again after reconnecting',
    async () => {
      await fetch(`${outsideUrl}/control/revoke-facebook-token?token=fictional-aspen-token`);
      const path = await ready({
        name: 'Second open house',
        message: 'SIM-R Second.',
        audiences: [{ name: 'Facebook followers' }],
      });
      let p = await as('aspen.approver');
      await sendNow(p, path);
      await new Promise((resolve) => setTimeout(resolve, 4000));
      await p.goto(path);
      await openTab(p, /Approve/);
      await p.press('button', 'Refresh results');
      await p.press('button', /^Batch/);
      if (!/failed|dead|not delivered/i.test(p.main()))
        throw new Error(`Nothing says it failed: ${p.main().slice(-300)}`);
      check(
        'hard',
        'facebook.expired.reason',
        'The failure says to reconnect the Page',
        /reconnect|connect/i.test(p.main().slice(-400)),
        p.main().slice(-300),
      );
      const admin = await as('aspen.admin');
      await admin.goto('/admin/facebook-page');
      await admin.fill('Page name (optional)', 'Fictional Aspen Ward');
      await admin.fill('Page id', '555000333');
      await admin.fill('Page access token', 'fictional-aspen-token-2');
      await admin.press('button', 'Save page for this ward');
      p = await as('aspen.approver');
      const now = await status(p, path);
      await openTab(p, /Approve/);
      await p.press('button', 'Refresh results');
      await p.press('button', /^Batch/);
      const again = /Send now|Retry send|undelivered ones again/;
      if (!p.has('button', again))
        throw new Error(`It reads "${now}" and offers no way to send the failed post again.`);
      await p.press('button', again);
      await received('facebook', 'SIM-R');
    },
  );

  await step(
    'image.sent',
    'A picture added to a campaign reaches the people it is sent to',
    async () => {
      const p = await as('aspen.comms');
      const path = await draft(p, {
        name: 'Picture',
        message: 'SIM-S Picture.',
        audiences: [{ name: 'Ward council' }],
      });
      await p.goto(path);
      await openTab(p, /Content/);
      await p.fill('Image URL or storage reference', 'https://images.example.test/flyer.png');
      await p.fill('Alt text', 'A flyer');
      await p.press('button', 'Register image');
      await choose(p, 'Base image (optional)', /flyer/);
      check(
        'hard',
        'image.named',
        'A picture in the list is named by its description',
        /flyer/i.test(p.main()),
        p.main().match(/Registered image[^)]*\)/)?.[0] ?? '',
      );
      const told = /carry the words only/i.test(p.main());
      await p.press('button', 'Save content');
      await p.goto(path);
      await openTab(p, /Content/);
      check(
        'broke',
        'image.kept',
        'After a reload the campaign still shows its picture',
        /flyer/i.test(p.main()) ||
          p.controls().some((c) => c.id === 'base-image-asset-id' && c.value),
        'The picture list is gone, so it looks as if there is none.',
      );
      await submit(p, path);
      await decide(await as('aspen.approver'), path, 'Approve');
      await sendNow(await as('aspen.approver'), path);
      const mail = await received('email', 'SIM-S');
      const included = JSON.stringify(mail[0]).includes('flyer.png');
      check(
        'broke',
        'image.told',
        'Whoever adds a picture knows where it will show',
        included || told,
        'The email has only the words, and nothing warned that pictures are left out.',
      );
      if (!included)
        throw new Error('The picture is on the public page only; the email has just the words.');
    },
  );
  await step('image.ai', 'An AI picture is made, discarded, made again and confirmed', async () => {
    const p = await as('aspen.comms');
    const path = await draft(p, {
      name: 'AI picture',
      message: 'SIM-T Picture.',
      audiences: [{ name: 'Ward council' }],
    });
    await p.goto(path);
    await openTab(p, /Content/);
    const inner = p.document.querySelector('#ai-prompt').closest('details');
    await p.fill('Prompt', 'A made-up chapel in the snow');
    await p.fill('Alt text', 'Chapel in snow', inner);
    await p.press('button', 'Generate draft');
    await p.press('button', 'Discard');
    await p.fill('Prompt', 'A made-up chapel in spring');
    await p.fill('Alt text', 'Chapel in spring', inner);
    await p.press('button', 'Generate draft');
    await p.press('button', 'Confirm');
    if (p.alerts().length > 0) throw new Error(p.alerts().join(' / '));
  });

  await step(
    'public.private',
    'A message to one private group stays off the public page',
    async () => {
      const path = await ready({
        name: 'Ward council agenda',
        message: 'SIM-U Private: visit the Copperpots.',
        audiences: [{ name: 'Ward council' }],
      });
      await sendNow(await as('aspen.approver'), path);
      await received('email', 'SIM-U');
      const passerby = await visitor();
      await passerby.goto('/aspenward');
      if (/SIM-U/.test(passerby.text()))
        throw new Error(
          'Anyone who opens the ward’s public page can read it. There is no way to keep a sent message off that page.',
        );
    },
  );
  await step('campaign.copy', 'Last month’s message can be used again', async () => {
    const p = await as('aspen.comms');
    await p.goto(world.notes['campaign Ward temple night'] ?? '');
    const everywhere = p
      .controls()
      .map((c) => p.describe(c))
      .join(' ');
    if (!/copy|duplicate|use again/i.test(everywhere))
      throw new Error(
        'A sent campaign has no way to copy it, so a monthly reminder is typed in again each time.',
      );
  });
  await step('campaign.archive', 'Old campaigns are archived, and can be found again', async () => {
    const p = await as('aspen.comms');
    await p.goto(world.notes['campaign Past'] ?? '');
    await openTab(p, /Approve/);
    await p.press('button', 'Archive');
    await p.goto('/campaigns');
    await p.fill('Search by name', 'Past');
    await p.press('button', 'Search');
    if (p.find('link', /^Past/).length > 0) throw new Error('Still listed.');
    await p.tick('Include archived');
    await p.press('button', 'Search');
    if (p.find('link', /Past/).length === 0) throw new Error('Not found among archived campaigns.');
    await p.fill('Status', 'Sent');
    await p.press('button', 'Search');
  });
  remember();
}

async function draftWaiting(p: Person): Promise<void> {
  const comms = await as('aspen.writer');
  const path = await draft(comms, {
    name: 'Waiting for a decision',
    message: 'SIM-V Waiting.',
    audiences: [{ name: 'Ward council' }],
  });
  await submit(comms, path);
  await p.goto('/');
}
