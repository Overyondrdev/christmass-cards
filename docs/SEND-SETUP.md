# Send the card from the general mailbox (no Google Cloud)

**Status (17 Dec 2026): done.** overyondr.com is verified in Resend (records `resend._domainkey` TXT, `send` and `rsend`
CNAMEs at GoDaddy; nothing else in the zone changed), the production key `yondr-christmas-cards-overyondr` (sending access,
overyondr.com only) is the `RESEND_API_KEY` secret, and `SEND_FROM_DOMAIN` is `overyondr.com`.

**Owner's decision, 17 Dec 2026:** the card team signs in to cards.overyondrdev.com with the general Yondr mailbox
(a normal @overyondr.com Google Workspace account) and **Send the card to a list** sends every card **from that
address**. Nobody changes anything in Google Cloud. The server sends each email through **Resend** (the platform's
email service), From and Reply-To the signed-in address, so replies come back to the general mailbox.

For Resend to send as an @overyondr.com address, **overyondr.com is verified in Resend once**: a few DNS records at
the domain's DNS host (**GoDaddy**: overyondr.com's nameservers are `ns21`/`ns22.domaincontrol.com`; the website itself is on Squarespace). They only *add* sending permission for Resend. They don't change the MX records,
so the existing Google mail keeps working exactly as before.

## 1. Add the domain in Resend (owner, 5 minutes)

1. Sign in at **resend.com** → **Domains** → **Add domain** → `overyondr.com` (region: North Virginia, us-east-1).
2. Resend shows the records to add (17 Dec 2026): a **TXT** `resend._domainkey` (DKIM) and two **CNAME**s, `send` and
   `rsend` (Resend's return path). None is on the root, so the existing SPF, DMARC and MX records stay as they are.
   Keep that page open.

## 2. Add the records at GoDaddy (whoever manages overyondr.com's DNS)

1. GoDaddy → **My Products** → `overyondr.com` → **DNS** → **Add New Record**, once per record from step 1, copied
   exactly (Type, Name, Value). Name is only the sub-name (`resend._domainkey`, `send`, `rsend`).
2. **Don't** change or delete any existing record (MX, SPF on the root `@`, DMARC, Google verification): only add.
3. Back in Resend, click **Verify**. It can take from minutes to a few hours.

## 3. A sending key for the card site (owner)

1. Resend → **API Keys** → **Create API key**: name `yondr-christmas-cards`, permission **Sending access**, domain
   `overyondr.com`.
2. Cloudflare → **Workers & Pages** → `yondr-christmas-cards` → **Settings** → **Variables and Secrets** → **Add** →
   type **Secret**, name `RESEND_API_KEY`, paste the key → **Deploy** (this replaces the older `christmas-cards` key,
   which is for overyondrdev.com). Never paste it into chat, email or the repo.
3. Then set `SEND_FROM_DOMAIN` to `"overyondr.com"` in `wrangler.jsonc` and deploy (it is `""`, off, until now).

## 4. The general mailbox can use the card team page

The general account must be a card admin: **cards.overyondrdev.com/admin** → Card team → add the general address
(owners can). Then the card team member signs out of their own account and signs in with the general one.

## 5. Check it works

1. Signed in as the general address, open **cards.overyondrdev.com/admin/send**: the Gmail note is gone and the
   preview says **From** the general address.
2. Add a short list, **Send me a test**: it arrives in the general mailbox's own inbox, from itself.

## Volume

Resend's free plan sends **100 emails a day** (3,000 a month). A bigger list needs a paid plan (Pro: 50,000 a month)
before sending; the page also stops at 1,500 a day and 500 per run from one address.

## What it records

For each card: the recipient's address, the time, the list name, who sent it and the From address (`card_sends`,
`via = 'resend'`). No message bodies. The do-not-email list and "already sent" are checked on the server before each
email.
