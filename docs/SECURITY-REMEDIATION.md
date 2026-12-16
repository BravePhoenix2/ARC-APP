# Artic security remediation — 16 December 2026

**Repository decision: READY for a reviewed commit and push. Public deployment remains conditional on the external platform configuration and Linux native Prisma verification below.** The production dependency audit is clean and local application protections pass. Native Prisma migration TLS remains blocked on the audit Mac; verification has not been disabled. No deployment, push, contract change, or hosted data/permission/storage-setting change was performed.

**TLS follow-up, 16 December 2026:** the owner enabled Supabase SSL enforcement. Strict Node connections to transaction port 6543 and session port 5432 now verify the official CA and hostname, with TLS 1.3 on both client and pooler-to-database hops. The downloaded `prod-ca-2021.crt` is byte-identical to the bundled CA. Prisma `migrate status` was attempted without applying migrations but remains blocked by native certificate validation. macOS's native verifier identifies the server leaf's 1,825-day lifetime and missing Server Authentication EKU as the causes; see the detailed follow-up below.

## Findings and resolution

| Previous finding | Implemented locally | Verified evidence | Remaining requirement |
| --- | --- | --- | --- |
| Legacy Supabase service-role exposure in Git | Existing replacement retained; no history rewrite | Old credential returns HTTP 401; new secret returns 200 for private bucket metadata | Historic revoked key remains in `.env.testnet.example` at `02189ce36d062ad0d385a661759397c34f415420`. Signing-key revocation remains owner-reported; review historic access logs separately. |
| Other credentials / private files | Broader `.env*` ignore rule, sanitized `.env.example` exception, private Wrangler variables ignored | Three private env files are ignored/untracked and mode 0600; only `.env.example` is tracked | Keep actual credentials out of the example file and Git. |
| Hosted env mismatch / missing origin proof | Both files now use `render-cloudflare` and the same generated 64-character lowercase hexadecimal origin secret | Format, equality, and distinction from cron/rate-limit secrets verified without displaying values | Copy the value privately into Render and Cloudflare's request-header transform. |
| Cron secret independence | Independently generated random 32-byte cron secret, matching in both files | Different from origin and rate-limit secrets; authentication/failure-recovery tests pass | Set the matching secret in Render and the Worker secret store. |
| PostgreSQL external TLS disabled / SELF_SIGNED_CERT_IN_CHAIN | Bundled the authentic public Supabase CA; explicit verified pg TLS; reject unsafe options; strict migration URL; release validation | Both runtime transaction pooler and direct/session endpoint connect with certificate-authorized TLS and read-only SELECTs | See native-engine and provider-internal hop findings below. No verification bypass is allowed. |
| Prisma migration TLS | Native URL uses `sslmode=require`, `sslaccept=strict`, `sslcert` with the trusted CA; preserves pooled runtime and separate migration URL | URL, CA existence, strict parameters and local SQLite generation/tests verified. All four hosted migration names/checksums already match | Native CLI read-only SELECT fails P1011 on this Mac. Retest the current provider CA/chain with a compatible native engine/target Linux before future migration work. Do not claim migration connectivity is verified or disable validation. |
| Database grants/RLS unverified | Added a reusable strictly read-only provider checker | All 20 application tables: RLS on, zero browser policies, no PUBLIC/anon/authenticated table or column privileges. Storage buckets/objects: RLS on, zero direct-access policies | Current postgres role has BYPASSRLS. A separate least-privilege application role is further external hardening; no grants were changed. |
| Provider-internal pooler TLS | Checker distinguishes both hops; owner subsequently enabled enforcement | Follow-up confirms TLS 1.3 on client and backend hops through both poolers | **RESOLVED / VERIFIED.** No hosted setting was changed by the agent. |
| 31 production dependency entries | Compatible framework/SDK patches, scoped patched leaf overrides, and removal of obsolete dependencies through upstream upgrades | Current `npm audit --omit=dev`: **0 vulnerabilities**. All current baseline entries assessed below | Development-only warnings remain; see their separate risk assessment. |
| Raw mint-access errors | Only explicitly authored validation errors are returned; unexpected failures return generic 503 | Real route regression injects a database failure containing a synthetic credential marker and verifies the marker is absent | None for the identified disclosure. |
| Similar API error disclosure | Typed validation in mint, delivery, auction and amount helpers; safe errors in order/auction endpoints; parser diagnostics sanitized in submissions | Full application/contract tests pass; expected validation feedback is retained | Continue using explicit validation classes for future endpoint changes. |
| Browser secret exposure | Release validation rejects private `NEXT_PUBLIC_` values; Render build scans public assets, browser JS and generated HTML/RSC | Final build's browser-secret check passes; negative tests catch Redis tokens, DB passwords and Supabase secret formats without echoing values | This detects configured secrets and key formats; no source scanner can prove safety against every encoding or future runtime flow. |
| Incomplete script CSP | Fresh request nonce, strict dynamic script policy, no production general eval/unsafe inline, wallet WASM allowed; theme script gets nonce | All 33 page scripts have matching nonces; live isolated Chrome hydrates React and blocks injected inline script. Origin proof is stripped from page middleware metadata | Pages now render dynamically. Keep HTML/RSC uncached. Full real-account wallet/login acceptance remains a later check on the permanent allowed hostname. |
| Artwork bucket size limit unset | Retained multipart/decode/output limits and added 4 MiB validation at the storage boundary for both providers; owner subsequently configured the bucket | Saved metadata now confirms `file_size_limit=4194304`, `public=false`, and exactly PNG/JPEG/WebP; boundary regression tests pass | **RESOLVED / VERIFIED.** No bucket setting or object was changed by the agent. |
| Trusted proxy / origin bypass | Existing all-path Node guard, constant-time proof, canonical Host, custom IP validation and forwarding-header cleanup preserved | Regression and built-app tests reject direct pages/assets/API/health/cron, spoofed IP lists, wrong hosts and ordinary `next start` | Actual Cloudflare-to-Render behavior requires post-configuration acceptance; nothing was deployed. |
| Redis limits / outage protection | Existing quotas, HMAC identities and bounded fallback preserved | Redis HTTPS authenticated PING succeeds; rate-limit regressions pass | Monitor free command quotas; no hosted quota counters were deliberately mutated by the connectivity check. |
| Scheduler incomplete | Authentication and bounded durable cursor recovery retained; namespace placeholder left intact | Scheduler tests cover auth, fixed origin, redirects, malformed/challenged responses, stalled cursors and maintenance isolation | Create a real free KV namespace, replace the placeholder, set the secret, and configure/deploy only when authorized. No ID was invented. |
| Gmail SMTP concern | Privy remains independent of Gmail SMTP; legacy email endpoints stay disabled when Privy is configured | Existing authentication regressions pass | Do not add Gmail SMTP as a Render launch dependency. |
| Render commands / local development | Node 24, guarded start and free service manifest retained; local SQLite supported | Build, guarded startup, schema checks, local-mode regressions pass | Actual Render/Cloudflare/Privy account settings are external. |
| Free-tier origin network exposure | Application proof blocks unauthenticated HTTP before Next.js | Direct-origin HTTP is rejected | Render Free cannot enforce a Cloudflare-only web-service IP allowlist. Direct traffic can still wake the service/exhaust quotas; no free uptime or unlimited-capacity guarantee. |

