# Delivery engine (Phase 8 + post-phase)

The delivery engine expands an approved campaign version into concrete
recipients, enqueues one BullMQ job per recipient, kicks the first batch
in the send-now request, and processes remaining jobs through
Email/SMS/Facebook Page adapters (simulated, credentialed-simulated,
or live depending on `PROVIDER_MODE`).

## Behavior

- **Recipient expansion** — merges selected audiences (deduplicating
  people across overlaps), then expands to Email/Sms contact methods
  with **Granted** consent only, plus one Facebook Page recipient per
  resolved page destination **for that ward**. Each ward publishes only
  to Facebook Pages it connected; Page tokens are never shared across wards.
- **Idempotency** — batch key = `(campaignId, campaignVersionId)`;
  recipient key = `(channel, person, contactMethod)` or
  `(FacebookPage, destination)`. Re-starting send reuses the batch;
  reprocessing a job never double-sends (claim guard).
- **Retries / DLQ** — transient failures retry with exponential backoff
  up to 5 attempts; permanent failures dead-letter immediately. A recipient
  is claimed (`Sending`) before its provider call and nothing reclaims a
  `Sending` row, so a provider error that throws is recorded as a
  `provider_unavailable` attempt and retried rather than left in `Sending`.
  Live provider calls time out after 10 seconds (see `docs/providers.md`).
- **Immediate kick** — `send-now` processes up to 25 pending recipients
  in the same API request (same claim guard as the worker). Remaining
  jobs stay on Redis for `/api/cron/process-delivery-queue`.
- **Partial success** — one recipient failing never blocks others;
  batch status rolls up to `PartialFailure` when some sent and some
  dead-lettered.
- **Audit** — `delivery.batch.started`, `delivery.recipient.sent`,
  `delivery.recipient.dead_lettered`, plus campaign status changes.
- **Scheduled sends** — the worker polls `CampaignSchedule` rows where
  `scheduledFor <= now`, `cancelledAt` is null, and the campaign status
  is `Scheduled`, then starts delivery through the same idempotent batch
  path as `send-now`. Interval: `SCHEDULE_POLL_INTERVAL_MS` (default 60s).

## API

- `POST /campaigns/:id/send-now` — starts delivery (same as
  `POST /campaigns/:id/delivery-batches`). If the campaign is already
  `Sending` with pending recipients, this kicks them again (claim guards
  prevent duplicates). The UI labels that action **Retry send**.
- `POST /campaigns/:id/delivery-batches/:batchId/retry-failed` — tries the
  recipients that were not delivered once more (after a Page is connected
  again, or a wrong address corrected). Nobody who has the message gets it
  again, and people who withdrew consent or were marked inactive since are
  left alone. Audited as `delivery.batch.retried`.
- `GET /campaigns/:id/delivery-batches`
- `GET /campaigns/:id/delivery-batches/:batchId`

  Recipient rows include `displayName` (preferred or legal name, or
  "Facebook page destination") so operators can see who was targeted
  without opening directory records.

Requires `campaigns.send` (start) or `campaigns.send` /
`campaigns.approve` (read).

## Running locally

1. PostgreSQL + Redis via `docker compose up -d`
2. Apply migrations, seed, start API and worker:

```bash
pnpm --filter @ward-comms/database db:migrate
pnpm --filter @ward-comms/database db:seed
pnpm --filter @ward-comms/database db:seed:dev
pnpm --filter @ward-comms/api dev
pnpm --filter @ward-comms/worker dev
```

## Simulated failure knobs

| Channel | Trigger | Result |
| --- | --- | --- |
| Email | address contains `simulate-permanent-failure` | permanent |
| Email | address contains `simulate-transient-failure` | transient |
| SMS | number contains `555-0100` | permanent |
| SMS | number contains `555-0199` | transient |
| Facebook | message contains `simulate-permanent-failure` | permanent |
| Facebook | message contains `simulate-transient-failure` | transient |

Campaign email is always sent through the site's own email account (the
`SYSTEM_EMAIL_*` settings), with the ward's name as the sender; see
"Campaign email" in `docs/providers.md`.

Account verification and password-reset emails use a separate
`OutboundMessage` outbox (`docs/account-email.md`), not `DeliveryRecipient`.

## Known gaps

- When a person belongs to multiple overlapping audiences with different
  overrides, the first contributing audience (stable merge order) wins
  for content resolution.
  *No longer the case:* the overlap strategy now decides, see below.

## Who gets which version

`planDeliveryRecipients` (`packages/domain/src/delivery/plan-recipients.ts`)
builds the recipient rows for both `send-now` and the schedule poller, so a
scheduled campaign and one sent by hand reach the same people with the same
words, and both match the preview.

- Someone in several selected audiences gets the version that the
  campaign's overlap strategy picks.
- People marked inactive are left out, even while they are still listed in
  an audience.
- An address or number that several people share gets one copy of the same
  text. The others are kept as skipped rows with the reason
  `shared_contact`.
- A text message over 160 characters blocks submission until a shorter SMS
  version is added.
- Destinations are still pooled per campaign: everyone in any selected
  audience is reached on every channel that any of those audiences uses.
