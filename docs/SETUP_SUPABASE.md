# Setting up uploads and review (Supabase)

About 15 minutes, once. After this, recordings upload from the capture app,
you review them on the review page, and `python -m signbridge sync` brings
accepted ones into your dataset.

Supabase's dashboard changes from time to time; if a label below doesn't
match exactly, look for the nearest equivalent.

## 1. Create the project
1. Sign up at **supabase.com** (free plan) and click **New project**.
2. Name: `signbridge`. Choose a strong database password and save it in your password manager.
3. **Region:** pick the region closest to Nigeria that the list offers, and note its name. Contributors are told which region stores their recordings (step 6).
4. Wait a minute or two for the project to start.

## 2. Create the tables and rules
1. Open **SQL Editor → New query**.
2. Run each file in `platform/supabase/migrations/`, oldest first: paste the whole file, click **Run**, then the next:
   1. `20261129000000_contributions.sql`
   2. `20261129010000_reviewer_invites.sql`
   3. `20261130000000_grants.sql`
   4. `20261130010000_review_team_fix.sql`
3. It should finish with "Success". Running it again is harmless.

This creates the recordings table, the reviewers list, the private file
storage, and the rules for who may see and do what.

## 3. Allow anonymous sign-ins (for contributors)
In **Authentication**, find the sign-in providers settings and turn on
**Anonymous sign-ins**. Contributors then get a private account per phone
without giving a name, email or phone number. Keep the **Email** provider on;
reviewers sign in with it.

## 4. Tell Supabase where the review page lives
In **Authentication → URL Configuration**:
- **Site URL:** `https://abiodun-amos.github.io/SignBridge/review/`
- **Redirect URLs:** add the same address.

Sign-in emails then bring reviewers back to the review page.

## 5. Copy the two public values
In **Project Settings → API** (or **API Keys**), copy:
- the **Project URL** (`https://….supabase.co`)
- the **anon** / **publishable** key

Both are meant to be public: they ship to every browser, and the rules
from step 2 protect the data. Send them to Claude, or paste them into
`capture/js/config.js` yourself.

**Never share or commit the `service_role` / secret key.** It bypasses
every rule. It is only for `sync`, on your own computer (step 8).

## 6. Fill in config.js
`capture/js/config.js`:
```js
export const SUPABASE_URL = "https://xxxx.supabase.co";
export const SUPABASE_ANON_KEY = "eyJ… or sb_publishable_…";
export const DATA_REGION = "the region you chose in step 1";
export const CONTACT = "an email address contributors can write to";
```
Commit and push. GitHub Pages updates in about a minute.

## 7. Make yourself the admin (once) and add reviewers
Contributors never do this: they just record. This is only for the people
who approve recordings.

**You, once:**
1. Make sure all four files from step 2 have been run.
2. Open `https://abiodun-amos.github.io/SignBridge/review/`, enter your email and open the sign-in link it sends.
3. The page shows one line of SQL under "Setting up SignBridge yourself?". Run it in the **SQL Editor**, then reload the page.

**Everyone after you, with no SQL:** on the review page, open **Review team**,
type their email and press **Add reviewer**. They open the review page,
sign in with that same email, and can review straight away. **Remove**
takes access away. Ideally add Deaf NSL signers.

## 8. Bring accepted recordings into your dataset
In PowerShell, from the project folder (the secret key comes from the same
API settings page; keep it out of files):
```powershell
$env:SUPABASE_URL = "https://xxxx.supabase.co"
$env:SUPABASE_SERVICE_KEY = "<service_role / secret key>"
python -m signbridge sync --data data/
```
Run it whenever you want new accepted recordings. It also removes local
copies of anything a contributor deleted or a reviewer un-accepted.

Someone lost their phone and wants their data gone?
```powershell
python -m signbridge delete-signer c_3f9a1b2c4d5e --data data/
```

## Before inviting the public
- Have the consent text (`docs/consent/v2.md`) and the overseas storage reviewed against the Nigeria Data Protection Act 2023.
- Consider turning on CAPTCHA protection for sign-ins (in the Authentication settings), so automated sign-ups can't flood the queue.
- The free plan's storage holds roughly 20,000 recordings at about 50 KB each.
