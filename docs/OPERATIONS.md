# Operations

Use the [deployment guide](TESTNET-DEPLOYMENT.md) for service provisioning and
release acceptance. This guide covers ongoing maintenance.

- [Artwork storage and retention](#artwork-storage-and-retention)
- [Request protection and security metrics](#request-protection-and-security-metrics)
- [Catalog availability during the public Testnet](#catalog-availability-during-the-public-testnet)
- [Performance and load checks](#performance-and-load-checks)

## Artwork storage and retention

Uploads are decoded as still PNG, JPEG, or WebP images before storage. The input
limit is 4 MiB (4,194,304 bytes), 40 megapixels, and 8,192 pixels per side. Animation is rejected.
Orientation is applied and identifying EXIF/GPS/XMP/IPTC metadata is stripped.
PNG/WebP output is lossless; JPEG is re-encoded at quality 100 with no chroma
subsampling. JPEG encoding is still lossy, and a processed file over 4 MiB is
rejected with a request to reduce dimensions.
The original server metadata screening report is retained without raw metadata
values, so sanitization cannot clear an authorship-review flag. Existing database
images are also sanitized when served; malformed legacy images return an error
instead of publishing their original bytes. Legacy reads retain their bounded
5 MiB budget. Vercel refuses responses larger than 4,500,000 bytes; review and
re-export those pilot images before moving them to Vercel. No records are deleted
by this limit change. See [deployment setup](TESTNET-DEPLOYMENT.md).
Purge existing CDN upload caches when deploying this change; previously cached
original downloads cannot be replaced by changing origin behavior alone.

Accounts retain the existing hourly upload limits and have a 500 MB total artwork
allowance. Check storage capacity and alert on growth before public testing. This
per-account allowance does not replace a host/provider capacity alert.

### Private Supabase storage

For the hosted pilot, create a **private** Supabase Storage bucket, restrict its
file size to 4 MiB and allowed MIME types to image/png, image/jpeg, image/webp, and
set these server-only variables:

```dotenv
ARTIQ_UPLOAD_STORAGE=supabase
SUPABASE_URL=https://YOUR_PROJECT.supabase.co
SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVER_ONLY_SERVICE_ROLE_KEY
ARTIQ_SUPABASE_STORAGE_BUCKET=artiq-uploads
```

Never prefix the service role key with `NEXT_PUBLIC_`, expose it in a browser,
or make the bucket public. The application verifies that the upload bucket is
private. Uploads still use `/api/uploads`; private images require the existing
owner/reviewer session, and images become public through that API only after
publication. No bucket URL, object key, or service credential is sent to clients.
Privy remains the sign-in provider.

New sanitized image bytes are stored in the bucket; the database retains the
ownership record, screening report, byte count and private storage key. Existing
database-backed images continue to work. `ARTIQ_UPLOAD_STORAGE=database` is the
local default, and changing it does not migrate existing images. Keep Supabase
credentials configured while any existing record references that bucket.

Take separate backups of **both** Postgres and the storage objects; a database
backup does not contain object bytes. Test a restore with owner-only and published
images. Configure provider storage/egress alerts and record how the private bucket
is restored. Supabase setup and an actual hosted upload/download test must be
completed before considering this integration operational.

### Bounded maintenance

Run a read-only preview first:

```sh
node --import tsx scripts/maintain-data.ts
```

The preview lists counts and total bytes, never email addresses, session hashes,
object keys, or image contents. Each batch considers at most 5,000 old uploads,
selects at most 100 orphan uploads, and selects at most 100 records from each
expired-session/challenge table. Run repeated batches if necessary. Referenced
images are retained, including pending/rejected applications, series images,
published work, and unpublished auction drafts.

Expired credentials are eligible only seven days **after expiry**. They can be
cleaned on a daily schedule without pausing normal writes:

```sh
node --import tsx scripts/maintain-data.ts --sessions-only --apply
```

Unreferenced uploads are eligible seven days after upload. Before deleting them,
take a database and object backup, stop **all** content writers, inspect a fresh
preview, then acknowledge the maintenance window explicitly:

```sh
node --import tsx scripts/maintain-data.ts --apply --writes-paused
```

Stopping writers prevents a new submission from attaching an old upload between
the reference check and deletion. `--writes-paused` is an operator acknowledgement,
not a command that pauses the app. Without it, orphan deletion is refused. Resume
the app after maintenance and verify a private and public image. The script never
removes users, applications, published work, orders, or delivery addresses. Set a
separate documented retention/support process for those personal records.

If an object upload succeeds but saving the DB record fails, the API attempts to
remove that unattached object. Provider outages can prevent cleanup; inspect
bucket inventory against stored `storageKey` values after incidents before
removing provider-side objects. Never remove an object still referenced by a row.

References: [Supabase storage access control](https://supabase.com/docs/guides/storage/security/access-control),
[Sharp output metadata behavior](https://sharp.pixelplumbing.com/api-output/).

## Request protection and security metrics

Reviewer accounts can open `/admin/security` from the profile menu or review queue. The page shows origin requests, rate limited requests, capacity rejections, access-denied responses (401/403), and handler errors (5xx), grouped by fixed route names for the last 60 minute buckets. Refreshes run every 30 seconds. These are request counts, not a count of identified bots. CDN cache hits do not reach this monitor.

### How requests are protected

API handlers have per-client fixed-window quotas and per-process concurrency caps. Rejected requests receive HTTP 429, a Retry-After header, and private no-store responses. A busy route does not queue unlimited work. Concurrency slots remain held until the actual handler settles; a client disconnect does not falsely free a slot while provider/database work continues.

Validated accounts have additional quotas before expensive upload, screening, submission, watchlist, and chain-verification work. Account IDs or wallet addresses in request headers cannot choose the protected account; the existing server session/token verifier determines it. Privy login uses the cryptographically verified DID for its account quota. Requests remain subject to all existing authorization, signature, upload byte/count, review queue, and email-code checks.

Starting limits per minute (account quotas are independent for each fixed operation, so upload, review, and purchase activity do not consume each other’s budget):

| Work | Trusted client IP | Validated account | Concurrent work per process |
| --- | ---: | ---: | ---: |
| Reads | 600 | — | 128 |
| Session reads/logout | 1200 | — | 64 |
| Privy verification | 120 | 30 per verified DID | 24 |
| Wallet challenge/verification | 60 | — | 16 |
| Legacy email send | 30 | Existing persisted email quotas | 8 |
| Upload | 600 | 240, plus existing hourly storage quotas | 8 |
| Submission | 120 | 20, plus existing pending queue cap | 4 |
| Chain verification and collection mutations | 120 | 30 | 16 |
| Watchlist and review actions | 600 | 120 | 32 |
| Optional preview screening | 30 | — | 2 |

Validated accounts also have concurrency limits: two uploads, one submission/screening, two chain-verification operations, or four watchlist/review actions per fixed operation. A single account cannot occupy every expensive worker slot. Session reads/logout have a separate capacity budget from public reads.

Trusted IPs also have lower concurrency caps before reading bodies: eight Privy login requests, six wallet challenges, four uploads/chain checks, two submissions, or one preview screening per IP. This reserves process slots for other IPs when one source opens slow requests. Privy login JSON has a ten-second total body-read budget.

An ordinary 100-image collection upload stays within the upload budget. A fixed window can permit a burst on either side of its boundary; concurrency caps still apply. Tune these initial values against actual traffic and observed rejection rates. Client error responses from existing durable quota checks also contribute to rate-limit metrics when they return 429.

Body readers cap bytes before buffering, including missing Content-Length. They stop on a 15-second idle period or 60-second total read, with a 10-second total budget for legacy authentication JSON. The item status endpoint also uses bounded JSON parsing.

### Trusted ingress

For Render, use `ARTIQ_TRUSTED_PROXY=render-cloudflare`,
`ARTIQ_ORIGIN_VERIFY_SECRET`, and `npm run start:render`. The Node server checks
the origin secret, canonical Host and custom Cloudflare-stamped client IP before
Next handles any route. API and cron handlers repeat this check. Standard
forwarding headers cannot select the rate-limit identity in this mode. See the
exact [Cloudflare configuration](RENDER-DEPLOYMENT.md#cloudflare-configuration).
The `cloudflare` mode below alone does not secure a Render origin.

`ARTIQ_TRUSTED_PROXY=cloudflare` uses only CF-Connecting-IP. `vercel` uses only X-Vercel-Forwarded-For. Otherwise only the platform-provided request IP is eligible. Invalid IPs and multi-value headers are rejected as identifiers. IPv6 spellings and IPv4-mapped addresses are normalized. Arbitrary X-Forwarded-For headers are ignored.

Only enable a proxy mode when direct access to the origin is restricted to that trusted proxy. The shared preview command binds `127.0.0.1` and selects Cloudflare mode automatically for a trycloudflare.com host. An internet-accessible origin with a spoofable trusted header would let attackers evade IP limits.

When no trustworthy IP is available, unidentified requests share a bounded quota and concurrency budget. Changing arbitrary headers cannot disable protection or create fresh identities. Configure and verify trusted ingress so unrelated visitors receive independent IP budgets.

### One instance and multiple instances

With no shared store, quotas and metrics are bounded, in-memory, per-process state. They reset on restart. The local limiter isolates IP and account budgets for each fixed work policy, keeping at most 5,000 buckets per policy/identity class. Public browsing churn cannot fill login/account quota storage. It prunes expired quotas without evicting live ones and bounds metrics to 60 minute buckets with fixed labels. If its key capacity is reached, requests creating new buckets receive a short 429 until expired slots are reclaimed.

For shared quotas and metrics, configure an HTTPS Redis-compatible REST endpoint using `ARTIQ_SECURITY_REDIS_URL`, `ARTIQ_SECURITY_REDIS_TOKEN`, and the same random `ARTIQ_RATE_LIMIT_SECRET` (at least 32 characters) on every app instance. The endpoint must support Redis EVAL. Rate increments and expirations use an atomic Lua operation. Rate keys include a window ID; aggregate metric hashes expire after two hours. Use a dedicated Redis database/namespace and a geographically nearby service. Quota checks add REST calls when configured; measure their latency before rollout. Shared metrics flush as bounded aggregate batches at most once per second with only one flush in flight; successful responses and capacity rejections never wait for metric storage.

Keys contain HMAC digests, not raw IPs, user IDs, email addresses, tokens, cookies, or wallet addresses. Metrics contain only aggregate counts and fixed route names. No client identity list is exposed. Secrets stay server-side.

A shared-store request has a 300ms deadline. A store failure opens a 15-second circuit breaker and falls back to the warm bounded process limiter, preserving login availability. The dashboard marks this fallback as degraded and shows instance scope. Fallback counters cannot be retroactively combined across instances; shared metrics may undercount during outages, instance shutdown, or serverless suspension. The in-process batch timer is best effort; use a durable telemetry pipeline if lossless monitoring is required. Healthy shared quotas remain authoritative when a local fallback pool is full. Redis-backed quotas are shared; concurrency caps are deliberately per process. In-flight handlers appear in metrics after they finish, so do not interpret the dashboard as real-time concurrency telemetry.

This layer controls application-level request abuse. Put CDN/WAF connection and volumetric protections in front of the origin for distributed floods; application quotas do not establish million-user capacity or guarantee that every automated request can be identified.

### Verification

`npm run test:app` includes quota isolation/expiry, early rejection, spoofed headers, IPv6 normalization, concurrency cleanup, bulk-upload budgets, Redis responses/outages, slow bodies, and reviewer-only metric access. Use a dedicated staging deployment for traffic tests; `test/load/public-api.js` can help check that ordinary reads continue to succeed. The reusable local HTTP and unidentified-client smoke checks live in `test/security/smoke/`. Run the HTTP check only against a disposable loopback app, as stated in its header.

Internal pages under `/admin` and `/settings/protocol` also verify the current reviewer email permission on the server and return 404 to other accounts. Reviewer-only navigation uses the same server-verified session role and stays hidden while authentication is pending. Creator-owned collection controls remain separate.

## Catalog availability during the public Testnet

Collection mint counts and art-sale availability come from Arc Testnet contract
state. A client cannot set counts or reopen a deployed collection or checkout
listing through the manual status API. Scheduled NFT badges open from the
verified deployment's saved opening time, without starting RPC calls on public
catalog requests.

After an in-app mint, `POST /api/items/[id]/sync` verifies the signed-in wallet's
successful receipt, target contract and matching mint event before refreshing
catalog counts. The same endpoint accepts verified art-purchase receipts, so a
purchase can be marked sold independently of saving delivery details. Failed
catalog synchronization never requires a second payment.

Run the server-side maintenance command **once a minute** on the deployed host
to recover missed requests, pick up transactions made outside the app, and mark
sold-out collections or purchased/cancelled art listings:

```sh
npm run catalog:sync
```

The command loads the server environment, processes at most 250 managed items by
default, and uses two workers. Each RPC request has a five-second timeout without
automatic retries. Concurrent in-process synchronization is capped at four, and
matching reads share a bounded 30-second cache. Invalid provenance, wrong chain,
or unavailable providers leave the existing catalog state unchanged.
The command stops starting work after 45 seconds and returns a continuation
cursor; already-started requests finish within their bounded request timeouts.

For more than 250 deployed items, increase the bounded run to at most 1,000:

```sh
npm run catalog:sync -- --limit 1000
```

If the output has a non-null `nextCursor`, schedule the next page using
`--cursor ITEM_ID` and retain that cursor in the scheduler, wrapping to the start
when it becomes null. A nonzero exit code means some verification failed or
another page remains; alert/retry rather than treating the catalog as current.
If `incomplete` is true with a null cursor, the time budget expired before any
items were checked; retry from the beginning.
Do not run multiple overlapping scheduled jobs. Hosted deployments can use
`GET /api/cron/catalog` with `Authorization: Bearer <CRON_SECRET>` and cursor-aware
continuation; see the [deployment schedule](TESTNET-DEPLOYMENT.md#5-enable-and-monitor-scheduled-jobs). Unsigned calls are rejected.

The maintenance command uses only catalog addresses previously attached through
server receipt verification and their pinned original factory/art market. It
also checks the collection's factory registration and registry, or an art
listing's seller, item key and exact price. Old unverified imports are excluded.
It never copies a client-provided count, sold flag, wallet, RPC URL, or contract
address into the catalog. NFT counts cannot move backwards, and a stale unsold
snapshot cannot reopen an already purchased artwork.

The cron is part of the release setup. Local tests establish synchronization
behavior; configure and monitor the job on the final host before inviting public
testers.

## Performance and load checks

Catalog requests default to 48 items and cap at 100, with timestamp/ID keyset
pagination. Clients show one page, cancel obsolete requests and expire unused
query pages. Public catalog responses allow 15-second shared caching;
discovery and leaderboard caches last 30–60 seconds. Transaction endpoints
remain authoritative when public counts lag.

The landing page defers wallet services until app entry or explicit sign-in.
Raleway is bundled locally; its license stays in `app/fonts/OFL.txt`. Production
previews avoid development route compilation; see [local setup](../README.md#local-setup).

For larger traffic, measure pool utilization, API latency/error rates, RPC
quotas, storage growth, provider failures and cache behavior. Managed PostgreSQL,
private object storage and shared Redis support the hosted deployment but do
not establish a measured traffic capacity. Jobs that exceed request budgets
need durable queues; large rankings need precomputed aggregates. Catalog search
and filters currently operate on the visible page.

Install k6 separately and run against a dedicated staging environment:

```sh
k6 run -e BASE_URL=https://your-staging-host test/load/public-api.js
```

The default smoke load ramps to 100 virtual users with a 1% error budget and
p95 latency below one second. Seed realistic staging data, measure cold/warm
caches, and test bursts, authenticated writes, uploads and provider outages
before making capacity claims. This is a test configuration, not a recorded result.