## PostgreSQL configuration and limits

The runtime always supplies `ssl.rejectUnauthorized=true`. SSL query parameters are removed before handing the URL to pg so its parser cannot overwrite the verified SSL object. Supabase pooler/direct hostnames automatically use `config/certificates/supabase-root-2021.crt`; other hosts use system roots or the optional `ARTIQ_DATABASE_CA_FILE`. CA validity and CA status are checked. Unsafe SSL modes and `NODE_TLS_REJECT_UNAUTHORIZED=0` fail closed.

Both private hosted URLs explicitly request `sslmode=verify-full&sslaccept=strict`; the runtime remains on transaction port 6543 and the migration connection on session port 5432. Prisma's native engine has a different URL interface: `prisma.config.ts` translates to require + strict + sslcert. The importer uses the same verified pg connection helper. Local SQLite does not use PostgreSQL TLS.

The public CA was downloaded over verified HTTPS from Supabase's published S3 location. Its SHA-256 fingerprint is pinned by the TLS regression test and documented beside the certificate. No system trust store was modified.

Native Prisma's read-only test returned **P1011: certificate not trusted**, despite the correct strict URL and readable CA. Process-scoped root trust and a cryptographically root-verified intermediate were investigated without disabling verification; neither resolved it. The tested workaround was not adopted. The follow-up native macOS verifier rejects the server leaf for excessive lifetime and missing Server Authentication EKU; the correct CA alone cannot repair the provider-managed leaf certificate. All four existing hosted migrations match the repository, so this release currently requires no schema migration. Future migration operations must wait for a verified native TLS connection. A read-only probe of the standard direct host also failed DNS resolution in this environment; no endpoint or credential was changed.

