# UAT: the recipient journey

Requirement (product owner, 2026-12-18): a ward admin uploads the ward list, the hub emails every member
"we've set this up, click here to manage your preferences", the link signs that member in (a magic link)
and lets them set a password, the member chooses their preferred channel and what they receive, and
every ward email links to the full message on the ward's page. Every email the hub sends must work.

Automated: `apps/web-e2e/tests/local/recipient-journey.spec.ts` (local mock ward, fictional `.test`
addresses, simulated providers, account email to the local mail catcher). Parts not built yet are
`test.fixme` naming their issue, so they show in every run and switch on when the feature lands.

## Test cases

| ID       | Case                                                                                                                          | Traces | Status (2026-12-18)                                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------- |
| UAT-R01  | Admin uploads a CSV ward list: good rows added; duplicates, bad emails, missing names reported by row; re-upload adds nothing | #14    | Not built                                                   |
| UAT-R02  | Each member is emailed an invitation with their own link                                                                      | #15    | Not built                                                   |
| UAT-R03  | The link signs in only that member, once; used, expired, forwarded links refused kindly                                       | #15    | Not built                                                   |
| UAT-R03b | Member sets a password and signs in with it later; forgot-password works for members                                          | #15    | Not built                                                   |
| UAT-R04  | Signed-in member picks preferred channel and topics; next send honours it                                                     | #16    | Not built (admin-only today)                                |
| UAT-R05  | Member with consent is emailed; denied or unknown consent is skipped                                                          | —      | Pass                                                        |
| UAT-R06  | Full message on the ward's public page, no sign-in, on a phone, no contact data                                               | —      | Pass after #20 fix                                          |
| UAT-R06b | Each ward email links straight to that message on the ward's page                                                             | #17    | Not built                                                   |
| UAT-R07  | A member who withdraws is skipped on the next send                                                                            | —      | Pass (admin-recorded)                                       |
| UAT-R08  | Each ward email has a one-click unsubscribe / manage-preferences link and List-Unsubscribe headers                            | #18    | Not built                                                   |
| UAT-R09  | Public page, sign-in, forgot and reset password: page language, one h1, labelled fields, image text                           | #20    | Pass after #20 fix                                          |
| UAT-R10  | Account emails: confirm email, password reset (link works once, expires, generic error)                                       | —      | Pass (`guest.spec.ts`, `settings.spec.ts`, `admin.spec.ts`) |
| UAT-R11  | Campaign email subject says what the message is                                                                               | #19    | Pass after #19 fix (unit test)                              |

## Scripts for ward testers (once #14 to #18 land)

Business language, real people from the ward's leadership and members, fictional data only.

```
UAT-S1  Set up the ward                       (UAT-R01, R02)
Role: Ward clerk     Start: /login
Goal: Get your ward list into the hub and invite everyone.
Tasks: 1. Upload the ward list you were given.  2. Fix anything the hub says is wrong.  3. Invite the members.
Expected: Everyone on the list is in the directory once; members with an email are invited.
Result: Pass / Pass with comments / Fail   Ease (1–5): __   Comments: ________
```

```
UAT-S2  Set my preferences                    (UAT-R03, R03b, R04)
Role: Member         Start: the invitation email in your test inbox
Goal: Choose how the ward contacts you.
Tasks: 1. Open the link in the email.  2. Choose text instead of email for reminders.  3. Set a password.
       4. Sign out, then sign back in with your password.
Expected: You see only your own details; your choices are kept.
```

```
UAT-S3  Read a ward message                    (UAT-R06, R06b, R08)
Role: Member         Start: a ward email in your test inbox, on your phone
Goal: Read the full message, then stop getting these emails.
Tasks: 1. Open "View this message online".  2. Use the unsubscribe link.
Expected: The message opens on the ward's page; you get no more ward emails.
```

## Results, 2026-12-18 (build on `uat/recipient-journey`, from `main` 57fc4fe)

- Unit and integration: every package green (domain 200, validation 76, worker 79, database 59, API live-Postgres suite).
- Local e2e (full suite, mock ward): 234 passed, 3 failed; the 3 are test flakiness (#21), not product defects.
- Recipient journey spec: 15 passed, 7 `fixme` (features not built).

## Recommendation

**No-go for the recipient journey** as described: bulk import, invitations, member sign-in, member
preferences, the view-online link and unsubscribe don't exist yet (#14 to #18). **Go** for what's built
(the staff side, consent-respecting sends, the public page, account email) once this PR's two fixes (#19,
#20) are merged.
