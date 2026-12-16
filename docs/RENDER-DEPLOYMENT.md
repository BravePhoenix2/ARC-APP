# Render Free behind Cloudflare

This prepares Arc Testnet at **https://articmarketplace.xyz**, using one free
Render Node.js web service, Cloudflare Free, Supabase Free and a Workers Free
scheduler. No services, DNS records, secrets, migrations or jobs are deployed by
these files. All infrastructure must remain on its free plan and within quotas.

## Origin authentication and client IPs

Verified against the current provider documentation on **December 14, 2026**:

- [Render's proxy guidance](https://render.com/articles/host-pocketbase-on-render)
  recommends `CF-Connecting-IP` for public requests through its Cloudflare edge,
  warns that private-network callers can forge that header, and warns against
  trusting the leftmost `X-Forwarded-For` entry. This does not authenticate our zone.
- [Cloudflare's header guidance](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
  requires authenticating the origin connection before trusting visitor-IP
  headers. Other customers also use Cloudflare IP ranges; Worker subrequests
  can alter standard visitor-IP behavior.

Artic therefore ignores Render's standard IP/forwarding chain in the new
`render-cloudflare` mode. Our Cloudflare zone must **SET** two custom headers:
one secret and one IP derived from `ip.src`. A Node HTTP server verifies the
secret using constant-time comparison, checks the canonical Host and validates
a single IP before invoking Next.js. It rejects duplicate security headers.
Then it replaces forwarded host/protocol/port/IP metadata and removes internal
middleware/invocation headers. Pages, public assets, APIs, cron and health routes
all pass this gate; there is no public HTTP health exception or WebSocket path.

API rate-limit wrappers and cron authentication also check the origin proof.
Existing Redis quotas, HMAC keys and bounded outage fallback remain intact.
An accidental ordinary `next start` on Render refuses startup. Local `next dev`,
local preview, Vercel and existing restricted Cloudflare previews keep their
existing behavior when the Render mode is absent.

The shared header credential protects application access over TLS. It is not
mTLS, a network firewall or replay protection after a secret leak. Rotate it by
updating Render and the Cloudflare rule together; mismatches deny traffic.

## Render configuration

[`render.yaml`](../render.yaml) is a reviewable free-service Blueprint with
automatic redeploys disabled. It creates no database or paid cron service.
For a later authorized deployment, use these equivalent dashboard settings:

| Setting | Value |
| --- | --- |
| Service type | Web Service, Node runtime, **Free** instance |
| Root directory | Repository root |
| Node | `24.x`, already required by `package.json` |
| Build | `npm ci --include=dev && npm run build:render` |
| Start | `npm run start:render` |
| Health Check Path | **Leave empty**; keep the default TCP probe |
| Custom domain | `articmarketplace.xyz` |
| Auto-deploy | Off until release approval |

Render supplies `RENDER=true` and `PORT`; the server binds `0.0.0.0:$PORT`.
Node 24 runs the small server-side TypeScript modules directly. See
[Render Node versions](https://render.com/docs/node-version),
[port binding](https://render.com/docs/web-services#port-binding) and
[TCP health checks](https://render.com/docs/health-checks).

Builds and the server entrypoint validate configuration; builds generate Prisma
Client. Startup also rejects local HTTP-cookie/preview overrides. These commands do not run schema
migrations, seed data, import the local database or send blockchain transactions.
Prepare and verify the managed database separately using the migration section
of the [database deployment guide](TESTNET-DEPLOYMENT.md#3-migrate-before-deploying).
Never use `db:setup`, `db:push` or the local SQLite file on the hosted service.

## Exact environment settings

Keep `.env.local` for the local app. Use the ignored `.env.testnet.local` for
administrative hosted commands, and copy its intended values into Render's
private environment settings. The checked-in `.env.example` stays credential-free.

| Variable | Required Render value |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | `https://articmarketplace.xyz` |
| `ARTIQ_APP_ORIGIN` | `https://articmarketplace.xyz` |
| `ARTIQ_TRUSTED_PROXY` | **`render-cloudflare`** |
| `ARTIQ_ORIGIN_VERIFY_SECRET` | **New:** independent random 32-byte secret, encoded as exactly 64 lowercase hex characters |
| `CRON_SECRET` | Separate random secret, at least 32 characters; use a different 64-character hex value |
| `DATABASE_URL` | Verified-TLS Supabase pooled PostgreSQL runtime URL |
| `DIRECT_URL` | Verified-TLS direct/session migration URL |
| `ARTIQ_DATABASE_POOL_SIZE` | `5` initially |
| `ARTIQ_UPLOAD_STORAGE` | `supabase` |
| `SUPABASE_URL` | Your matching project's HTTPS URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only key; rotate any previously committed copy before launch |
| `ARTIQ_SUPABASE_STORAGE_BUCKET` | `artiq-uploads`, private; PNG/JPEG/WebP and 4 MiB limit |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Existing Privy public app ID |
| `NEXT_PUBLIC_PRIVY_CLIENT_ID` | Matching client ID only if your Privy app uses clients |
| `ARTIQ_ADMIN_EMAILS` | Verified reviewer email list |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | Actual public support address |
| `NEXT_PUBLIC_ARC_CHAIN_ID` | `5042002` |
| `NEXT_PUBLIC_ARC_RPC_URL` | `https://rpc.testnet.arc.io` |
| `NEXT_PUBLIC_ARC_BLOCK_EXPLORER_URL` | `https://explorer.testnet.arc.io` |
| `NEXT_PUBLIC_ENABLE_TESTNET` | `true` |
| `ARTIQ_AI_PIXEL_SCREENING` | `true` |
| `SIGHTENGINE_API_USER`, `SIGHTENGINE_API_SECRET` | Existing working server-only screening credentials |

Copy the existing verified contract addresses, fee wallet/defaults and previous
auction-house addresses from the intended release configuration unchanged. The
Blueprint prompts for the core addresses; add retained legacy houses and any
other existing overrides in the dashboard. No contract replacement is needed.

Generate the origin and cron secrets independently with `openssl rand -hex 32`
on your own machine. Never prefix them with `NEXT_PUBLIC_`, commit their values,
put them in URLs, send them to a browser or log request headers. The scheduler
receives only `CRON_SECRET`; it does not receive the origin secret.

Redis remains optional for one free Render instance. To use the existing shared
limiter, set **all three** of `ARTIQ_SECURITY_REDIS_URL` (HTTPS REST),
`ARTIQ_SECURITY_REDIS_TOKEN`, and `ARTIQ_RATE_LIMIT_SECRET` (separate random secret,
at least 32 characters). Use an actual **Upstash Free** database, not a paid
pay-as-you-go database. Its current [free allowance](https://upstash.com/pricing/redis)
is 500,000 commands/month; Lua commands and metric reads consume that budget.
If not using Redis, leave all three unset. Local quotas then reset on service
restart and cannot be shared across instances. Render Key Value's native Redis
TCP endpoint is not interchangeable with this app's HTTPS REST adapter.

Remove `VERCEL`, `ARTIQ_LOCAL_HTTP_ORIGIN`, `ARTIQ_LOCAL_PREVIEW`,
`ARTIQ_PREVIEW_ORIGIN`, `ARTIQ_LOCAL_BUILD`, and `ARTIQ_SHARED_BUILD` overrides
from the hosted environment. `ARTIQ_RENDER_ORIGIN_GUARD` is an internal startup
marker; the start script sets it. Do not configure it to bypass the start check.

## Cloudflare configuration

1. Add the custom domain in Render. In Cloudflare DNS, set the apex `@` CNAME to
   the exact assigned `<service>.onrender.com` hostname. Preserve unrelated DNS
   records. Complete Render's domain/certificate verification, then make this
   record **Proxied (orange cloud)**. See [Render's Cloudflare DNS procedure](https://render.com/docs/configure-cloudflare-dns).
2. Set SSL/TLS to **Full (strict)** after Render has a valid certificate for
   the custom hostname; enable **Always Use HTTPS**. Do not use Flexible TLS.
   [Certificate requirements](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/).
3. Create a **Request Header Transform Rule**, matching:

   ```text
   http.host eq "articmarketplace.xyz"
   ```

   | Operation | Header | Value |
   | --- | --- | --- |
   | Set static | `X-Artic-Origin-Verify` | Same private `ARTIQ_ORIGIN_VERIFY_SECRET` value as Render |
   | Set dynamic | `X-Artic-Client-IP` | `to_string(ip.src)` |

   Use **Set**, which overwrites client-supplied values, for both headers. Apply
   to every path and method, including `/api/cron/*`, assets and health. Ensure
   later rules do not replace/remove them. No browser needs either header.
   Free supports these [Transform Rules](https://developers.cloudflare.com/rules/transform/)
   and the [IP field/expression](https://developers.cloudflare.com/rules/transform/request-header-modification/reference/fields-functions/).
4. Keep caching restricted to public immutable assets. Create a Cache Rule with
   **Bypass cache** for:

   ```text
   http.host eq "articmarketplace.xyz" and
   not starts_with(http.request.uri.path, "/_next/static/") and
   not starts_with(http.request.uri.path, "/brand/")
   ```

   Remove any conflicting Cache Everything rule. In particular, private APIs,
   uploaded-image APIs, HTML, RSC and cron responses must never share an edge cache.
5. Only the apex Host is accepted by the app. If enabling `www`, redirect it at
   Cloudflare to the apex before origin access, preserving path and query.
   Do not route app requests to Render using a host-header override.
6. Keep WAF checks active for ordinary traffic. Your custom challenge rules must
   allow authenticated scheduler requests to the two cron paths. If Free **Bot
   Fight Mode** challenges the Worker, disable that feature or use another free
   compatible setup; Free Bot Fight Mode cannot be exempted with a Skip rule.
   [Documented limitation](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/).

Keep the origin secret only in the Render private setting and this zone's rule.
Never use the same secret in a rule covering another host/origin. An attacker
using another Cloudflare account cannot manufacture this zone's secret.

## Free authenticated scheduler

[`workers/scheduler/`](../workers/scheduler) contains a Worker with only a
`scheduled` handler, no HTTP trigger, and disabled `workers.dev`/preview URLs.
It uses two [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/):

| Schedule (UTC) | Job |
| --- | --- |
| `*/5 * * * *` | Catalog reconciliation, at most 250 managed items per invocation |
| `0 3 * * *` | Expired credential cleanup, daily at 04:00 Africa/Lagos |

For a later approved setup, select **Workers Free**, create one free Workers KV
namespace, and replace `REPLACE_WITH_FREE_KV_NAMESPACE_ID` in `wrangler.jsonc`.
Bind it as **`SCHEDULER_STATE`**. Set **`APP_ORIGIN=https://articmarketplace.xyz`**
(already in the config) and add **`CRON_SECRET` as a Worker secret**, matching
Render. Keep the two schedules exactly as configured and deploy only one scheduler.
No account token, origin verification secret, database URL or storage key belongs
in this Worker. These account configuration steps have not been performed.

Requests go through the public Cloudflare domain with exact bearer authorization.
Redirects are refused. The 120-second HTTP deadline permits a usual cold start
plus the API's bounded job time. The Worker accepts only bounded JSON, validates
results and stores a continuation cursor in KV. Failures retain the previous
cursor and retry on the next tick. Completed catalogs reset the cursor. It logs
only aggregate counts and fixed error codes, never provider errors or credentials.

This makes 289 scheduled invocations/day, at most 288 KV cursor writes/day,
and one fetch per invocation. This fits the current [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/)
and [KV Free](https://developers.cloudflare.com/kv/platform/pricing/) allowances.
Other Workers/KV traffic shares account quotas. KV is eventually consistent, not
a distributed mutex; a delayed/duplicate tick may repeat an idempotent job. There
is no exact-once or precisely timed execution guarantee. Monitor Worker failures,
backlog and provider quotas. Never run the actual maintenance endpoint as a test
against retained data; it intentionally removes eligible expired credentials.

Five-minute polling is deliberate for this free setup. In-app transactions
already request immediate reconciliation; external activity can lag until the
scheduler catches up. This is functional catalog work, not a keep-alive service.

## Authentication without Gmail

`lib/privyAuth.ts` verifies Privy JWTs/JWKS and linked identities independently
of `lib/sendEmail.ts`. With a Privy app ID, legacy email-code creation and
verification return `USE_PRIVY_LOGIN` before invoking SMTP. Privy handles current
email-code delivery. Existing legacy sessions remain readable for migration.

Leave `GMAIL_SMTP_USER`, `GMAIL_SMTP_APP_PASSWORD`, and
`ARTIQ_EMAIL_CODE_SECRET` unset on Render. Free Render blocks SMTP ports
25/465/587. Configure Privy's allowed origin as `https://articmarketplace.xyz`,
enable email/Ethereum login and identity tokens, and verify both email and wallet
flows later on the final host. SMTP is not a Render launch dependency.

## Free-tier limits and acceptance

Free Render cannot restrict web-service ingress to Cloudflare IP ranges;
[service IP allowlists require Scale/Enterprise](https://render.com/docs/inbound-ip-rules).
The guard blocks unauthorized application access, but a direct request can still
reach Render, wake an idle instance or consume platform/network resources before
rejection. Free cannot provide network isolation, guaranteed uptime, guaranteed
cold-start latency or volumetric origin protection. A leaked shared secret needs
rotation; it is not made safe by hiding the `onrender.com` URL.

[Render Free](https://render.com/docs/free) can sleep after 15 idle minutes,
take about a minute to wake, restart, lose local files, or suspend for usage/high
outbound traffic. Its 750 monthly instance hours are shared. Keep one free
service, no persistent disk, no Render cron/background service, no payment method
for automatic bandwidth overage, and free-only dependencies. Exhausted quotas
must result in paused features/services rather than paid upgrades. Supabase,
Privy, Sightengine, Redis and Cloudflare each have independent free limits.
Existing domain purchase/renewal is separate. **$0 is the planned hosting cost
within free quotas, not a promise of unlimited capacity or uninterrupted service.**

Before deployment approval:

- Run security/application tests, TypeScript and `npm run build:render` with
  the final environment. Public variables require a rebuild when changed.
- Verify private storage, migrated data and restore procedures separately.
- After an authorized deployment, confirm direct origin requests to pages,
  assets, health and cron fail even with forged forwarding headers or a cron
  bearer; confirm valid Cloudflare requests and authenticated jobs succeed.
- Compare trusted-IP behavior from two real networks without logging the secret.
  Verify both custom headers survive Render's edge; missing/changed headers must
  fail closed. Do not infer successful hosted configuration from local tests.
- Verify cache bypass, reviewer restrictions, email/wallet login and scheduler
  cursor recovery. Revisit unrelated dependency advisories and legacy metadata
  requirements in the existing release checklist before inviting public testers.

## Security remediation follow-up (16 December 2026)

See [the remediation report](SECURITY-REMEDIATION.md) for the final evidence and
remaining external setup. Both ignored hosted environment files now have matching
origin proof and independently generated cron credentials. Their actual values
must be copied privately into Render, the Cloudflare request-header rule, and
the Worker secret store as appropriate; this local work did not configure them
on any hosted platform. Never paste credentials into documentation or CLI args.

PostgreSQL URLs must include `sslmode=verify-full&sslaccept=strict`. The bundled
public Supabase CA is selected automatically. No extra CA environment variable is
needed for the current Supabase hosts; `ARTIQ_DATABASE_CA_FILE` optionally selects
a different trusted file. Both runtime and direct/session connections use verified
TLS. Native Prisma migrations retain strict verification and are a separate
acceptance check: they currently fail P1011 on the audit Mac. Do not disable TLS.
All four current migrations were already applied with matching checksums.

The initial audit found `ssl=false` on the provider's pooler-to-Postgres hop.
The owner has since enabled SSL enforcement. The certificate follow-up now
verifies TLS 1.3 on both the client and provider-internal hops through transaction
and session poolers. No hosted setting was changed by the agent. Keep the
account on its existing free plan; no paid upgrade is authorized.

Run read-only checks locally with:

```sh
node --env-file=.env.render.local scripts/check-hosted-security.mjs
```

The checker performs metadata SELECTs, a Redis PING and Storage metadata GETs. It
returns failure when externally required backend TLS or model permissions are
unsafe; it never applies migrations or changes bucket/database settings.

The Render build now includes `npm run security:client`. It fails if known
server credentials or service-role key formats enter generated browser assets.
Pages use a fresh CSP nonce and dynamic rendering; HTML/RSC must remain uncached.
The policy permits wallet WASM, blocks production general eval and arbitrary inline
scripts, and preserves development HMR. Keep the existing Cloudflare cache-bypass
rule. Full account/real-wallet login acceptance on the permanent hostname is
still required after the owner configures Privy's allowed origins.

For the free scheduler, create a real KV namespace in the owner's Cloudflare
account and replace `REPLACE_WITH_FREE_KV_NAMESPACE_ID` in the Wrangler config.
Do not invent an ID. Set its `CRON_SECRET` privately to the matching local/Render
value (for example, use Wrangler's interactive secret prompt). Keep public
workers.dev/preview URLs disabled. Provisioning and deployment were not performed.
The origin verification secret belongs only to Render and the Cloudflare header
transform, not the scheduler. Validate authorized jobs later; this remediation
did not run catalog/maintenance writes against the hosted database.

The owner has configured the bucket. The final read-only metadata check confirms
`file_size_limit=4194304`, `public=false`, and exactly `image/png`, `image/jpeg`
and `image/webp`. No direct-access storage policies exist. The application also
enforces 4 MiB before processing and at the storage boundary.

TLS follow-up: the owner has enabled Supabase SSL enforcement. Read-only checks
now verify TLS 1.3 on client and provider-internal hops through both poolers.
The official downloaded CA matches the bundled CA. The remaining native Prisma
issue is macOS rejection of the provider server leaf's lifetime/EKU profile;
see the detailed [TLS follow-up](SECURITY-REMEDIATION.md#official-certificate-and-tls-follow-up).
No verification bypass was used, and no migrations were applied.


## Native Prisma verification on Linux before release

Node PostgreSQL connectivity and encrypted backend hops have passed. These do
not verify the separate Prisma native migration engine. On the audit Mac, the
provider pooler leaf fails native lifetime/EKU policy (P1011). The official root
CA is already bundled and correct. Linux native-engine acceptance remains
unverified; do not assume it will succeed.

Use a Linux environment matching Render's Node 24/OpenSSL runtime, retaining the
locked dependency versions and bundled CA. Install dependencies on Linux rather
than copying macOS native binaries. Keep the private hosted environment file
outside version control; do not enable debug logging or weaken TLS settings.
`DIRECT_URL` must remain the session pooler on 5432, with the runtime on 6543.
With the private file securely available in that environment, run only:

```sh
npm ci --include=dev
node --env-file=.env.render.local node_modules/prisma/build/index.js migrate status
node --env-file=.env.render.local scripts/check-hosted-security.mjs
```

Acceptance requires `migrate status` exit 0, all four existing migrations applied,
strict certificate verification, and the hosted checker passing. No migration
apply/deploy/resolve, schema push, seed or reset belongs in this verification.
`prisma.config.ts` maps the strict migration URL to `sslmode=require`,
`sslaccept=strict` and the explicit public `sslcert`; the Node client separately
requires CA and hostname verification. A TLS failure blocks migration operations
until the provider chain/native runtime issue is resolved. Never use invalid
certificate acceptance, `NODE_TLS_REJECT_UNAUTHORIZED=0` or trust exceptions.

This verification can run on an existing local Linux host/container without a
paid service. No Linux result or live Render configuration is claimed by the
local macOS checks. See the [final preflight report](SECURITY-REMEDIATION.md#final-pre-deployment-verification-16-december-2026).