The initial provider-internal unencrypted hop was separate from the native-engine problem. The owner subsequently enabled SSL enforcement, and the follow-up verified TLS 1.3 on that hop through both poolers. This external TLS finding is resolved; the native macOS leaf-certificate policy rejection remains.

## Dependency investigation

The prior audit reported 31 affected production package entries. Refreshing the **original unchanged lockfile** against the advisory database on 16 December reports **33**; advisory metadata changed. The complete refreshed baseline is covered below. Parent-package findings inherit leaf advisories and are not separate demonstrated exploits.

Framework stays on Next 15 (15.5.29); Privy React Auth moves to 3.53.1, Privy wagmi to 4.0.20, wagmi to 3.7.12, and viem to 2.57.17. The obsolete WalletConnect 2.22.4 override was removed so the compatible SDK update can use 2.26.0. ws 8.x/7.x, cross-spawn 7.x, Effect 3.x and semver 7.x/6.x receive patched compatible versions. No force-audit fix or unreviewed Prisma/ethers/wagmi downgrade was used.

The remaining wallet Zod 3 dependency had no patched compatible 3.x release. Its actual call sites use a compatible subset of Zod 4. A **scoped** override affects only `@reown/appkit-wallet`; every exported frame schema was recorded against the previous implementation and compared against patched Zod 4.6.7: **81 accepted-output and rejection cases pass**. Malformed network, email and transaction messages are also rejected. Development Hardhat tooling keeps the 3.x API it requires. No marketplace, wallet or contract feature was removed to reduce the audit count.

