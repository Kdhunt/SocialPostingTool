/** The same finding for each role. */
const REFUSALS = /^roles\..*\.refusals$/;

/** Checks that fail for a reason somebody still has to decide or build, and the GitHub issue that holds it. Take a line out when its issue is closed. */
const ISSUES: Record<string, number> = {
  'audience.stakewide': 36,
  'public.private': 37,
  'audience.moveins': 39,
  'birthday.byitself': 39,
  'twofactor.recovery': 40,
  'unit.tenwards': 41,
  'confirm.wifi': 41,
  'approve.told': 42,
  'approve.own': 42,
  'bulletin.copy': 43,
  'campaign.copy': 43,
  'image.sent': 44,
  'destinations.fix': 45,
  'sms.form': 46,
  'directory.search.plain': 47,
  'signin.codecase': 48,
  'unit.oldpath': 48,
  'audit.older': 49,
};

/** The open issue a failing check waits on, if any. */
export function knownIssue(id: string): number | undefined {
  return REFUSALS.test(id) ? 50 : ISSUES[id];
}
