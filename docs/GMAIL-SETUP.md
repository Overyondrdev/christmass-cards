# Switch on Gmail sending for the Christmas card list

**Who this is for:** the owner or Yondr IT, once. About 10 minutes in the Google Cloud console.

**What it turns on:** on https://cards.overyondrdev.com

- **Admin → Send the card to a list** (`/admin/send`): the card team sends the digital card to a list, one personal
  email each, from a Yondr Gmail mailbox.
- **Create Gmail draft** on the staff send page.

Until this is done, the send-to-a-list page shows the line "Gmail sending isn't switched on yet", and staff see "Open
in Gmail" instead of drafts.

**What you hand back:** one **client ID**, a long value ending in `.apps.googleusercontent.com`. It is **not a
secret**: every browser that opens the page receives it. **Never** send or use the **client secret**. This app
doesn't need it.

---

## 1. Open the right project

1. Go to https://console.cloud.google.com and sign in with your Yondr Google account.
2. At the top left, click the project picker and choose **overyondrdev-sign-in**.

## 2. Turn on the Gmail API

1. Left menu: **APIs & Services → Library**.
2. Search for **Gmail API**, click it, then click **Enable**. If it says **Manage**, it is already on.

## 3. Check the consent screen is Internal, and add the two Gmail permissions

1. Left menu: **Google Auth Platform** (older consoles: **APIs & Services → OAuth consent screen**).
2. **Audience**: **User type** must be **Internal**. With Internal, only @overyondr.com accounts can use it and
   Google does not need to verify the app.
3. **Data Access** (older consoles: **Edit app → Scopes**): click **Add or remove scopes**.
4. In **Manually add scopes**, paste these two lines and click **Add to table**:
   ```
   https://www.googleapis.com/auth/gmail.send
   https://www.googleapis.com/auth/gmail.compose
   ```
5. Make sure both are ticked, then click **Update**, then **Save**.

## 4. Create the Web client ID

1. **Google Auth Platform → Clients** (older consoles: **APIs & Services → Credentials → Create credentials → OAuth
   client ID**). Click **Create client**.
2. **Application type:** **Web application**.
3. **Name:** `Christmas Cards – Gmail`.
4. **Authorised JavaScript origins:** click **Add URI** twice and enter exactly these (no slash at the end):
   ```
   https://cards.overyondrdev.com
   https://staging-cards.overyondrdev.com
   ```
5. **Authorised redirect URIs:** leave empty.
6. Click **Create**.
7. Copy the **Client ID**. Ignore the client secret: don't download it, don't share it.

> If the project already has a Web client for the Christmas cards (made for Gmail drafts), you can reuse it instead of
> creating a new one. Open it and check the two origins above are listed.

## 5. Hand over the client ID

Send the client ID to whoever manages overyondrdev.com. Chat is fine, because it isn't secret. They put it in
`wrangler.jsonc` as `GOOGLE_GMAIL_CLIENT_ID`, in both `vars` and `env.staging.vars`, then deploy. Nothing else changes.

## 6. The general mailbox

The card is sent **from whichever Google account is chosen on the page**. To send from a general address (for
example a shared "hello@" style mailbox):

- It must be a **Google Workspace user account with Gmail**, not a Google Group, because a group can't sign in.
- The person sending needs to be able to **sign in to that account** (its password and 2-step verification).
- On the page: **Choose the sending account → Use another account**, then sign in to the mailbox and click **Allow**.

Google Workspace allows about **2,000 emails a day** from one account. The page stops at **1,500 a day** from one
mailbox and **500 per run**, to leave room for the mailbox's own mail.

## 7. Check it works

1. Open https://cards.overyondrdev.com/admin/send. The "isn't switched on yet" line should be gone.
2. **Choose the sending account**, then **Send me a test**. The test arrives in your own inbox.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "Gmail sending isn't switched on yet" | The client ID isn't deployed yet (step 5). |
| Google says **Error 400: redirect_uri_mismatch** or **origin not allowed** | The JavaScript origins in step 4 don't exactly match `https://cards.overyondrdev.com`. Check for a missing `https://` or a slash at the end. |
| Google says **access blocked: this app's request is invalid** or **admin policy** | In the Google Admin console (admin.google.com) → **Security → Access and data control → API controls → Manage third-party app access**, find the client ID and set it to **Trusted**. |
| "Tick the Gmail permission in the Google window" | In the Google window, tick **both** Gmail boxes before clicking Continue. |
| "Gmail's daily sending limit for this mailbox is reached" | Send the rest tomorrow. Press **Send** again with the same list: people who already have the card are skipped. |

## What the app does and doesn't do (for IT's records)

- The Google sign-in runs in the browser only (Google Identity Services). The access token lasts about an hour, stays
  in the page's memory, and is sent only to `gmail.googleapis.com`. It never reaches the app's server.
- The server records, for each card sent: the recipient's address, the time, the list name, who ran the send and which
  mailbox it went from. That record stops anyone getting the card twice. It never stores message bodies or tokens.
- No tracking pixels or open tracking. Each email ends with "Don't want holiday cards from Yondr? Reply and let us
  know." Those addresses go on the page's **do-not-email list**.
- The staging copy (staging-cards.overyondrdev.com) never calls Google: its sends go to a test Outbox.