| Original package entry | Baseline severity | Current production versions | Linux/application applicability and remediation | Result |
| --- | --- | --- | --- | --- |
| @coinbase/cdp-sdk | HIGH | 1.64.1 | Inherited advisory through abitype. No independent advisory on this parent. | RESOLVED |
| @prisma/config | HIGH | 7.10.1 | Inherited advisory through effect. No independent advisory on this parent. | RESOLVED |
| @privy-io/are-addresses-equal | HIGH | 0.0.18 | Inherited advisory through viem. No independent advisory on this parent. | RESOLVED |
| @privy-io/react-auth | HIGH | 3.53.1 | Inherited advisory through @privy-io/are-addresses-equal, @walletconnect/ethereum-provider, viem, x402. No independent advisory on this parent. | RESOLVED |
| @privy-io/wagmi | HIGH | 4.0.20 | Inherited advisory through viem. No independent advisory on this parent. | RESOLVED |
| @reown/appkit | HIGH | 1.8.19 | Inherited advisory through @reown/appkit-controllers, @reown/appkit-pay, @reown/appkit-scaffold-ui, @reown/appkit-ui, @reown/appkit-utils, @reown/appkit-wallet, @walletconnect/universal-provider, semver. No independent advisory on this parent. | RESOLVED |
| @reown/appkit-controllers | HIGH | 1.8.19 | Inherited advisory through @reown/appkit-wallet, @walletconnect/universal-provider. No independent advisory on this parent. | RESOLVED |
| @reown/appkit-pay | HIGH | 1.8.19 | Inherited advisory through @reown/appkit-controllers, @reown/appkit-ui, @reown/appkit-utils. No independent advisory on this parent. | RESOLVED |
| @reown/appkit-scaffold-ui | HIGH | 1.8.19 | Inherited advisory through @reown/appkit-controllers, @reown/appkit-ui, @reown/appkit-utils, @reown/appkit-wallet. No independent advisory on this parent. | RESOLVED |
| @reown/appkit-ui | HIGH | 1.8.19 | Inherited advisory through @reown/appkit-controllers, @reown/appkit-wallet. No independent advisory on this parent. | RESOLVED |
| @reown/appkit-utils | HIGH | 1.8.19 | Inherited advisory through @reown/appkit-controllers, @reown/appkit-wallet, @walletconnect/universal-provider. No independent advisory on this parent. | RESOLVED |
| @reown/appkit-wallet | HIGH | 1.8.19 | Inherited advisory through zod. No independent advisory on this parent. | RESOLVED |
| @solana/web3.js | MODERATE | No production installation | Inherited advisory through jayson. No independent advisory on this parent. | RESOLVED |
| @walletconnect/core | HIGH | 2.23.7, 2.26.0 | Inherited advisory through @walletconnect/utils. No independent advisory on this parent. | RESOLVED |
| @walletconnect/ethereum-provider | MODERATE | 2.26.0 | Inherited advisory through @reown/appkit. No independent advisory on this parent. | RESOLVED |
| @walletconnect/sign-client | HIGH | 2.23.7, 2.26.0 | Inherited advisory through @walletconnect/core, @walletconnect/utils. No independent advisory on this parent. | RESOLVED |
| @walletconnect/universal-provider | HIGH | 2.23.7, 2.26.0 | Inherited advisory through @walletconnect/sign-client, @walletconnect/utils. No independent advisory on this parent. | RESOLVED |
| @walletconnect/utils | HIGH | 2.23.7, 2.26.0 | Inherited advisory through viem. No independent advisory on this parent. | RESOLVED |
| abitype | HIGH | 1.2.3, 1.3.0 | Inherited advisory through zod. No independent advisory on this parent. | RESOLVED |
| cross-spawn | CRITICAL | 7.1.2 | Windows command/argument injection; not a Render Linux exploit. Patched anyway. | RESOLVED |
| effect | HIGH | 3.22.6 | Schema regex DoS; Prisma CLI/config dependency, not an application request validator. | RESOLVED |
| engine.io-client | HIGH | No production installation | Inherited advisory through ws. No independent advisory on this parent. | RESOLVED |
| ethers | HIGH | 6.17.0 | Inherited advisory through ws. No independent advisory on this parent. | RESOLVED |
| hono | MODERATE | No production installation | Optional connector server middleware issues; old production path removed by compatible upstream updates. | RESOLVED |
| jayson | MODERATE | No production installation | Inherited advisory through stream-json. No independent advisory on this parent. | RESOLVED |
| next | MODERATE | 15.5.29 | Image, edge-cookie and self-hosted response issues; framework patch applied. | RESOLVED |
| prisma | HIGH | 7.10.1 | Inherited advisory through @prisma/config. No independent advisory on this parent. | RESOLVED |
| semver | MODERATE | 7.8.6 | Range-parsing regex DoS; compatible 7.x and development 6.x patches applied. | RESOLVED |
| stream-json | MODERATE | No production installation | Parser DoS/prototype pollution; removed from the upgraded upstream dependency graph. | RESOLVED |
| viem | HIGH | 2.57.17 | Inherited advisory through abitype, ws. No independent advisory on this parent. | RESOLVED |
| ws | HIGH | 7.5.15, 8.23.2 | Automatic-pong memory DoS; all production 7.x/8.x copies patched. | RESOLVED |
| x402 | HIGH | No production installation | Inherited advisory through zod. No independent advisory on this parent. | RESOLVED |
| zod | HIGH | 4.6.7 | Collection validation memory DoS. Wallet frame now uses patched Zod 4 with compatibility coverage. | RESOLVED |

### Remaining development-only advisories

The full-tree audit reports **16 affected entries: 4 high and 12 moderate**, all outside the production dependency graph. It is not a clean full-tree audit.

- Zod 3 remains under Hardhat and its ethers/mocha plugins. The issue concerns memory use while validating oversized constrained collections. These tools process local trusted project/test configuration; they are not invoked by application HTTP handlers. Replacing their required validation API with Zod 4 would be an incompatible tool change. The patched wallet override is deliberately scoped away from these tools.
- Glob and minimatch advisories affect local lint/test/config filesystem traversal and pattern parsing, including cancellation, brace expansion and escaping. They propagate through ESLint, TypeScript ESLint packages, Mocha, rimraf and file/flat-cache. Their consumers require older major APIs; a blanket forced major override was not used. No public application route supplies attacker-controlled globs to these development tools.
- The compatible development semver 6 security backport was applied. These remaining issues should be tracked with upstream compatible tool upgrades. Do not run untrusted code/configuration with production credentials. Render's build installs dev dependencies, but its web entrypoint does not run the lint/test tools; physical presence is not treated as proof of a remotely reachable exploit.

