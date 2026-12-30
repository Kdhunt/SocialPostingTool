/** Prints what each role reached, and which controls nobody has used yet, from the last run. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runDir } from './env';
import { PAGES } from './pages';

const { used, seen } = JSON.parse(readFileSync(path.join(runDir, 'coverage.json'), 'utf8')) as {
  used: string[];
  seen: Record<string, string[]>;
};

/** The menu and the page frame, which are the same everywhere. */
const FRAME =
  /^(link: (Account|Home|.*(Ward|Stake|Region|District|Hub))|button: (Open|Close) navigation|button: Sign out)$/;
const menu = new Set(
  Object.entries(seen)
    .filter(([key]) => key.endsWith(' /'))
    .flatMap(([, names]) => names.filter((name) => name.startsWith('link: '))),
);

const roles = [...new Set(Object.keys(seen).map((key) => key.split(' ')[0] ?? ''))];
const usedOn = (page: string, role?: string): Set<string> =>
  new Set(
    used
      .filter((line) => line.split(' ')[1] === page && (!role || line.startsWith(`${role} `)))
      .map((line) => line.split(' ').slice(2).join(' ')),
  );

let offered = 0;
let reached = 0;
for (const page of PAGES) {
  const by = roles.filter((role) => seen[`${role} ${page}`]);
  const names = new Set(by.flatMap((role) => seen[`${role} ${page}`] ?? []));
  const actions = [...names].filter(
    (name) => !FRAME.test(name) && (page === '/' || !menu.has(name)),
  );
  const done = usedOn(page);
  const left = actions.filter((name) => !done.has(name)).sort();
  offered += actions.length;
  reached += actions.length - left.length;
  console.log(`\n${page}\n  opened by: ${by.join(', ') || 'nobody'}`);
  console.log(
    `  used: ${
      actions
        .filter((name) => done.has(name))
        .sort()
        .join('; ') || '-'
    }`,
  );
  if (left.length > 0) console.log(`  not used: ${left.join('; ')}`);
}
console.log(`\n${reached} of ${offered} different controls used.`);
