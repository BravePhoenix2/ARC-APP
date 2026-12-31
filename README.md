# Artic

An NFT and original-art marketplace built with Next.js, Prisma and Solidity on
**Arc Testnet (5042002)**. Test USDC has no monetary value; native USDC uses
**18 decimals**. The public domain is `articmarketplace.xyz`.

## Project layout

| Folder | Purpose |
| --- | --- |
| `app/` | Next.js pages, layouts and API routes |
| `components/` | Shared interface and feature components |
| `hooks/` | Client state, authentication and transaction hooks |
| `lib/` | Server policies, data access, chain verification and shared logic |
| `contracts/` | Solidity contracts and contract test fixtures |
| `prisma/` | Database schemas, PostgreSQL migrations and legacy SQLite upgrades |
| `public/` | Images and brand assets used by the app |
| `scripts/` | Database, deployment, preview and maintenance commands |
| `workers/scheduler/` | Free Cloudflare Cron Trigger scheduler and cursor state |
| `test/` | Application, contract, security and load tests |
| `docs/` | Platform behavior, deployment and operations guides |

Local credentials, database files, backups, dependencies and generated build
output are ignored by Git. `lib/contracts/studio-deployments.json` contains the
public ABI and bytecode required by browser contract deployment; keep it checked in.

## Environment files

| File | Purpose |
| --- | --- |
| `.env.local` | Local app settings; Next.js and project commands load this automatically |
| `.env.testnet.local` | Private Supabase and hosted Testnet settings; load explicitly with `node --env-file=.env.testnet.local ...` |
| `.env.example` | Credential-free template for either environment |

Put real credentials in the appropriate `.local` file. Keep the local SQLite
database separate from the hosted PostgreSQL configuration until migration and
hosted verification are complete.

## Local setup

Use **Node.js 24.x**.

```sh
npm ci
cp -n .env.example .env.local
```

Set `NEXT_PUBLIC_APP_URL=http://localhost:3000` in `.env.local` for local
development, then configure Privy using the [platform guide](docs/PLATFORM.md#sign-in-and-reviewer-access).
The local database defaults to `file:./prisma/dev.db`.

For a new local database:

```sh
npm run db:setup
npm run dev
```

Open http://localhost:3000. `db:setup` creates and seeds the local database.
The seed adds 20 illustrated showcase entries (12 art listings and eight NFT
collection concepts), four sample curator profiles, and collection image galleries.
Images are credited public-domain works from the Art Institute of Chicago and
the Cleveland Museum of Art, bundled in `public/showcase` with source credits and checksums;
samples initially have illustrative prices, no deployed NFT contracts and no art checkout.
Run `npm run db:seed` to refresh these samples in an existing database. The seed
updates only reserved sample IDs and preserves connected, paid, and submitted works.
It does not create trades, sign-ins, or leaderboard points.

To open public minting for the eight NFT samples, run
`node --env-file=.env.render.local --import tsx scripts/activate-showcase.ts --serve`
and open the private localhost link printed by the command. Review the collection
settings, sign in with Privy email and select your embedded Privy wallet. The page
uses `http://127.0.0.1:3000`, the localhost origin allowed by the existing Privy app.
Privy
shows every transaction approval; a browser wallet extension is not required.
The server verifies the Privy access token and signed identity token before activation,
using an authenticated profile lookup only when no identity token is available,
and assigns the collections to that verified Privy account. The tool creates
one current NFT factory, verifies each 2 test USDC creation payment and collection
receipt, and updates the live catalog after confirmation. Mint prices, supply, free
soulbound mints and artwork attribution are preserved. Two small collections use
wallet limits of two and three to fit their supply. Art listings are unaffected.
The local journal retains pending hashes so a refresh does not repeat a payment
or deployment; the page never asks for a private key. Run the command without
`--serve` for a read-only preview. Reseeding preserves activated collections.

To populate the hosted catalog using the private Render environment file:

```sh
node --env-file=.env.render.local node_modules/prisma/build/index.js generate
node --env-file=.env.render.local node_modules/prisma/build/index.js db seed
npm run db:generate # Restore the client for the local database
```

Deploy the bundled images before refreshing samples on an older release. After
that deployment, the hosted catalog reads sample changes directly from PostgreSQL.
Catalog cards refresh within their normal cache window,
Daily Muse refreshes within a minute, and trending drops refresh hourly.

To repair legacy live image links without waiting for a frontend release, preview
`node --env-file=.env.render.local --import tsx scripts/repair-catalog-images.ts`,
then repeat with `--apply`. It backs up references, caches the credited showcase
images through private upload storage, and preserves creator originals and
collection settings. Published gallery references retain the existing upload
access controls. Running the preview again should report zero changes.

For an existing local database, take a backup and use `npm run db:generate`
and `npm run db:push` instead. Hosted PostgreSQL uses checked-in migrations;
follow the [deployment guide](docs/TESTNET-DEPLOYMENT.md).

For faster local browsing, stop the development server and run `npm run preview`.
It builds once and serves http://127.0.0.1:3000. `npm run start:local` reuses that
build; rebuild after source or public environment changes.

To share a production preview, start an HTTPS tunnel to port 3000, allow its
exact origin in Privy, then run:

```sh
npm run preview:share -- https://your-current-tunnel.trycloudflare.com
```

Keep the tunnel and preview process running. The landing page stays public;
wallet services load when entering the app or signing in.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run lint` | Check application lint rules |
| `npm run typecheck` | Check TypeScript |
| `npm run test:app` | Run application tests against disposable fixtures |
| `npm test` | Run local contract tests; no public deployment |
| `npm run build` | Build the app with the selected environment |
| `npm run build:render` | Validate Render settings, generate Prisma Client and build |
| `npm run start:render` | Serve Render behind authenticated Cloudflare ingress |
| `npm run release:verify` | Run schema, lint, type, test and build checks |
| `npm run studio:artifacts` | Compile and export browser deployment artifacts |
| `npm run testnet:check` | Check configured Testnet services and contracts |
| `npm run data:maintain` | Preview bounded data maintenance |

The first contract compile downloads Solidity. The locked dependency setup and
Next.js connector aliases support Privy's bundled adapters; some dependencies
are required by its SDK even when the app does not import them directly.

Application tests use disposable SQLite databases. If the last client generation
targeted hosted PostgreSQL, regenerate the local client before running them:
`DATABASE_URL=file:./prisma/dev.db DIRECT_URL= npm run db:generate`. This generates
code only. Regenerate for the intended database again before starting its app.

## Guides

- [Platform](docs/PLATFORM.md): sign-in, NFT creation, AI labels, art review, fees,
  auctions and transaction recovery.
- [Render deployment](docs/RENDER-DEPLOYMENT.md): free Render service, authenticated
  Cloudflare ingress and free scheduled jobs.
- [Vercel deployment](docs/TESTNET-DEPLOYMENT.md): Vercel, Supabase, domain,
  private services, migrations and release acceptance.
- [Operations](docs/OPERATIONS.md): private artwork storage, retention,
  request protection, catalog reconciliation and load checks.

Security verification and remaining dashboard work: [security remediation report](docs/SECURITY-REMEDIATION.md).