## Test evidence

- Application/security suite: **523 passed, 0 failed**, including the added TLS, secret-scan, disclosure, storage-boundary, wallet-frame and CSP cases.
- Smart-contract suite: **70 passed**; local Hardhat only. Contract sources/ABIs unchanged.
- Lint: passed without ESLint warnings/errors. TypeScript: passed. Schema consistency and diff whitespace checks: passed.
- Production audit: **0 vulnerabilities**. Full-tree audit: the development-only findings above.
- Render production build: passed with the actual corrected private hosted environment and automatic browser-secret scan. No migration or deployment command runs in that build.
- Built-app checks: ordinary Next startup refused; direct root/assets/API/health/cron rejected; wrong host/spoofed IP list rejected; cron without its Bearer token rejected; valid edge pages/assets served; nonces fresh across requests; all 33 page scripts nonced; no origin credential or synthetic HttpOnly-cookie marker reflected in response metadata.
- Isolated Chrome: React hydration succeeds, authorized nonce script executes, injected inline script remains blocked, no uncaught JavaScript exception in that test. Test proxy blocked API forwarding and non-GETs; no live account/wallet transaction was attempted.
- Read-only providers: both pg endpoints certificate-authorized; 20 tables protected; four migration checksums match; Redis authenticated PING succeeds; bucket metadata private; replacement Supabase key succeeds; exposed legacy key returns 401. Backend-hop TLS was verified after the owner enabled enforcement; native migration TLS remains blocked on this Mac.
- Temporary browsers/servers stopped, local SQLite client restored after build verification, local retained database bytes and protected contract files unchanged.

## External configuration still required

1. **Supabase:** SSL enforcement is now enabled and `poolerBackendTls=true` was verified through both poolers. Resolve the provider leaf certificate's macOS lifetime/EKU compatibility and recheck native Prisma strict TLS before any future migration. The saved private bucket limit is now verified as exactly 4,194,304 bytes, with only PNG/JPEG/WebP and no direct browser storage policies; retain these settings. Consider a scoped backend database role and verify backups/restore independently. None of these hosted settings were changed here.
2. **Render Free:** use Node 24, build `npm ci --include=dev && npm run build:render`, start `npm run start:render`, default TCP health check, auto-deploy off during acceptance. Copy the corrected private environment values into Render. Keep the bundled CA file in the source. No additional CA env variable is needed for the current Supabase hostnames. Do not use `db:push`, seed/reset or an automatic migration during deployment.
3. **Cloudflare Free:** proxied canonical domain, valid Render custom-domain certificate, Full (strict), HTTPS redirect. On every request for `articmarketplace.xyz`, **SET** `X-Artic-Origin-Verify` to the matching private origin secret and **SET dynamically** `X-Artic-Client-IP` to `to_string(ip.src)`. Overwrite incoming values. Bypass cache outside `/_next/static/` and `/brand/`, especially HTML/RSC/API/uploads/cron. Do not challenge authenticated cron with an interactive browser check.
4. **Workers/KV Free:** create an actual namespace and copy its real ID into the existing Wrangler placeholder. Set `CRON_SECRET` in the Worker secret store to the matching Render/local value, using an interactive secret prompt rather than CLI arguments. Keep workers.dev/preview endpoints disabled. Catalog is every five minutes; maintenance is 03:00 UTC / 04:00 WAT daily. Validate authorized jobs only after separate authorization; this task did not run hosted catalog/maintenance writes.
5. **Privy:** configure/confirm `https://articmarketplace.xyz` as an allowed origin and complete real-account email/wallet/browser acceptance. Local schema and CSP tests do not certify the external account configuration or every wallet browser.

## Zero-cost boundaries

No paid service, hosted deployment or billing-plan change was introduced. Use one Render Free web service, Cloudflare Free, Workers/KV Free, Supabase Free and free Redis REST within quotas. Confirm real account plan/billing settings separately; no unconditional bill or uptime guarantee is made. If a required provider setting is unavailable on the existing free plan, stop and reassess rather than purchasing an upgrade.

Render Free does not provide the web-service network allowlist needed to exclude non-Cloudflare traffic before it reaches Render. Application proof rejects unauthorized HTTP, but cannot prevent all wakeups/resource exhaustion, replay after an origin-secret leak, cold starts or quota suspension. A free testnet launch must accept those availability limits.

