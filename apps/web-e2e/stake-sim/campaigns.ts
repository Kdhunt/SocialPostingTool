/** The steps people take on a campaign's four tabs. */
import type { Person } from './browser';
import { openTab } from './chapters/directory';
import { outside, until, world, type OutsideRecord } from './story';

export interface Plan {
  name: string;
  message?: string;
  audiences: { name: string; override?: string }[];
  channelText?: Record<string, string>;
  overlap?: { strategy: string | RegExp; prefer?: string };
}

export async function draft(p: Person, plan: Plan): Promise<string> {
  await p.goto('/campaigns/new');
  await p.fill('Campaign name', plan.name);
  if (plan.message) await p.fill(/^Base message/, plan.message);
  await p.press('button', 'Create draft');
  if (p.route !== '/campaigns/:id')
    throw new Error(`${plan.name} was not created: ${p.alerts().join(' / ')}`);
  const made = p.path;
  world.notes[`campaign ${plan.name}`] = made;
  await openTab(p, /Setup/);
  for (const audience of plan.audiences) {
    await choose(p, 'Add audience', audience.name);
    if (audience.override) await p.fill(/^Override message/, audience.override);
    await p.press('button', 'Add audience');
  }
  if (plan.channelText || plan.overlap) await openTab(p, /Content/);
  for (const [channel, text] of Object.entries(plan.channelText ?? {})) {
    await p.fill(channel, text);
    const box = p.controls().find((c) => c.id?.startsWith('channel-') && c.value === text);
    await p.press('button', 'Save', box.closest('.field').parentElement);
  }
  if (plan.overlap) {
    await choose(p, 'Strategy', plan.overlap.strategy);
    if (plan.overlap.prefer) await choose(p, 'Preferred audience', plan.overlap.prefer);
    await p.press('button', 'Save strategy');
  }
  if (p.problems().length > 0) throw new Error(`${plan.name}: ${p.problems().join(' / ')}`);
  return made;
}

/** Picks a choice by its text (selects hold ids). */
export async function choose(p: Person, label: string, text: string | RegExp): Promise<void> {
  const field = p
    .controls()
    .find((c) => c.tagName === 'SELECT' && p.describe(c).includes(`"${label}"`));
  if (!field) throw new Error(`${p.who} at ${p.path}: no list "${label}".`);
  const option = [...field.options].find((o: any) =>
    typeof text === 'string' ? o.textContent.trim() === text : text.test(o.textContent),
  );
  if (!option)
    throw new Error(
      `${p.who} at ${p.path}: "${label}" has no "${String(text)}": ${[...field.options].map((o: any) => o.textContent.trim()).join(' | ')}`,
    );
  await p.fill(label, option.value);
}

export async function submit(p: Person, path: string): Promise<void> {
  await p.goto(path);
  await openTab(p, /Review/);
  await p.press('button', 'Load preview');
  await p.press('button', 'Check readiness');
  if (!/Ready to submit/.test(p.main())) throw new Error(`Not ready: ${p.alerts().join(' / ')}`);
  await openTab(p, /Approve/);
  await p.press('button', 'Submit for approval');
  if (!/Waiting for approval/i.test(p.main()))
    throw new Error(`Not submitted: ${p.alerts().join(' / ')}`);
}

export async function decide(
  p: Person,
  path: string,
  verdict: 'Approve' | 'Reject',
  comment = '',
): Promise<void> {
  await p.goto(path);
  await openTab(p, /Approve/);
  if (comment) await p.fill(/^Comment/, comment);
  await p.press('button', verdict);
  if (p.problems().length > 0) throw new Error(p.problems().join(' / '));
}

export async function sendNow(p: Person, path: string): Promise<void> {
  await p.goto(path);
  await openTab(p, /Approve/);
  await p.press('button', /^(Send now|Retry send)$/);
  if (p.problems().length > 0) throw new Error(p.problems().join(' / '));
}

/** `at` is what the person types: local date and time. */
export async function schedule(p: Person, path: string, at: string): Promise<void> {
  await p.goto(path);
  await openTab(p, /Approve/);
  await p.fill('Send at', at);
  await p.press('button', 'Schedule send');
  if (p.problems().length > 0) throw new Error(p.problems().join(' / '));
}

export async function status(p: Person, path: string): Promise<string> {
  await p.goto(path);
  return p.items('.status-pill')[0] ?? '?';
}

/** Messages carrying this text, once they have stopped coming. */
export async function received(
  kind: 'email' | 'sms' | 'facebook',
  marker: string,
  atLeast = 1,
  ms = 20_000,
): Promise<OutsideRecord[]> {
  const holding = (): OutsideRecord[] =>
    outside(kind).filter((m) => JSON.stringify(m).includes(marker));
  await until(`${kind} with "${marker}"`, () => holding().length >= atLeast, ms);
  let count = -1;
  while (count !== holding().length) {
    count = holding().length;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return holding();
}

/** What someone in the ward types into "Send at" for a moment `hours` from now. */
export function localIn(hours: number): string {
  const at = new Date(Date.now() + hours * 3_600_000);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
