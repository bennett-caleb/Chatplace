# ChatPlace

ChatPlace is a browser-based community chat with Supabase email authentication, shared live messages, online presence, rank applications, a shop, and staff tools. New accounts can register from the public link and start as Members.

## Set up the backend

1. Create a Supabase project.
2. In its SQL Editor, run the complete [`supabase/schema.sql`](./supabase/schema.sql). This creates the tables, signup profile trigger, Realtime publication, avatar bucket, row-level security policies, and server-side RPCs.
3. In Supabase **Project Settings → API**, copy the Project URL and the **publishable** key (the legacy anon key is also supported) into [`config.js`](./config.js). Both values are intentionally public browser configuration. **Never** put a service-role key in the site or repository.
4. In Supabase **Authentication → URL Configuration**, set the Site URL to `https://bennett-caleb.github.io/Chatplace/` and add `https://bennett-caleb.github.io/Chatplace/**` to the redirect URL allow-list. Enable email/password sign-up. If email confirmation is on, use that same Pages URL as the email confirmation redirect.
5. Caleb should create an account using the display name `Caleb Bennett`. After verifying the email, promote that exact account once in the SQL Editor, replacing the email below:

   ```sql
   update public.profiles
   set rank = 'Founder'
   where username = 'Caleb Bennett'
     and id = (select id from auth.users where lower(email) = lower('CALEB_EMAIL_HERE'))
     and rank = 'Member';
   ```

   This privileged bootstrap step is intentionally not exposed in the public app. Afterward, Manager and higher ranks approve rank applications; staff permissions and rank changes are enforced by database functions and row-level security, not client-side checks.

## Publish a public link with GitHub Pages

1. Make sure the project files and `.github/workflows/deploy-pages.yml` are committed to the `main` branch.
2. On GitHub, open the repository **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **GitHub Actions**.
4. Open the **Actions** tab and wait for **Deploy ChatPlace to GitHub Pages** to finish successfully.
5. The public website address is `https://bennett-caleb.github.io/Chatplace/`. Anyone with the link can sign up. Do not share database admin keys.

GitHub Pages serves the static frontend; Supabase hosts authentication, database, avatar storage, and Realtime chat. Before launch, make sure [`config.js`](./config.js) has the Supabase Project URL and public publishable key. These browser configuration values are not secrets. Never publish a service-role key.

## Run locally

After configuring Supabase, serve the repository over HTTP (ES modules and auth redirects do not work from a `file://` URL):

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000` and add `http://localhost:8000/**` to Supabase's redirect URL allow-list.

## Server-enforced rules

- Every new account receives Member rank; the browser cannot update rank, status, currencies, or chatpoints directly.
- Only Managers and above can approve or decline rank applications. An applicant cannot approve their own application, and approvals must raise the applicant's rank.
- Active Moderators and higher can warn, mute, ban, or terminate lower-ranked members. Mutes last 24 hours; bans and terminations block chat access.
- Chat writes require an active, unmuted account, are limited to 1 message per second, and award chatpoints in a database trigger.
- `/staffnotice` requires Moderator rank or higher; `/announce` requires Manager rank or higher, with matching server-side checks.
- Shop purchases and currency changes happen transactionally in the database.
- Profile photos are limited to 2 MB and stored in each member's own avatar folder.

The Supabase publishable key is public by design; row-level security and restricted database functions are the security boundary. Do not disable RLS or add a service-role key to frontend configuration.