## References

- [Supabase SSL enforcement and trust configuration](https://supabase.com/docs/guides/platform/ssl-enforcement)
- [Supabase pooler backend TLS distinction](https://supabase.com/kb/troubleshooting/pg_stat_ssl-shows-ssl-false-when-connecting-via-the-connection-pooler-59edc3)
- [Prisma native PostgreSQL TLS URL parser](https://github.com/prisma/prisma-engines/blob/main/quaint/src/connector/postgres/url.rs)
- [Next CSP nonces and dynamic rendering](https://nextjs.org/docs/app/guides/content-security-policy)
- [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
- [Semver advisory](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)
- [Render network allowlist availability](https://render.com/docs/inbound-ip-rules)

No credential values are included in this report.

## Official certificate and TLS follow-up

User-provided file: `/Users/mac1/Downloads/prod-ca-2021.crt`. It is a valid CA, expires on 26 April 2031, and is byte-for-byte identical to the repository's bundled public Supabase Root 2021 CA. Tests explicitly used the downloaded file; the portable identical bundled copy remains the application default. No certificate replacement or credential/environment-file change was necessary.

| Check | Result |
| --- | --- |
| Transaction pooler, port 6543 | **PASS:** certificate + hostname verified, TLS 1.3, READ ONLY transaction |
| Session pooler, port 5432 | **PASS:** certificate + hostname verified, TLS 1.3, READ ONLY transaction |
| Pooler-to-Postgres through transaction pooler | **PASS:** `pg_stat_ssl.ssl=true`, TLS 1.3 |
| Pooler-to-Postgres through session pooler | **PASS:** `pg_stat_ssl.ssl=true`, TLS 1.3 |
| `prisma migrate status` using session pooler | **BLOCKED:** exit 1, schema-engine error; no migrations applied |
| Separate native-engine READ ONLY SELECT | **BLOCKED:** confirms P1011, certificate not trusted |
| Independent Node migration metadata comparison | Four repository migrations match applied, completed, non-rolled-back records and checksums |

A password-free PostgreSQL STARTTLS inspection verified the presented certificate chain and hostname using the official CA. macOS native verification with the same explicit CA reports OSStatus **-67901**, `OtherTrustValidityPeriod` and `ServerAuthEKU`. The pooler server certificate is valid from 12 March 2025 to 11 March 2030 (**1,825 days**) and has no EKU extension. Apple's native TLS policy requires a server-authentication EKU and no more than 825 days for certificates issued after 1 July 2019. This explains why Node/OpenSSL CA-and-hostname verification can succeed while native Prisma on this Mac rejects the certificate.

The remaining TLS blocker is the provider-managed server leaf's compatibility with macOS native TLS, not a missing or different root CA. Obtain a compliant pooler certificate/chain from Supabase, or verify native Prisma with strict verification in the intended supported Linux environment before relying on it; Linux success has not been claimed or tested here. Do not use `accept_invalid_certs`, disable hostname/CA checks, or install a broad trust exception to suppress the errors.

No migrations were applied. Only metadata SELECTs and certificate handshakes were used. Database records, passwords, permissions, hosted settings and system/keychain trust settings were not changed. No GitHub push or deployment occurred.

[Apple's TLS certificate requirements](https://support.apple.com/en-us/103769).


## Final pre-deployment verification — 16 December 2026

**Ready to commit and push the reviewed repository changes. Public deployment
is still conditional on external platform configuration and strict Linux native
Prisma acceptance.** These are separate decisions; nothing was committed,
pushed, deployed or migrated by this verification.

| Check | Result | Evidence and scope |
| --- | --- | --- |
| Saved bucket size | **PASS** | Authenticated metadata GET returns `file_size_limit=4194304` exactly (4 MiB). |
| Bucket privacy and MIME types | **PASS** | `public=false`; exactly `image/png`, `image/jpeg`, `image/webp`. No extra MIME types. Storage objects/buckets retain RLS and zero direct-access policies. |
| Database connectivity/security | **PASS** | Strict CA/hostname verification on runtime transaction and migration session connections; runtime backend hop encrypted. Earlier TLS follow-up verified TLS 1.3 on both hops through both poolers. All 20 application tables retain RLS with no browser/public grants or policies. All four existing migration checksums match finished, non-rolled-back entries. SELECTs were performed inside read-only transactions. |
| Redis connectivity | **PASS** | Authenticated HTTPS REST PING returns HTTP 200 / PONG; no keys written. |
| Supabase storage connectivity | **PASS** | Replacement secret receives HTTP 200 for private bucket metadata. No object upload, deletion or configuration update performed. |
| Sightengine connectivity | **PASS** | Authenticated `genai` request returns HTTP 200 and a valid model response. Used one synthetic local image, no stored artwork; provider reported 5 operations against existing quota. No application records were changed. |
| Local Render environments | **PASS** | Both ignored hosted files validate; all 30 required Blueprint/Redis values are present and match. Contract address formats pass, origin/cron secrets have the required 64-character lowercase hexadecimal format, and origin/cron/rate-limit secrets are independent. Files have mode 600 and no forbidden local override is configured. This verifies local files, not the Render dashboard. |
| Private-file Git exclusions | **PASS** | `.env.local`, `.env.testnet.local` and `.env.render.local` are ignored and untracked. `.env*`/`.dev.vars*` probes pass; safe example templates remain eligible for Git. No private environment, database, credential or private-key file is tracked. |
| Active credential scan | **PASS** | No known current credentials in 420 eligible working files, staged content or 1,155 historical blobs across local refs. No server secret assigned to a public environment variable. Browser-secret scanner passes 265 built/public assets. These are credential-value and format checks, not a claim that every possible unknown credential can be recognized. |
| Historical exposure | **WARNING** | The known revoked legacy service-role key remains in history at `.env.testnet.example`, commit `02189ce36d062ad0d385a661759397c34f415420`. It still returns HTTP 401. Two other historical secret-format matches and the working-tree match are deliberate synthetic fixtures in `test/security/client-errors.test.ts`, not credentials. No history rewrite performed. |
| Pending Git changes | **PASS** | Reviewed documentation only: `docs/RENDER-DEPLOYMENT.md` and `docs/SECURITY-REMEDIATION.md`. No accidental files, secret values, application/contract changes or staged files. The public CA README follow-up is already in HEAD. |
| Render build/start commands | **PASS** | Node 24; build `npm ci --include=dev && npm run build:render`; start `npm run start:render`. Blueprint and package scripts agree; guarded server binds the supplied PORT. Neither command applies migrations/seeds. Build/start were verified in the earlier remediation; this documentation-only pass did not repeat the production build. |
| Production dependency audit | **PASS** | Fresh `npm audit --omit=dev --json`: 0 total, including 0 high/critical. This does not claim the development dependency tree is advisory-free; its 16 prior findings remain documented above. No dependencies installed/changed in this verification. |
| Fresh local regression checks | **PASS** | 85 security/database tests, 0 failures; lint has no warnings/errors; TypeScript has no errors; browser-secret and whitespace checks pass. Local-server tests passed after using permitted localhost socket access. The earlier complete 523-application/70-contract suites remain prior evidence, not newly rerun results. |
| Linux native Prisma TLS | **WARNING** | Not yet tested. Node TLS success does not validate the native migration engine. macOS P1011 remains documented. See the exact Linux read-only acceptance procedure in the deployment guide. |
| External platforms and cost | **WARNING** | Copy local values privately into Render; verify Cloudflare domain/TLS/SET-header/cache rules, real Workers KV namespace and cron secret, and Privy allowed origin/account acceptance. Dashboard state and billing plans were not accessed here. No paid services or plan changes introduced; stay within existing free quotas. Render Free cannot network-block direct requests before they reach its edge. |

The PostgreSQL application role still has BYPASSRLS. It remains server-only;
review a separate least-privilege role as external hardening. No permissions or
hosted records were changed. The free Worker configuration still intentionally
contains `REPLACE_WITH_FREE_KV_NAMESPACE_ID`; use the real dashboard-created ID,
never a fabricated one. Authenticated live jobs were not invoked.

Commands prepared for the user, **not executed**:

```sh
git add -- docs/RENDER-DEPLOYMENT.md docs/SECURITY-REMEDIATION.md
git diff --cached --check
git commit -m "docs: record final pre-deployment security verification"
```

No credential values are included. No push, deployment, migration application,
password change, hosted setting update or smart-contract change was performed.
