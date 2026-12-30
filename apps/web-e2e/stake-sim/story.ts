/** What the simulation expects, what happened, and what the pretend date is. */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Person } from './browser';
import { clockFile, runDir } from './env';
import { knownIssue } from './known';

/** broke: doesn't do what it says. hard: works, but trips people up. missing: people need it and it isn't there. */
export type Kind = 'broke' | 'hard' | 'missing';

export interface Result {
  id: string;
  ok: boolean;
  kind: Kind;
  says: string;
  saw: string;
  day: number;
}

const resultsFile = path.join(runDir, 'results.jsonl');
const worldFile = path.join(runDir, 'world.json');

export const results: Result[] = [];

export function check(kind: Kind, id: string, says: string, ok: boolean, saw = ''): void {
  const result: Result = { id, ok, kind, says, saw: saw.slice(0, 600), day: world.day };
  results.push(result);
  appendFileSync(resultsFile, `${JSON.stringify(result)}\n`);
  if (ok && knownIssue(id))
    console.log(`  ✓ ${id} works now: close #${knownIssue(id)} and take it out of known.ts`);
  if (!ok && knownIssue(id)) console.log(`  · #${knownIssue(id)} ${id}: ${says}`);
  else if (!ok)
    console.log(`  ✗ [${kind}] ${id}: ${says}${saw ? `\n      saw: ${result.saw}` : ''}`);
}

/** Runs one step of the story. A step that can't be done is a finding, and the story goes on. */
export async function step(id: string, says: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    check('broke', id, says, true);
  } catch (error) {
    check('broke', id, says, false, error instanceof Error ? error.message : String(error));
  }
}

export interface Account {
  key: string;
  unit: string;
  username: string;
  password: string;
  role: string;
  name: string;
  email: string;
}
export interface UnitState {
  key: string;
  level: string;
  name: string;
  code: string;
  slug: string;
  parent?: string;
  timeZone: string;
}
interface World {
  day: number;
  units: Record<string, UnitState>;
  accounts: Record<string, Account>;
  notes: Record<string, string>;
  members: Record<string, Member>;
}
/** The simulation's own record of each member, to check the hub against. */
export interface Member {
  ward: string;
  name: string;
  gender: string;
  born: string;
  email?: string;
  emailConsent?: string;
  phone?: string;
  phoneConsent?: string;
  active: boolean;
}
export const world: World = existsSync(worldFile)
  ? (JSON.parse(readFileSync(worldFile, 'utf8')) as World)
  : { day: 0, units: {}, accounts: {}, notes: {}, members: {} };

/** Members of a ward who are active, at least this old today, and said yes to email. */
export function expected(ward: string, minAge = 0, maxAge = 200): Member[] {
  const today = new Date().toISOString().slice(0, 10);
  return Object.values(world.members).filter((m) => {
    const age =
      Number(today.slice(0, 4)) -
      Number(m.born.slice(0, 4)) -
      (today.slice(5) < m.born.slice(5) ? 1 : 0);
    return (
      m.ward === ward &&
      m.active &&
      m.email &&
      m.emailConsent === 'Grant' &&
      age >= minAge &&
      age <= maxAge
    );
  });
}

export function remember(): void {
  writeFileSync(worldFile, JSON.stringify(world, null, 1));
}

/** Moves the hub's clock forward to a day of the simulation (fractions are hours). */
export async function goToDay(day: number): Promise<void> {
  if (day < world.day) return;
  world.day = day;
  writeFileSync(clockFile, `+${Math.round(day * 86_400)}s`);
  remember();
  await new Promise((resolve) => setTimeout(resolve, 60));
}

const open = new Map<string, Person>();

/** Fills in and sends the sign-in form. */
export async function signIn(
  person: Person,
  account: { username: string; password: string },
  code: string,
): Promise<void> {
  await person.goto('/login');
  await person.fill(/^Unit code/, code);
  await person.fill(/^Username/, account.username);
  await person.fill(/^Password/, account.password);
  await person.press('button', 'Sign in');
}

/** The person's own browser, signed in; signs in again when their session has run out. "key#2" is their second device. */
export async function as(key: string): Promise<Person> {
  const account = world.accounts[key.split('#')[0] ?? key];
  if (!account) throw new Error(`No account ${key}.`);
  let person = open.get(key);
  if (!person) {
    person = new Person(account.username, account.role);
    open.set(key, person);
  }
  if (person.document.querySelector('.app-shell__main')) await person.goto('/');
  if (!person.document.querySelector('.app-shell__main') || person.path.startsWith('/login')) {
    await signIn(person, account, world.units[account.unit]?.code ?? '');
    if (person.path.startsWith('/login'))
      throw new Error(
        `${account.username} could not sign in: ${person.alerts().join(' / ')} (${person.lastRefusal})`,
      );
  }
  return person;
}

export async function visitor(name = 'visitor'): Promise<Person> {
  let person = open.get(name);
  if (!person) {
    person = new Person(name, 'Visitor');
    open.set(name, person);
  }
  return person;
}

export async function closeAll(): Promise<void> {
  Person.save(path.join(runDir, 'coverage.json'));
  for (const person of open.values()) await person.close();
  open.clear();
}

export interface OutsideRecord {
  kind: string;
  at: string;
  to?: string;
  from?: string;
  subject?: string;
  text?: string;
  html?: string;
  body?: string;
  [key: string]: unknown;
}
export function outside(kind?: string): OutsideRecord[] {
  const file = path.join(runDir, 'outside.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as OutsideRecord)
    .filter((record) => !kind || record.kind === kind);
}

/** Waits for something outside the page (an email, a text) to turn up. */
export async function until<T>(
  what: string,
  look: () => T | undefined | false,
  ms = 15_000,
): Promise<T> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    const found = look();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Waited ${ms / 1000} seconds for ${what}; it never came.`);
}
