# The simulated stake

Plays six months of ordinary use on a practice copy of the hub: a district, a
region, two stakes and their wards, about 100 made-up members and leaders in
every role. They use the real pages, built for production, with a simulated
browser (happy-dom), so it runs where Playwright's browsers can't be
installed.

It shows what the screens **say and do**. It draws nothing, so it can't judge
how they look: overlap, contrast, spacing and small screens still need a real
browser (`pnpm --filter @ward-comms/web-e2e test:e2e:local`).

## Before you start

PostgreSQL and Redis on this machine, and `libfaketime` (`apt-get install
faketime`), which moves the hub's clock. The database name must end in
`_e2e`; it is emptied at the start of every run.

```bash
cd apps/web-e2e
pnpm exec tsx stake-sim/stack.ts up          # builds the web app, starts everything
pnpm exec tsx stake-sim/stack.ts play        # the whole story
pnpm exec tsx stake-sim/stack.ts play sending   # one chapter, on a stack that is up
pnpm exec tsx stake-sim/stack.ts look aspen.comms /campaigns   # what someone sees
pnpm exec tsx stake-sim/stack.ts down
```

`SIM_WEEKS=4` plays fewer weeks. Chapters build on each other, in this order:
units, accounts, directory, records, channels, sending, months, corners
(controls no ordinary week needs), roles. `tsx stake-sim/coverage.ts` lists
which pages and controls each role has used.

## Nothing leaves the machine

`outside-world.ts` stands in for the email service, the text service,
Facebook, the image generator and picture hosting. `no-outside-calls.mjs`
is loaded into every process and refuses any other address, so a missed
stand-in fails loudly instead of reaching someone.

Only the platform operator's account is put straight into the database,
because the hub has no screen for the first one. Units, users, members,
audiences and messages all go in through the screens.

## Reading the results

A `✗` is something that should work and doesn't. A `·` with a number waits on
an open GitHub issue (`known.ts`). When one of those starts to work, the run
says so: close the issue and take it out of the list. The run fails only on a
`✗`.

`.run/` holds the results, the made-up world, everything the stand-ins
received (`outside.jsonl`) and which controls each role used
(`coverage.json`). It is not committed.
