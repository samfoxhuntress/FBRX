# FBRX in the cloud

What FBRX runs online for everyone, and where. Each piece is open source in this repository; none of it is running
until someone with the accounts below sets it up.

| Piece | What it is | Runs where |
| --- | --- | --- |
| **The account server** | FBRX Command in its cloud mode (`FBRX_CP_PUBLIC_SIGNUP=1`): FBRX accounts and their sign-ins, purchases, organizations' FBRX Command tenants, and the license keys computers are signed up to ([ACCOUNTS.md](../docs/ACCOUNTS.md)) | One Linux server you rent, in Docker (`deploy/control-plane`) |
| **The websites** | FBRX's home, pricing and the account page, built from the price list (`apps/website`), and the Fox Huntress Labs home (`apps/labs-website`): plain files | Cloudflare Pages, or any static host |
| **FBRX Cloud AI** | FBRX's models for FBRX accounts: the account server counts each account's tokens and passes its chats on to a model provider ([CLOUD_AI.md](../docs/CLOUD_AI.md)) | The account server, and a model provider with an OpenAI-compatible API |
| **Email** | Confirming an account's address and resetting its password | A transactional email service, over SMTP |
| **Payments** | Cards and wallets on the website and computers; in-app purchases on phones | Stripe, the App Store and Google Play: no card number ever reaches FBRX |

## The account server

