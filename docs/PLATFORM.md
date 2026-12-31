# Platform guide

Artic runs on Arc Testnet, chain **5042002**, using native test USDC with
**18 decimals** for payable calls. Test payments have no monetary value.
Hosted setup and release checks are in [Testnet deployment](TESTNET-DEPLOYMENT.md).

## Sign-in and reviewer access

The landing page is public. **Launch App** opens `/nfts`; app pages remain locked
until the server verifies the account. Privy provides email and Ethereum wallet
sign-in and can create an embedded Ethereum wallet for email users.

Configure the existing app in [Privy Dashboard](https://dashboard.privy.io):

1. Enable Email and Ethereum wallet authentication, plus **Return user data in
   an identity token** for server verification of linked accounts.
2. Allow the actual local origin and `https://articmarketplace.xyz`. Temporary
   tunnel origins must be updated whenever their hostname changes.
3. Set `NEXT_PUBLIC_PRIVY_APP_ID` and, if app clients are enabled, the matching
   `NEXT_PUBLIC_PRIVY_CLIENT_ID` in the private environment file.
4. Configure server-only `ARTIQ_ADMIN_EMAILS` with verified reviewer emails.
5. Restart development or rebuild production after changing public variables.
   Verify login, refresh, linking, wallet switching and logout on each origin.

The server validates Privy tokens and linked-account ownership before issuing a
revocable HttpOnly session. Signed identity tokens avoid repeated profile reads;
when absent, verification falls back to Privy's authenticated current-user API.
No Privy app secret is required. Client verification has a 20-second deadline,
bounded retries and shared concurrent refreshes. Private APIs still verify the
server session on every protected request.

Reviewer access requires an exact verified email match; case and surrounding
spaces are normalized. Wallets, contact fields and client headers cannot grant
reviewer access. Removing an email revokes access on the next request.
`/admin/submissions`, `/admin/security` and `/settings/protocol` verify this role
on the server; unauthorized accounts receive 404 on their pages.

Verified legacy identities retain their existing account history. If email and
wallet match different old accounts, the user chooses; histories are not merged
automatically. Once linked, the Privy DID is the account key. With Privy enabled,
new legacy OTP and wallet-signature logins are disabled. Existing legacy sessions
and server-only Gmail SMTP settings remain for migration compatibility.

Older SQLite installations may need the additive scripts in `prisma/upgrades/`
before local schema synchronization. Back up first and apply only the required
upgrade once. PostgreSQL installations use `npm run db:migrate`, as described in
the deployment guide. Keep credentials and wallet keys out of `NEXT_PUBLIC_*`.

## NFT creation and mint access

Creators save NFT setups through `/nfts/create` or `/apply`. Saving immediately
publishes the setup and metadata without reviewer approval. A selected wallet
must sign blockchain transactions. Supported formats are ERC-721 collectibles,
ERC-1155 editions, locked ERC-5192 soulbound NFTs and transferable membership
passes. Membership descriptions do not enforce subscriptions or access by themselves.

A folder/series accepts up to 100 PNG, JPEG or WebP images, 4 MiB per image and
100 MB per selection. Uploads are sequential and completed files survive retry.
Filenames must be unique across subfolders; the first image is the cover and
each image maps to one ERC-721 token. ERC-1155 editions share one image. ZIP
archives are excluded. The NFT upload budget is 200 images and 200 MB per hour.

On saved, undeployed collections, creators can configure **Guaranteed → FCFS →
Public**. Guaranteed gets the first hour, FCFS the next, and Public opens two
hours after the chosen start. Prices follow **Guaranteed ≤ FCFS ≤ Public**;
each phase can charge the same price as or more than the previous phase.
The overall wallet cap spans all phases.
Creators can edit each phase price in Mint access before locking the setup.
Editing Public also updates the collection's main mint price; public-only
collections can change it there before deployment. Prices are fixed after creation.
Each collection supports up to 2,000 registered/imported wallets. Wallet lists
stay private; collectors receive only their own assignment and proof.

Lock the allowlist before deployment. Before submitting a deployment transaction,
**Unlock setup** allows corrections. Recover any submitted transaction first.
Updated contracts allow whitelist changes until Guaranteed begins; the owner
publishes the new root on-chain and the server verifies it before activation.
**Recover whitelist update** reuses a confirmed hash after an API failure.

**Creator mint controls** can permanently reduce supply without removing minted
NFTs or consuming protected Guaranteed allocations. **End mint & open trading**
permanently ends any mint phase, even with unsold supply, while preserving existing
NFTs and proceeds withdrawals. Closed and Minted out are separate states. Older deployed
contracts retain their original immutable controls.

## NFT resale and offers

`/trading` lists transferable deployed collections. Holders reach collection trading
from **My NFTs → List NFT / view offers**. Both minted NFTs and NFTs acquired by
purchase or transfer appear in the wallet view. Soulbound NFTs remain non-transferable.

New studio factories deploy an `ArticNftMarket` automatically. A creator whose
configured factory is older can use **Enable collection controls** on an undeployed
collection. The wallet deploys the current build with the configured treasury and
fee terms; the server checks its exact creation bytecode, constructor terms and
creator transaction before binding it. Confirmed setup hashes can be recovered and
reused for the creator's other collections with matching terms. Existing deployed
collections retain their original contract capabilities.

Trading opens on-chain at sellout or permanent mint closure. Holders approve and
list NFTs at a chosen USDC price, change that price, or cancel the listing. Buyers
can purchase listings or fund token-specific offers for up to 30 days. Sellers accept
funded offers without sending another payment. Cancelled and expired offer funds,
sale proceeds and royalties use withdrawable credits. Platform fees have a separate
treasury withdrawal ledger. No new database tables are needed for trading.

The mint price remains historical. Resale prices are chosen by sellers and buyers;
last sale and total volume come from completed on-chain trades. The lowest displayed
ask is explicitly scoped to the loaded page (50 listings/offers per page). Stale or
unapproved listings are excluded from public asks while remaining cancellable by
the seller. Data reads share one block and trading refreshes every 12 seconds.

The collection creation payment is **2 test USDC**, separate from percentage mint
and resale commissions and network gas. Confirmed legacy 5 USDC payments retain
credit. An unresolved payment hash is verified without charging again. A request
without a hash can be cleared only after the creator explicitly confirms cancelling
it in their wallet; the recovery action does not submit a payment.

## AI detection and ART BAZZAR

ART BAZZAR requires an uploaded image, a declaration that no generative AI was
used, at least 30 characters describing the process, and documented human review.
Reviewers record at least 20 characters explaining their assessment. Rejections
include feedback visible to the creator. NFT setups skip this review queue.

Known generation declarations in PNG/JPEG/WebP metadata trigger the AI policy.
Optional pixel screening uses these server-only settings:

```dotenv
ARTIQ_AI_PIXEL_SCREENING=true
SIGHTENGINE_API_USER=your_api_user
SIGHTENGINE_API_SECRET=your_api_secret
```

Enabling screening sends sanitized NFT and ART BAZZAR uploads to Sightengine;
external NFT image URLs are sent to the provider at submission. Every folder
image is screened separately. Completed server-owned results are reused when
publishing. A `genai` score of **0.8 or above**, known generation metadata or an
AI declaration flags the work. Sanitization preserves the screening report.

NFTs with detected or declared AI use display a top-corner **AI** badge across
cards, galleries, details, image series, profiles, watchlists, My NFTs, trending
and Daily Muse. One flagged series image classifies its collection as AI-generated.
Detection can produce false positives and negatives; an unflagged image is not
proof of human authorship. External hosts can change their image after scanning.

AI-positive ART BAZZAR submissions are saved as rejected and remain private.
Reviewer approval cannot override a detected AI result. Existing AI-classified
art is excluded from public discovery and new checkout activation. Its creator,
recorded buyer and reviewers retain private access. Existing orders, delivery
records, seller cancellation and proceeds remain available.

When enabled screening fails, new NFT publication waits for a successful retry.
Art may save privately as pending, but approval requires a completed scan.
Explicitly disabling pixel screening retains metadata checks, declarations and
human review. Reports distinguish failure, missing setup and completed analysis.

## Creation payments and platform fees

Each collection needs a one-time **2 test USDC** creation payment directly to the
platform wallet, plus gas. Saving setup and configuring access do not charge it.
This includes free-mint collections. The server verifies the sender and receipt
and binds one payment to one collection. Confirmed credit survives a failed
collection deployment; retries must not charge again.

The fee wallet comes from `FEE_RECIPIENT_ADDRESS`, falling back to
`NEXT_PUBLIC_PLATFORM_FEE_RECIPIENT`. Keep both consistent. The direct creation
payment works with the existing factory and requires no factory replacement.

New fee-enabled studio deployments offer these immutable presets, or custom
rates up to 10%:

| Preset | Creator mint proceeds | Buyer mint surcharge | Art and auctions |
| --- | --- | --- | --- |
| Standard | 2.5% deducted | 2% added | 2.5% deducted |
| OpenSea-style | 10% deducted | 2% added | 1% deducted |

Under Standard terms, a 5 USDC mint costs 5.10 before gas, credits 4.875 to the
creator and 0.225 to the platform. Art and auction commissions are included in
the sale price; creator royalties are separate. Free mints, refunds, unsold
auctions and reward pools carry no platform commission.

Checkout reads actual contract terms. Verified legacy contracts retain their
original zero-commission rules; changing environment defaults cannot change
deployed fees. If verification fails, checkout waits for retry. CLI defaults use
`MINT_FEE_BPS`, `MINT_SURCHARGE_BPS` and `MARKETPLACE_FEE_BPS` (250/200/250).

Direct creation payments already reside in the platform wallet. Mint commissions
accrue at the factory, art commissions at the art market and auction commissions
at the auction house. **Platform revenue** in `/settings/protocol` reads balances
from the chain. Only the fee-recipient wallet can withdraw its fees.

Before replacing protocol addresses, back up and run `npm run studio:pin-factories`
with the original configuration. Existing collections and art listings retain
their original factory/market. Preserve previous houses in
`NEXT_PUBLIC_LEGACY_AUCTION_HOUSE_ADDRESSES` for claims, refunds and rewards.
Browser setup saves confirmed steps and hashes. `npm run studio:artifacts`
regenerates its public ABI/bytecode after contract edits. CLI deployment is
available through `npm run studio:deploy:testnet` with a private testnet deployer.

## Purchases, auctions and recovery

Original-art checkout records a verified test payment and a private delivery
address. Buyer and creator can view the saved order; public APIs exclude it.
A confirmed payment can be recovered by its hash after an API failure. Retries
retain the first saved address. Agree shipping details with the creator before
payment; settlement does not escrow delivery or automatically grant usage rights.

`/auctions` supports digital and physical asset listings with reserve, deadline,
5% minimum bid increases and pull withdrawals. These require a compatible house;
the UI disables them on a legacy house. The seller cannot bid on their own lot
or cancel after the first bid. Outbid bidders withdraw their previous bid.
Settlement is a wallet transaction and credits seller/platform proceeds.

Digital links and physical delivery details remain private to the verified
winner and seller. Drafts stay private until their creation receipt is verified.
Saved hashes and duplicate-creation guards support publication recovery without
another auction. Physical settlement releases proceeds before delivery.

NFT auctions escrow transferable ERC-721 tokens and include reserve, royalties,
refunds, settlement and a separate winner claim. Soulbound tokens and ERC-1155
editions cannot use that flow. Existing auctions remain on their original house.

Community reward rounds are funded separately. Eligible wallets qualify through
a factory mint or art purchase; the first N to join before closing share the
funded pool. Each claims once after finalization. Rounding dust returns to the
sponsor, or the full pool if nobody joins. Rewards have no paid entry or random
draw. One place per wallet does not prove one place per person.

For all flows, recover and verify saved pending/confirmed hashes before retrying
payment or deployment. Wrong-network, rejected-signature, refresh, provider
failure and confirmed-transaction/API-failure cases belong in hosted acceptance.

## Discovery and accounts

`/my-nfts` shows mint history for the selected wallet and current on-chain
balances in catalog collections. Transferred NFTs remain in mint history. Reads
that fail are shown as incomplete with retry. NFTs from other platforms are
outside this view.

Watchlists are private to the verified account, sync across devices and hold up
to 500 published items. Saving does not reserve a work. Creator profiles expose
public biography, wallet and published work, excluding sign-in emails and orders.
Marketplace search, price filters and sorting operate on the loaded catalog page.

`/leaderboard` uses tester aliases and excludes private emails, full wallet
addresses and applications. Milestones total at most 165 points: sign-in 10,
published setup/approved art 25, deployment 20, mint 30, art purchase 40, bid 15,
reward join 10 and reward claim 15. Each milestone counts once. On-chain points
require verified receipts; one receipt cannot credit two accounts. Run
`npm run tester:backfill` after required schema upgrades to import retained
verified legacy evidence. Points are recognition, separate from funded rewards.

Daily Muse rotates public artwork at midnight Africa/Lagos and includes a
browser-local notebook of up to 366 discovery days. Reveals across both galleries
count once per day. The notebook grants no points, payment or mint access.

## Local form preview

```sh
ARTIQ_LOCAL_PREVIEW=true npm run dev -- --hostname 127.0.0.1
```

Open `/apply?type=WEB2_ART` to inspect the form without a wallet. Preview uploads
and applications stay in the browser; screening still uses the configured
service. This mode requires development and loopback access. A temporary public
preview requires the exact HTTPS `ARTIQ_PREVIEW_ORIGIN` as well. Remove preview
overrides from hosted release settings. Use a production preview for shared
browsing speed, following the [README](../README.md#local-setup).
