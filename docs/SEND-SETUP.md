# Send the card from the general mailbox (no Google Cloud)

**Owner's decision, 17 Dec 2026:** the card team signs in to cards.overyondrdev.com with the general Yondr mailbox
(a normal @overyondr.com Google Workspace account) and **Send the card to a list** sends every card **from that
address**. Nobody changes anything in Google Cloud. The server sends each email through **Resend** (the platform's
email service), From and Reply-To the signed-in address, so replies come back to the general mailbox.

For Resend to send as an @overyondr.com address, **overyondr.com is verified in Resend once**: a few DNS records at
the domain's DNS host (Squarespace). They only *add* sending permission for Resend. They don't change the MX records,
so the existing Google mail keeps working exactly as before.

## 1. Add the domain in Resend (owner, 5 minutes)

1. Sign in at **resend.com** → **Domains** → **Add domain** → `overyondr.com` (region: North Virginia, us-east-1).
2. Resend shows the records to add: usually a **TXT** `resend._domainkey` (DKIM), and for the `send` subdomain an **MX**
   and a **TXT** (SPF for Resend's bounce address). Keep that page open.

## 2. Add the records at Squarespace (whoever manages overyondr.com's DNS)

1. Squarespace → **Domains** → `overyondr.com` → **DNS** → **Custom records** → **Add record**, once per record from
   step 1, copied exactly (Host, Type, Priority for the MX, Value).
2. **Don't** change or delete any existing record (MX, SPF on the root `@`, DMARC, Google verification): only add.
3. Back in Resend, click **Verify**. It can take from minutes to a few hours.

## 3. A sending key for the card site (owner)

1. Resend → **API Keys** → **Create API key**: name `yondr-christmas-cards`, permission **Sending access**, domain
   `overyondr.com`.
2. Cloudflare → **Workers & Pages** → `yondr-christmas-cards` → **Settings** → **Variables and Secrets** → **Add** →
   type **Secret**, name `RESEND_API_KEY`, paste the key → **Deploy**. Never paste it into chat, email or the repo.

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
