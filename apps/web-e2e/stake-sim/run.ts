/** Plays the story. `run.ts` for the lot, `run.ts units people` for chapters on a stack that is already up. */
import path from 'node:path';
import { Person } from './browser';
import { runDir } from './env';
import { knownIssue } from './known';
import { closeAll, results } from './story';
import { accounts } from './chapters/accounts';
import { channels } from './chapters/channels';
import { directory } from './chapters/directory';
import { records } from './chapters/records';
import { sending } from './chapters/sending';
import { corners } from './chapters/corners';
import { months } from './chapters/months';
import { roles } from './chapters/roles';
import { units } from './chapters/units';

const chapters: Record<string, () => Promise<void>> = {
  units,
  accounts,
  directory,
  records,
  channels,
  sending,
  months,
  corners,
  roles,
};

const wanted = process.argv.slice(2);
process.on('unhandledRejection', (error) =>
  console.log('unhandled in a page:', error instanceof Error ? error.stack?.slice(0, 500) : error),
);
for (const [name, play] of Object.entries(chapters)) {
  if (wanted.length > 0 && !wanted.includes(name)) continue;
  const started = performance.now();
  console.log(`— ${name}`);
  try {
    await play();
  } catch (error) {
    console.log(
      `  ! ${name} stopped: ${error instanceof Error ? error.stack?.slice(0, 900) : String(error)}`,
    );
    process.exitCode = 1;
  }
  console.log(`  ${Math.round((performance.now() - started) / 1000)} s`);
}
Person.save(path.join(runDir, 'coverage.json'));
await closeAll();
const failed = results.filter((r) => !r.ok);
const unexpected = failed.filter((r) => !knownIssue(r.id));
console.log(
  `${results.length - failed.length} went as expected, ${failed.length - unexpected.length} wait on an open issue, ${unexpected.length} did not.`,
);
if (unexpected.length > 0) process.exitCode = 1;
process.exit();