The database of FBRX accounts is the account server's own: `control-plane.db` (SQLite, in WAL mode) in its data folder,
next to its keys. What it keeps of an account, and how, is in
[ACCOUNTS.md → Where accounts are kept](../docs/ACCOUNTS.md#where-accounts-are-kept): passwords only as salted scrypt hashes,
sign-ins as rows a token names (so any can be ended), emailed links only as hashes.

**A server.** One small Linux virtual machine is plenty for the Beta (2 vCPUs, 4 GB of memory, 40 GB of disk; a few
tens of dollars a month at any cloud provider). Pick a provider with encrypted disks and scheduled snapshots, in the
region most of your customers are in. One server keeps the database simple and fast; SQLite serves many thousands
of accounts on it.

**Setting it up.**

1. Point a name at the server, such as `account.<your domain>`, and copy `deploy/control-plane/.env.example` to
   `.env` there: `FBRX_DOMAIN`, the first administrator, and the *FBRX accounts in the cloud* part (public sign-up,
   the website's account page and origin, email, and each way to pay as it is ready).
2. `docker compose -f deploy/control-plane/docker-compose.yml --env-file deploy/control-plane/.env up -d`: FBRX Command
   behind Caddy, which gets and renews the HTTPS certificate by itself.
3. Build the apps with `FBRX_ACCOUNT_SERVER=https://account.<your domain>` (the desktop app, the phone apps and the
   website), so they sign in there. For the releases and the website, set it once as the repository variable
   `FBRX_ACCOUNT_SERVER`, and the account server's license public key (FBRX Command → Licenses) as the secret
   `FBRX_LICENSE_PUBLIC_KEY`: the Release workflow builds every installer with both, and warns when either is missing.

**Keep it safe.**

- The `.env` file holds the payment keys and the email password: readable by root only, never in git. The server's
  keys (`keys/` in the data volume, or `FBRX_CP_JWT_SECRET`, `FBRX_CP_MASTER_KEY` and `FBRX_LICENSE_PRIVATE_KEY` from
  a secrets manager) sign every license and sign-in: losing them signs everyone out and stops licenses renewing.
- Back up every day, off the server: the provider's disk snapshots, and a consistent copy of the database with the
  keys, as in [BACKUP_RESTORE.md → The control plane](../docs/BACKUP_RESTORE.md#the-control-plane), to storage in another
  region, encrypted.
- Only ports 80 and 443 open; sign in to the server with SSH keys only; turn on the operating system's automatic
  security updates; watch `https://account.<your domain>/healthz` with an uptime check.
- The administrator signs in to the console with two-step verification (its Account page).

## The website

`npm run build -w @fbrx/website` with `FBRX_ACCOUNT_SERVER` set writes the whole site to `apps/website/dist`: home,
pricing and the account page, a page for each product (FBRX Endpoint, Digger, Server, Command), the download page
(the installer for the visitor's computer first, every link taken from `release.json`, so it always offers the version
FBRX itself offers), Self-host FBRX, support, and the terms and privacy pages (placeholders until the policies are
written). Plain HTML, one stylesheet and a few small scripts, with a strict content security policy, security headers
(`_headers`), `robots.txt` and, with `FBRX_SITE_URL`, a sitemap.

The **Website** workflow (`.github/workflows/website.yml`) builds it on every change and publishes it from the default
branch to Cloudflare Pages once these are set in the repository (Settings → Secrets and variables → Actions):
`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_PAGES_PROJECT` (variables) and `CLOUDFLARE_API_TOKEN` (a secret, with the
*Cloudflare Pages: Edit* permission); the site's own settings are the variables `FBRX_ACCOUNT_SERVER`, `FBRX_SITE_URL`,
`FBRX_SUPPORT_EMAIL`, `FBRX_STATUS_URL` and `FBRX_INSTALLERS_SIGNED` (`1` once the installers are code-signed). Without
the Cloudflare settings each run keeps the built site as its artifact, for any other static host.

The domain is `foxhuntresslabs.com`, with a site of its own for each:

| Address | What | Built from | Pages project variable |
| --- | --- | --- | --- |
| `foxhuntresslabs.com` | The Fox Huntress Labs home: the lab, and FBRX's lineup and downloads | `apps/labs-website` | `CLOUDFLARE_LABS_PAGES_PROJECT` |
| `fbrx.foxhuntresslabs.com` | The FBRX website above | `apps/website` | `CLOUDFLARE_PAGES_PROJECT` |
| `account.foxhuntresslabs.com` | FBRX accounts (FBRX Command, above), once it is hosted | | |

The same workflow builds the Labs home (`npm run build -w @fbrx/labs-website`; one page, the FBRX website's stylesheet,
its downloads from `release.json` through `apps/website/downloads.mjs`) and publishes it to its own Pages project with
the same token. Its variables: `LABS_SITE_URL` (default `https://foxhuntresslabs.com`), `LABS_EMAIL` (an address to
write to; without it, the contact section points at FBRX's support page), and `FBRX_SITE_URL`, where its FBRX links
go (default `https://fbrx.foxhuntresslabs.com`). Each Pages project gets its address under Custom domains; with the
domain on Cloudflare, its DNS record is added by itself.

Live since 2026-12-12: the Pages projects `foxhuntresslabs` (with `foxhuntresslabs.com` and `www.foxhuntresslabs.com`)
and `fbrx` (with `fbrx.foxhuntresslabs.com`) are in the Cloudflare account, made for direct upload, each domain a
proxied CNAME to its project's `pages.dev` name. The first deployments were uploaded by hand; the workflow publishes
every change once the repository has `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_PAGES_PROJECT=fbrx`,
`CLOUDFLARE_LABS_PAGES_PROJECT=foxhuntresslabs` and `FBRX_SITE_URL=https://fbrx.foxhuntresslabs.com`. Set on the
account server:

- `FBRX_CP_WEBSITE_ORIGINS=https://fbrx.foxhuntresslabs.com` (the website may call the account API from the browser)
- `FBRX_CP_ACCOUNT_URL=https://fbrx.foxhuntresslabs.com/account.html` (Checkout comes back to it, and the emailed links
  open on it)

The terms of use and privacy policy pages the app stores ask for can live on the website too (`FBRX_TERMS_URL`,
`FBRX_PRIVACY_URL` for the phone apps, [STORES.md](STORES.md)).

## Email

Any transactional email service with SMTP works. Set it up to send for your domain (its SPF, DKIM and DMARC records
in your DNS, so the email is not taken for spam), then give the account server `FBRX_SMTP_URL` and `FBRX_MAIL_FROM`
(an address on that domain). Without them, accounts still work, but no link is emailed: nobody can confirm an
address or reset a password, so set it up before opening sign-up.

## FBRX Cloud AI

Give the account server a model provider's address and key and the models to offer (`FBRX_AI_UPSTREAM_URL`,
`FBRX_AI_UPSTREAM_KEY`, `FBRX_AI_MODELS`), then set each edition's tokens a month and the service's monthly budget in
its console (**Cloud AI**). Pick a provider that keeps none of the API's traffic, and set a spending limit there too.
How it is counted, governed and sold is in [CLOUD_AI.md](../docs/CLOUD_AI.md).

## Going live, in order

1. A domain, and the business accounts: a payment processor, an Apple Developer Program membership, a Google Play
   developer account, an email service, a server.
2. The account server (above), with sign-up closed.
3. The website, with the terms of use and the privacy policy.
4. Email, then sign-up (`FBRX_CP_PUBLIC_SIGNUP=1`) while payments are still in test mode: make an account on the
   website, confirm it, reset its password, and buy an edition with a test card.
5. The apps built against the account server: the desktop app's next release, and the phone apps through TestFlight
   and Google Play's testing tracks ([STORES.md](STORES.md)).
6. Turn on real payments (the live keys) and tell people.
7. FBRX Cloud AI: the model provider's key with a small spending limit and a low service budget, a promo code for the
   first people to try it, then the allowances you sell.
