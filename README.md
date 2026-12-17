# Yondr Christmas Cards

[![CI](https://github.com/Overyondrdev/christmass-cards/actions/workflows/ci.yml/badge.svg)](https://github.com/Overyondrdev/christmass-cards/actions/workflows/ci.yml)

**https://cards.overyondrdev.com**: Yondr staff add the clients who should receive a Christmas card.
The card team sees everything at **/admin**. Everyone signs in with their `@overyondr.com` Google account, so we
always know who added each client.

One Cloudflare Worker (`yondr-christmas-cards`) with its own D1 database (`yondr-christmas-cards`). It used to live
in `apps/christmas-cards/` of [overyondr-website-v1](https://github.com/Overyondrdev/overyondr-website-v1); this
repo is now the only source.

## How changes ship
1. Branch from `main`, make the change, run `npm run verify` (syntax, tests, Worker bundle).
2. Open a pull request. CI must pass.
3. Merge. **Cloudflare Workers Builds deploys `main` automatically**, usually within a minute.
4. Check https://cards.overyondrdev.com.

Never commit `.dev.vars`, `.env*` or keys. Database changes must be additive (see `src/schema.js`).

## Sign-in (`src/index.js`, `src/auth.js`, `src/yondr-session.js`)
- The shared Yondr Google sign-in at **auth.overyondrdev.com** is the **only** way in. Signed-out visitors to a page
  go to `/auth`, which sends them to the Yondr sign-in; it returns them with the `yondr_session` cookie
  (`.overyondrdev.com`, ES256-signed) and `/auth` then takes them on to the page they wanted. Signed-out API calls get
  `401`. *Sign out* uses `auth.overyondrdev.com/logout` (signs out of every overyondrdev.com site).
- `src/yondr-session.js` verifies that cookie on every request with the public key in `YONDR_AUTH_PUBLIC_JWK` (safe to
  commit). It **must stay identical** to `auth/src/session.js` in overyondr-website-v1; CI checks this on every run
  and weekly.
- Only `@overyondr.com` accounts are accepted (`ALLOWED_EMAIL_DOMAINS`).
- One exception besides the public card: **`GET /api/ops/health`**, Yondr Ops' deep health check (`src/ops-health.js`).
  It needs no session but the header `X-Ops-Token` equal to the Worker secret `OPS_HEALTH_TOKEN` (constant-time
  comparison; the same value is `CARDS_OPS_HEALTH_TOKEN` on `yondr-ops`), reads one row of `clients` and answers
  `{ ok, db_ms }`, nothing else. A missing or wrong token, or no secret, is a 401 whoever is signed in. Staging has no
  token (always 401).
- Cloudflare Access is **Bypass** for this host and is not trusted: the app ignores Access tokens. The old email
  one-time-code sign-in and the app's own 30-day session cookie were removed in November 2026; `/signin` only
  redirects to `/auth` so old links work. Their D1 tables (`login_codes`, `sessions`) are left unused (data is
  additive-only).
- **Brand type** (Exposure and Milling from 205TF; owner's decision of 11 Dec 2026, overyondr-website-v1 handbook 13
  "Brand type"): the staff pages (`/`, `/list`, `/closed-preview`) and `/admin` load `/yondr-type.css` first. H1 is
  Exposure [-20], H2 Milling Triplex 1.5mm, eyebrows, the header label and buttons Exposure [-50], and body Milling
  Triplex 1mm. The font files are licensed, so they are never in this repository (`scripts/check-fonts.mjs`). The Worker
  serves them at `/fonts/205tf-*` from the private R2 bucket `yondr-v1-licensed-fonts` (binding `YONDR_FONTS`, read only,
  production and staging) **after the sign-in**, same-origin only (no CORS, `Cross-Origin-Resource-Policy: same-origin`,
  `private` caching). `src/yondr-fonts.js` and `public/yondr-type.css` are unchanged copies of `scripts/shared/` in
  overyondr-website-v1 (CI job `shared-type` compares). **The public card (`/holiday`) keeps its open fonts.** So do the
  emails, which can't load the brand fonts.

## What it does
- **First-visit guide**: three short steps (welcome, how to add clients, then a choice to download the address
  spreadsheet, upload one, or add a client by hand). Shown once per person (tracked in D1) and again from
  *See how it works*.
- **Address spreadsheet** (`public/yondr-christmas-card-list.xlsx`): a styled Excel file with required columns in
  Dark Green, dropdowns for Country (US, UK, Mexico first) and Department, a text-formatted ZIP column and a
  "How to fill this in" tab. Rebuild it with `python3 scripts/make-template.py` (needs openpyxl) whenever the
  department list changes, so its dropdown matches.
- **Google Sheets option**: every *Download Excel* button has an *Open in Google Sheets* button next to it. It opens
  `docs.google.com/spreadsheets/d/<id>/copy` for a view-only, locked master in Chad's Google Drive ("Yondr Christmas
  card list (template – make a copy)"), so each person gets their own private copy and lists never mix. They then
  download it as Excel and upload it, or paste the cells. If the spreadsheet changes, upload the new .xlsx to Drive
  as a Google Sheet, share it view-only by link, lock it, and update `SHEETS_COPY_URL` in `public/app.js` and the
  link in `public/index.html`.
- **Required for every client**: name, organization, street address, city, postal code, country (state/region for
  the US, Mexico, Canada and Australia), plus the sender's department. Country has no preselected value; US, UK
  and Mexico are listed first.
- **Add one client** — the person's department (dropdown, remembered for next time), then a form with an address check before saving. If the address looks wrong we show what
  we'd change (highlighted) with *Use suggested* / *Keep mine*; problems we can't fix are listed with *Save anyway*.
- **Upload a list** — `.xlsx`, `.csv`, or cells pasted from a spreadsheet. Columns are matched automatically
  (first + last name columns are combined), every address is checked, duplicates are flagged, then
  people review suggestions before adding.
- **Your clients** — everyone sees and edits only what they added. **Remove** archives a client: it disappears from
  their list, the admin list and the exports, but the row is never deleted (`clients.archived_at` / `archived_by`).
  Admins find it under the **Archived** filter (*Archived only* / *Include archived*) and can **Restore** it.
- **Admin** (`/admin`) — totals, who added what, every client with filters, uploads, CSV export for the mail
  house, mark flagged addresses as checked, admins, and settings (the deadline shown to staff, intro message,
  department list, close the list). Settings opens with a summary of both dates: *Deadline shown to staff* (display
  only) and *Registration closes at* (what actually closes the list).
- **Admins and owners** (*Admins* tab; `manageAccess` in `src/api.js`) — every admin sees who has access and the change
  log (`access_log` table). Only **owners** can add or remove admins and make or unmake owners (*Make owner* / *Make
  admin*). Owners can't be removed outright, and there is always at least one owner: the last owner can't step down
  (one SQL statement, so two owners stepping down at once can't both succeed). Admins get 403 from those calls. Department is a column, a filter and an overview chart. "Add admin" uses the shared Yondr people
  picker (type a name; it suggests colleagues from the Yondr directory via auth.overyondrdev.com, so the CSP allows
  that host for scripts and fetches).
- **Roles from Yondr Ops** (owner's decision, 4 Dec 2026: one place for every portal's roles; `src/ops-roles.js`).
  Owners can also manage admins and owners in **Ops → People & roles**. Ops never writes this database: it calls
  `GET /api/ops/roles` (`{ portal: 'cards', roles: [{ id, label, admin }], none_label, hint, people: [{ email, name,
  role, locked, granted_by, granted_at }] }`) and `PUT /api/ops/roles` (`{ email, role }`: `'admin'`, `'owner'` or
  `null` = staff) over its service binding, with the owner's own `yondr_session` (nothing else of theirs),
  `X-Yondr-Cards: 1` and `Origin: https://ops.overyondrdev.com` (accepted on this path only; no CORS is sent, so only
  the Ops Worker can make the call). Only **owners** may use it (admins and staff get 403); nobody changes their own role
  from Ops (403) and there is always at least one owner (409, the same single statement). Each change is in
  `access_log` with `via = 'ops'` (new nullable column) and shows "(via Ops)" on the Admins tab.
- **Admin filters** (*All clients*, logic in `public/admin-filters.js`, client-side over the full list the page
  already loads): search, **Needs verification (N)**, **Added by**, status, department, country, upload. Styled like
  the Ad Campaigns portal's filter bar (40px controls, custom arrow inside the box, focus ring, wraps at 375px).
  Filters are kept in the URL (`/admin?added_by=…&verify=1#clients`), so a filtered view can be shared;
  *Export these* exports exactly what's shown.
  - **Added by** is a dropdown of the people who actually added clients (with counts, sorted by name). Owner's request,
    30 Nov 2026: this is a filter over existing data, not a field where someone enters a person, so it isn't the
    people picker. Names come from the Yondr directory (`auth.overyondrdev.com/api/people/lookup`); the email is shown
    if the directory doesn't know the person. Picking someone shows their name, **Email <name>** and *Copy this list*
    (plain-text addresses and check issues).
  - **Email <name>** (and *Email* in the needs-verification summary) opens a ready-to-send message in a dialog; nothing
    is sent from the app and no email program opens. The message (`verifyMessage` in `public/admin-filters.js`) greets
    them by first name, says the address check couldn't confirm some of the addresses they added, asks them to reply
    confirming or correcting each one, lists each address in full, numbered, with the reason it was flagged, and
    signs off from the Yondr Christmas card team. It mentions the list's deadline only if one is set in Settings, is
    today or later, and the list is open. Client email addresses are never in it. The dialog shows the colleague's
    email (with *Copy*), *Copy message* (subject line first, then the body) and *Copy as list only*.
  - **Needs verification** = status `needs_review`: the address check flagged the address (street or postal code
    not found, or a correction was suggested and the person kept what they typed) and no admin has marked it as
    checked yet (*Mark address as checked* sets `reviewed`). "Basic check passed" (`unverified`) counts as ready, as
    on the overview. No new data: derived from the stored status. With nobody picked, it also lists each person with
    addresses to confirm (count, *Show*, *Email*). The API has the same rule: `verify=1` on `/api/clients` and
    `/api/admin/export.csv`.

## Closing registration and the digital holiday card
- **Deadline shown to staff (doesn't close the list)** (Settings) is a date shown on the staff page only; it never
  closes anything by itself.
- **Registration closes at** (Settings, date + time in Pacific Time, stored as UTC in `settings.closes_at`): from that
  moment staff can no longer add or change clients (the API returns 403; same rule as *Close the list now*), and the
  staff home `/` shows the **closed page** (`public/closed.html`): "Registration is closed", a thank-you with the
  person's own count, and **Send the digital card**. Their own list stays readable at `/list`. Admins keep full
  access: `/admin`, every client, *Who added what*, filters, verification and the CSV exports are unchanged, and
  admins can still add and edit at `/list`. Nothing happens until a closing time is set and has passed.
  `/closed-preview` shows the closed page to any signed-in person at any time.
- **Send the digital card** (closed page; owner's direction, 3 Dec 2026: streamlined, one primary action per screen,
  a live preview instead of explanations, help only behind a small "?"; 3 Dec follow-up: the hero is back, the other
  ways to share and the One / Many choice are prominent). The page is the dark-green hero ("Christmas 2026 card list",
  "Registration is *closed*", "You added N clients. Thank you!", *See the clients you added*; compact on phones), the
  heading *Send your clients the holiday card*, and a two-option selector: two large cards side by side (stacked at
  375px), **One client** / **Many clients**, with icons and a check on the selected one (ARIA tabs; arrows, Home, End):
  - **One client**: *Client* (their own clients; fills the email and "Dear <first name>") and *Email* (or type one),
    then the live email preview with a small **Edit message** (reveals first name, message, sign-off; prefilled with the
    default message and their directory name). One primary button: **Create Gmail draft**, or **Open in Gmail** when
    drafts aren't set up (staff see no setup message; admins see a one-line note in *Settings*). Right under it, always
    visible, *Or share it another way*: secondary pill buttons with icons for Open in Gmail (when drafts are on), Copy
    card, Copy link, Download animation, Download video.
  - **Many clients**: a checklist of their clients **with an email** (*Select all*), *Paste addresses* (toggle), a
    count, and the primary **Create N drafts**; *More options* holds *One draft, everyone in BCC*. When drafts aren't
    set up: **Copy addresses** (for Bcc) + **Copy card**, with one short line.
  The card link carries `?from=<name>`, shown on the card as "From <name> at Yondr" (and `?to=<first name>`, "For <name>", from the list page). Details:
  - **Open in Gmail** (works without any setup): `mail.google.com/mail/?view=cm&fs=1&to=…&su=…&body=…`, a new message
    with the client's email, the subject and the message as **plain text** with the card link (Gmail links can't carry
    HTML, so no animated picture). Links over 7,000 characters are shortened in the message only; the card link and
    sign-off are always kept (`composeUrl` in `public/gmail.js`).
  - **Create Gmail draft**: the full card (animated GIF linked to the card, *Open your card* button, the message;
    `buildEmail` in `public/holiday-email.js`, everything escaped) as a draft in the person's **own** Gmail, addressed
    to the client, with *Open the draft in Gmail*. How: Google Identity Services' token client
    (`accounts.google.com/gsi/client`, `public/gmail-auth.js`) asks Google for a short-lived token with the
    `gmail.compose` scope for the signed-in person's own account, and the browser calls the Gmail API
    (`POST gmail.googleapis.com/gmail/v1/users/me/drafts`) directly with a MIME message (multipart/alternative:
    text/plain + the HTML, UTF-8, base64; RFC 2047 subject and names; `buildMime` in `public/gmail.js`). **Nothing is
    stored or sent by this app**: the token stays in the page's memory, never reaches our server, and client data goes
    only into the person's own drafts. The app never sends email.
  - **Many clients** (`#many` opens that tab): tick clients (those without an email aren't listed; a line says how many),
    and/or paste addresses (one per line, or separated by commas/semicolons; `Name <email>` works). Addresses
    are validated and de-duplicated, with a live count (ready / not valid / duplicates). **Create N drafts** makes one
    personalised draft per person ("Dear <first name>," when the name is known), at most **200 per run**, about 2 a
    second, with progress, *Stop*, retries for Gmail's rate limits and a summary (created / skipped invalid / failed /
    not created yet). Created recipients leave the selection, so running it again carries on with the rest. A Google
    sign-in that expires mid-run stops it cleanly. Alternative (More options): **One draft, everyone in BCC** (To = the sender, no
    "Dear …", up to 100 addresses per draft).
  - **Admins** use the same page for any filtered list: *All clients* → filters (e.g. *Added by*) → **Send the card
    to these** opens `/closed-preview?scope=all&<filters>#many` on the *Many clients* tab, which loads every client and applies exactly the same
    filters (`public/admin-filters.js`). Staff asking for `scope=all` still get only their own clients (the API decides).
  - **Copy card** (rich HTML on the clipboard, to paste into Gmail or Outlook), **Copy link** and the GIF/MP4 downloads
    are under *Or share it another way*, always visible.
  - **CSP**: only the closed page (`/closed-preview`, and `/` once closed) may load `https://accounts.google.com/gsi/client`
    (script), frame/connect `https://accounts.google.com/gsi/`, its `gsi/style`, and connect to
    `https://gmail.googleapis.com` (`withGmailCsp` in `src/index.js`). Every other page keeps the strict policy.
  - **From the signed-in address (owner, 17 Dec 2026; docs/SEND-SETUP.md):** with the secret `RESEND_API_KEY` and
    `SEND_FROM_DOMAIN` (`overyondr.com`), the server sends each email through Resend from the signed-in person's own
    address (the general mailbox the card team signs in with), Reply-To the same; no Google window or Cloud setup.
    `POST /api/admin/send/email` builds the email itself (holiday-email.js, merge.js), refuses do-not-email and
    already-sent addresses and records each send (`via = 'resend'`). `/api/me` returns `sender`. Staging: the Outbox.
  - **Setup:** `GOOGLE_GMAIL_CLIENT_ID` in `wrangler.jsonc` (a plain var, not a secret; production and staging). Until
    it is set, staff get *Open in Gmail* / *Copy addresses* + *Copy card* instead, and admins see a note in Settings. The OAuth client is a
    **Web application** client in the Google Cloud project `overyondrdev-sign-in` (internal app, so no Google
    verification), with Authorized JavaScript origins `https://cards.overyondrdev.com` and
    `https://staging-cards.overyondrdev.com`, the Gmail API enabled, and `…/auth/gmail.compose` and `…/auth/gmail.send`
    on the consent screen. Step by step: [docs/GMAIL-SETUP.md](docs/GMAIL-SETUP.md).
- **Send the card to a list** (`/admin/send`, admins only: Admin → *Send the card to a list*, or *Send from a mailbox*
  on a filtered *All clients* view; owner's request, 16 Dec 2026: the marketing coordinator sends the card to a bulk
  list from a general Yondr mailbox, without Claude). One screen, four numbered steps (`public/send.html`, `send.js`):
  1. **Add your list**: a CSV / Excel file (drop or *Choose a file*), pasted cells or addresses, or *Use the card
     list* (every client with an email, with the admin filters from the address). Columns are matched automatically
     (email; first + last name or a full name; company; with or without a header row; `public/send-list.js`, reusing
     `sheet.js` and `gmail.js`). Counts: **ready / not valid / duplicates / already sent / do not email**; each count
     opens the list of who it is.
  2. **Check the email**: subject, message and sign-off (default "Warm wishes, Everyone at Yondr"), beside the real
     email (`buildEmail`) for each person, with *From* = the chosen Google account. **Merge fields** (owner, 17 Dec
     2026; `public/merge.js`): `{first name}`, `{full name}`, `{school or company}` in the subject, message and
     sign-off, added with the *+ First name / + Full name / + School or company* buttons (no braces to type). The
     default message says "…from all of us at Yondr to you and the team at {school or company}". School or company
     comes from a column called school, school name, district, school district, institution, university, college,
     academy, venue, company, organization, account… (`send-list.js`). Missing values read naturally, never a gap
     or a "{…}": "the team at / everyone at {school or company}" → "your team", "at/from/with {…}" is dropped, else
     "your team"; no first name → "Hello," and ", {first name}" is dropped. *Show* (a picker plus ‹ ›) flips through
     the real rows; step 1 says how many people have no school or company. Values are plain text, escaped by
     `buildEmail`; tokens inside a value are never expanded. The card link carries `?from=the%20team&to=<first name>`:
     the card shows "For <first name> · From the team at Yondr" (`card/card.js`, text only, at most 40 / 60
     characters). List
     emails end with a small line, *Don’t want holiday cards from Yondr? Reply and let us know.* (`OPT_OUT_LINE`). No
     tracking, no pixels.
  3. **Send a test to yourself**: required before the first real send, and again after any change to the email.
  4. **Send**: *Send now* (default; a confirmation, then one message each through `users/me/messages/send`) or
     *Create Gmail drafts instead*. About **one a second**, at most **500 per run** and **1,500 a day per mailbox**
     (Workspace allows about 2,000), progress with time left, **Stop**, retries with backoff (2, 4, 8, 16 s) for rate
     limits and server errors; an expired Google sign-in, a missing permission or Gmail's daily limit stops the run
     cleanly (`public/send-run.js`). Summary: **sent / failed / skipped / not sent yet**.
  - **Google**: the same Google Identity Services token client as drafts, asking for `gmail.send` + `gmail.compose`
    with Google's **account chooser**, so the general mailbox is picked with *Use another account*. The token stays
    in the page and goes only to Gmail.
  - **What the server keeps** (`src/send.js`, tables `card_sends`, `do_not_email`): for each message Gmail accepted,
    the address, time, list name, who ran it and the mailbox. Never a token or a message. Every run first asks which
    addresses already have the card, so a stopped or repeated run (or another admin's) carries on with the rest.
    Drafts aren't recorded, because nothing was sent.
  - **Do-not-email list** (bottom of the page): paste addresses to add; *Remove* only sets `removed_at`.
  - **Not set up** (no `GOOGLE_GMAIL_CLIENT_ID`): one line says IT needs to switch Gmail sending on, linking to
    [docs/GMAIL-SETUP.md](docs/GMAIL-SETUP.md). Lists, counts and the preview still work. Retired card: sending is off.
  - **Staging** never calls Google: *Choose the sending account* picks a fictional mailbox and each message goes to the
    **Outbox** (`POST /api/admin/send/outbox`, staging only, 404 in production; shown at `/__staging/outbox`).
  - API (admins only): `POST /api/admin/send/check`, `POST /api/admin/send/record`, `GET /api/admin/send/summary`,
    `GET|POST|DELETE /api/admin/do-not-email`. The page has the Gmail CSP (`withGmailCsp`), like the closed page.
- **The public card** is the only part of this Worker without sign-in (its HTML is sent with `no-transform`, so
  Cloudflare doesn't inject its analytics beacon, which the card's CSP would block): exactly `/holiday` and the files listed in
  `CARD_FILES` (`src/holiday.js`) under `/holiday/`, served from `card/` through the `ASSETS` binding
  (`run_worker_first`, so the Worker decides every request). Static files only, no app data or API, its own strict CSP,
  `noindex`, long cache for media. Its type is the brand's OFL fonts only (Inter Tight 600 for labels and buttons,
  Fraunces 500 for the countdown; copies of `public/fonts`): never a licensed desktop or web font such as Milling
  (205TF), whose licence allows neither a public repository nor this site. `scripts/check-fonts.mjs` (in `npm run check`)
  fails if a Milling/205TF or any other non-OFL font file is committed (font licence, 5 Dec 2026). The staff pages use
  the brand fonts from R2 behind the sign-in (Sign-in → Brand type); the card never does.
  `/holiday-preview` (the testing address) redirects there. Its address is one
  value: `CARD_PUBLIC_URL` in `wrangler.jsonc` (default `https://cards.overyondrdev.com/holiday`).
- **After the holidays: retire it, don't delete it.** Settings → *Retire the digital card*: `/holiday` becomes a short
  "This holiday card has ended" page (410), the staff home just says the list is closed, and **/admin, the exports and
  all client data keep working** (tests in `test/holiday.test.mjs` cover admin access while closed and retired).
  Untick it to bring the card back. Never delete the D1 data: Yondr Ops backs the database up nightly (and offsite
  weekly once that is set up).

## Feedback widget
The staff pages (`/`, `/list`, `/admin`, `/closed-preview`) load the Yondr feedback widget:
`<script src="https://feedback.overyondrdev.com/widget.js" data-project="cards" defer>`, with
`feedback.overyondrdev.com` in the CSP's `script-src`, `connect-src`, `img-src` and `font-src`. Its options (type
labels, "Which part?" topics, route-only private mode) are `PROFILES.cards` in Overyondrdev/yondr-feedback. Never on
the public card (`/holiday`), which keeps its own strict CSP.

## Staging and end-to-end tests
**https://staging-cards.overyondrdev.com** is the staging twin: Worker `yondr-christmas-cards-staging`, its own D1
`yondr-christmas-cards-staging`, fictional people and clients only (`src/test-people.js`). Same code and the same Yondr
sign-in as the live list, plus (only when `STAGING = "1"`, which only the `staging` environment in `wrangler.jsonc`
sets; `src/staging.js`):
- a red **STAGING · test data** ribbon on every page (the card too), `[STAGING]` in the tab title;
- **the feedback tool's staging twin** on the staff pages: `https://staging-feedback.overyondrdev.com/widget.js` instead
  of the live widget, and the CSP allows that host instead of the live one (`withRibbon`), so feedback tried on staging
  never lands in live feedback; pages are sent with `Cache-Control: … no-transform`, so Cloudflare doesn't add the
  zone's Web Analytics beacon, which the CSP would block;
- a **test sign-in** for the fictional people (owner, card-team admin, three staff), used by the end-to-end tests and
  by owners trying other roles (**Staging tools**, `/__staging/`, *Try it as someone else*);
- **open / closed / retired**: Staging tools (or `POST /__staging/state` with a CI key) switch the list between its
  three seasons, so each can be tried and tested;
- **reset**: `POST /__staging/reset` (CI key; `{"seed": true}` adds the sample clients) empties staging and recreates
  the test people. *Start again with the sample clients* does the same from the tools page.
- **the Outbox** (`/__staging/outbox`): *Send the card to a list* never calls Google on staging; each message it would
  have sent is kept in the staging-only table `staging_outbox` (emptied by every reset). Address checks still use the
  free Census / OpenStreetMap lookups.

Every change goes to staging first: deploy it there, run the end-to-end tests, try it, then merge
(overyondr-website-v1 handbook, *How we work*).
`scripts/deploy-staging.mjs` deploys `env.staging` without the `assets` block, because a Claude cloud session can't
upload Workers static assets: it bundles the card's own files into the Worker (`bundle.mjs --card`,
`src/card.generated.js`) and sends the two big email files (GIF, MP4) to the identical public copies on the live card.
Production keeps serving `card/` from its ASSETS binding (Workers Builds).
```sh
npm run deploy:staging                              # the staging Worker (scripts/deploy-staging.mjs), then the e2e run
STAGING_TEST_SESSION_KEY=... npm run e2e:staging    # Playwright (empties staging first)
STAGING_TEST_SESSION_KEY=... npm run seed:staging   # empty staging and fill it with the sample clients
```
The tests (`e2e/`): staff add, edit and remove (archive) a client while open, and an admin restores it; the admin page
(filters, needs verification, the message dialog, CSV exports, Archived, Settings); closed (closed page, *Copy card*
with clipboard access, read-only list, the API refuses changes, admins keep access); Gmail (`07-gmail`: client picker,
One / Many selector, *Edit message*, *Open in Gmail* link, *Create Gmail draft*, many drafts per person and BCC, the not-set-up fallback, an expired Google sign-in, admins' filtered
list, 375px; Google's sign-in script and the Gmail API are **mocked** in the browser, never called; `SCREENSHOT_DIR=…`
saves screenshots); send to a list (`11-send-list`: upload → counts → preview → test required → simulated send →
Stop → resume with nobody sent twice, do-not-email, staff refused, 375px); retired (`/holiday` ended, admin
and exports work); the public card loads signed out with no errors; permissions (signed out, staff, admins vs owners,
the live site refuses a test session); the layout check (below).

**Layout check** (`e2e/08-layout.spec.mjs`, helper `e2e/layout.mjs`, a byte-identical copy of the canonical overyondr-website-v1 `scripts/layout.mjs` (change it there first)): open and closed, at 375, 768 and 1280 px, the
staff home and list, the add dialog, the closed page (one client picked, many clients), the admin overview, all
clients, needs verification and settings, and the public card at each stage (pouch, card, *Before you go*, countdown,
message). Five problems are measured: horizontal scroll; text on artwork or a preview in the same card or the hero; a
heading, label, button or link clipped without an ellipsis; anything to read or press in the strip at the right edge
where the feedback tab sits (not on the public card, which has no tab); something sticking out of its card. It
measures boxes, not pixels, so it is deterministic. The rule behind it (overyondr-website-v1 handbook 13): previews
and text never overlap, and pages leave room for the feedback tab (`--tab-room` in `public/app.css`: 52 px, 40 px on
phones).

**How the test sign-in stays out of production.** A test session is an ordinary Yondr session token in its own cookie,
`yondr_test_session` (staging host only), signed with a staging-only key pair: the public key is the
`STAGING_TEST_JWK` variable of the staging environment, the private key the staging Worker secret
`STAGING_TEST_PRIVATE_JWK`. It is checked by the unchanged `src/yondr-session.js` with that public key, and only when
`STAGING = "1"`. Production has neither (`npm run check:staging` fails the build if either, or
`STAGING_OWNER_EMAILS`, ever appears in the production config), so it can't accept one; the key's `kid` differs from
the real one, only the fictional test people are accepted, and every `/__staging/` path is a 404 in production. Test
sessions come from `POST /__staging/test-login`: the tests, with a **CI key** in `X-Staging-Key` (owners create keys
on the Staging tools page; shown once, only a SHA-256 is stored, revocable), or an owner signed in with their own Google
account. Staging owners are the staging secret `STAGING_OWNER_EMAILS` (comma-separated).

**GitHub Actions:** `.github/workflows/e2e-staging.yml` runs the tests after a staging deploy, on weekday mornings
and on demand, then seeds the sample clients again. It needs one repository secret, **`STAGING_TEST_SESSION_KEY`**:
an owner opens the Staging tools page, clicks **Create a CI key**, and pastes it into GitHub → Settings → Secrets and
variables → Actions → *New repository secret*. Until then runs are skipped with a notice. Staging secrets (set once
with `npx wrangler secret put NAME --env staging`): `STAGING_TEST_PRIVATE_JWK`, `STAGING_OWNER_EMAILS`.

## Address checking (`src/address.js`)
1. Built-in rules always run: required fields, postal-code formats (US, CA, UK, MX and ~25 more), US state/ZIP
   agreement, Canadian provinces, plus safe clean-ups (state names → codes, lost ZIP leading zeros, postcode spacing).
2. Free lookups, no account or key:
   - **US**: the US Census Bureau geocoder (`geocoding.geo.census.gov`) matches the building number against official
     street address ranges and suggests the corrected street, city, state and ZIP. It retries with just the ZIP, and
     with the state the ZIP belongs to, so a wrong city or state still finds the address.
   - **Everywhere else**: OpenStreetMap Nominatim (`nominatim.openstreetmap.org`) finds the street or building and
     suggests the right postal code. If the street isn't mapped, it still checks the postal code belongs to the city.
     Nominatim's rules: at most 1 request a second (calls are queued ~1.1 s apart), an identifying User-Agent, and
     attribution ("© OpenStreetMap contributors" in the page footer and on check results).
   - These confirm an address exists. They can't confirm mail delivery or suite numbers the way USPS can.
   Results are cached in D1 for 60 days, so re-checking the same address costs nothing.
3. Optional: if the Worker secret `GOOGLE_MAPS_API_KEY` is ever set (Google Address Validation API, with USPS data
   for US addresses), Google is used instead of the free lookups.

## Run locally
```sh
nvm use                      # Node 22
npm ci
echo 'DEV_EMAIL="you@overyondr.com"' > .dev.vars     # signs you in locally; never set in production
npm run dev                  # http://localhost:8787
npx wrangler d1 execute yondr-christmas-cards --local --command \
  "INSERT INTO admins (email, role, added_at) VALUES ('you@overyondr.com', 'owner', datetime('now'))"
# Live: owners manage admins and owners on the Admins tab. Only if no owner were left would one be set with the same
# command against --remote (owner's say-so only).
```
`npm test` runs the unit tests; `npm run verify` runs everything CI runs.

## Deploying
- **Normal path:** merge to `main`. Workers Builds (Cloudflare dashboard → Workers & Pages → yondr-christmas-cards →
  Settings → Builds) runs `npm ci`, `npm run build` and `npx wrangler deploy` from the repo root.
- **Emergency / manual:** `npx wrangler deploy` from a clean checkout of `main` (needs Cloudflare access).
- **Roll back:** dashboard → yondr-christmas-cards → Deployments → pick the previous version → *Deploy*, or
  `npx wrangler rollback`.
- The database schema is applied automatically on the first request. Settings, admins and clients live in D1 and are
  unaffected by deploys.
- Secrets: `OPS_HEALTH_TOKEN` (Yondr Ops' deep check, above; `npx wrangler secret put OPS_HEALTH_TOKEN`).
  `GOOGLE_MAPS_API_KEY` is optional (Worker secret, set in the dashboard). `GOOGLE_GMAIL_CLIENT_ID`
  is a plain var (public by design), see *Send the digital card*.

### Brief hiccups (`src/resilience.js`)
D1 and the static-assets binding sometimes fail for a moment (the Asset Library saw a D1 "internal error" on 4 Dec 2026).
- The schema check is retried three times; on ordinary requests a failing check is logged and the request carries on.
- Essential reads retry briefly: the role lookup, the "list closed" settings, every `GET /api/*`, the "retired" switch
  and the card's files on `/holiday` (if the switch still can't be read, the card is shown).
- Changes (POST/PUT/DELETE) are never retried, so a client is never added twice. Bookkeeping never fails them: the
  activity feed, "last seen", the remembered department, an upload's row count and the address-check cache.
- The pages retry a `GET` twice on a network error or 5xx; if it still fails they say so with **Try again** (never an
  empty list). Anything unexpected is a calm page with *Try again* (JSON for the API), not the runtime's error page.

## Auto-fix

Yondr Ops can fix **objective bugs** reported with the feedback widget, and build what an **owner** asks for with
**Implement** in the feedback tool, automatically: Ops opens a GitHub issue labelled `autofix`, the `autofix.yml`
workflow lets Claude Code edit files and run `npm run verify` (syntax, secret scan, staging guard, tests, Worker
bundle), and a separate step checks the change mechanically (at most 10 files and 200 lines; no binaries) before it
opens a pull request. `autofix-guard.yml` checks it again and tells Ops; `autofix-report.yml` tells Ops when it merged
or its CI failed.

- **Never changed automatically:** sign-in and its public paths (`src/index.js`, `src/auth.js`, the session copy),
  `src/ops-roles.js`, `src/ops-health.js`, the schema (`src/schema.js`, `schema.sql`), staging and its fictional
  people, `scripts/` (incl. the address template), `e2e/`, Wrangler/CI config, dependencies and the tests of those
  areas.
- **Nothing goes live without an owner:** each pull request waits for **Approve and publish** in Ops
  (ops.overyondrdev.com → Auto-fixes). Staging first: try the branch on staging (`npm run deploy:staging` on the
  `autofix/ops-<id>` branch) before approving; Ops asks the owner to confirm that.
- **After the merge:** Workers Builds deploys the merge; Ops watches that build and the site, and reverts
  automatically if anything breaks.
- **Set-up (owner):** the org secrets `OPS_INGEST_TOKEN`, `ANTHROPIC_API_KEY` and `AUTOFIX_PR_TOKEN` and the org
  variable `AUTOFIX_ACTORS` must include this repository; until then the workflow does nothing. Details, security and
  the full flow: `Overyondrdev/yondr-ops` README "Auto-fix"; the owner's rules: overyondr-website-v1
  docs/OPERATIONS.md §6.3 and handbook 07.

## Files
| Path | What |
| --- | --- |
| `src/index.js` | Worker entry: sign-in redirects (`/auth`, old `/signin`), `/api/*`, and the bundled pages in `public/` |
| `src/api.js` | JSON API (clients, bulk check/save, admin) |
| `src/address.js` | Address rules, Census / OpenStreetMap lookups, optional Google |
| `src/auth.js` | Who is signed in (the Yondr session; `DEV_EMAIL` locally) |
| `src/yondr-session.js` | Shared Yondr sign-in cookie check (copy of the auth service's `session.js`) |
| `src/yondr-fonts.js`, `public/yondr-type.css` | The brand type (unchanged copies of overyondr-website-v1 `scripts/shared/`): `/fonts/205tf-*` from R2, signed in only |
| `src/schema.js` / `schema.sql` | D1 tables (applied automatically) |
| `src/holiday.js` | The public digital card: exact public paths, its headers, the retired page |
| `src/resilience.js` | Brief retries for reads; non-essential steps that never fail a request |
| `src/staging.js`, `src/test-people.js` | The staging twin (only with `STAGING = "1"`): test sign-in, reset, state switch, ribbon, Staging tools |
| `scripts/check-staging.mjs`, `scripts/staging-rules.mjs` | Guard: no staging settings in production; staging shares nothing with it |
| `e2e/` | End-to-end tests against staging (Playwright) |
| `card/` | The digital card (static site, served at `/holiday`), the email GIF, poster and MP4 |
| `public/closed.html`, `closed.js`, `holiday-email.js`, `closing.js` | The closed page, the email builder, Pacific-time helpers |
| `public/send.html`, `send.js`, `send-list.js`, `merge.js`, `send-run.js`, `src/send.js` | Send the card to a list (`/admin/send`): the page, list reading, merge fields, the send runner and its caps, what the server records |
| `docs/GMAIL-SETUP.md` | Click-by-click Google Cloud setup for Gmail sending (owner or IT) |
| `public/gmail.js`, `public/gmail-auth.js` | Gmail: address parsing, compose link, MIME drafts, the draft runner; the browser-only Google token |
| `public/` | Pages, scripts, styles, fonts, brand files and the address spreadsheet (bundled by `scripts/bundle.mjs`) |
| `scripts/make-template.py` | Rebuilds `public/yondr-christmas-card-list.xlsx` (needs openpyxl) |
| `test/` | Unit tests (`node --test`) |

## Tour

The staff page's tutorial (owner, 13 Dec 2026; handbook 13 "Tours"): the platform's one tour, `public/yondr-tour.js` and `yondr-tour.css`, **vendored unchanged** (CI compares them with overyondr-website-v1; Cards doesn't use the UI kit, but the files are self-contained), replacing the three-slide guide (`users.tutorial_done_at` and `POST /api/tutorial` stay for open pages, unused). Shown **once, on a person's first visit** (not when the list is closed to them), tracked by login in D1 (`tour_progress`; `GET`/`POST /api/tour`, `src/tour.js`); Skip and Escape count as seen; **See how it works** replays it. The spreadsheet routes the guide described are on the page itself (the sheet panel and the empty list).

| # | Who | Title | Text |
| --- | --- | --- | --- |
| 1 | everyone | Add your clients | Add one person at a time, or upload our address spreadsheet. |
| 2 | everyone | Your list | Only you and the card team see it. Fix anything marked Needs a look. |
| 3 | card team (admins) | For the card team | Admin has everyone’s clients, the deadline and the export. |

A new feature: a step with `since: TOUR_VERSION + 1` and a bumped `TOUR_VERSION` (people who saw the tour get a mini
tour of only the new steps, once); `major: false` keeps it out of the full tour (put its text in Help). Staging resets
empty `tour_progress`, so test people start fresh; the tour's end-to-end spec covers the first visit, Skip, replay, the
mini tour after a version bump, a role step and the phone bottom card; other specs switch it off
(`localStorage['yondr-tour.off'] = '1'`).
