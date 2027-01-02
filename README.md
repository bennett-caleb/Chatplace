# ChatPlace

ChatPlace is a browser-based community chat with username-and-password sign-in, live messages, replies, image/GIF sharing, private messages, friends, rank applications, a shop, and a server-backed Tycoon game with separate Bosses, Upgrades, and Pets areas. It also includes fishing, memory match, Klondike Solitaire, community links and boards, and staff tools. New accounts can register from the public link and start as Members.

## Publish a public link with GitHub Pages

1. Make sure the project files and `.github/workflows/deploy-pages.yml` are committed to the `main` branch.
2. On GitHub, open the repository **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **GitHub Actions**.
4. Open the **Actions** tab and wait for **Deploy ChatPlace to GitHub Pages** to finish successfully.
5. The public website address is `https://bennett-caleb.github.io/Chatplace/`. Anyone with the link can sign up. Do not share database admin keys.

GitHub Pages serves the static frontend; Supabase hosts authentication, database, avatar storage, and Realtime chat. Before launch, make sure [`config.js`](./config.js) has the Supabase Project URL and public publishable key. These browser configuration values are not secrets. Never publish a service-role key.

The site is publicly reachable, but username-only accounts have no email verification or password recovery. Keep it to a small trusted group until you add signup abuse protection and decide how members can safely recover accounts.

## Run locally

After configuring Supabase, serve the repository over HTTP (ES modules do not work from a `file://` URL):

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000`.

## Server-enforced rules

- Every new account receives Member rank; the browser cannot update rank, status, or currency balances directly.
- Rank ladder: Member → Homie → Right Hand Man → GF → VIP → Moderator → Admin → Manager → Advisor → Co-Founder → Founder. Members apply for higher ranks; Manager and above can approve or decline, and applicants cannot approve their own applications. Advisors assist the Founder. Admins can delete channels except `#general` and `#staffchat`; only Founders can manually assign ranks.
- Founders can manually assign any rank, including Founder, to another active member. These changes are logged, and any pending rank application for that member is declined.
- Active Moderators and higher can warn, mute, ban, or terminate lower-ranked members. Timed mutes can last 1 minute to 7 days and timed bans 1 minute to 30 days; staff can use `/unmute username reason` and `/unban username reason` to lift them early. The chat commands use durations such as `/mute username 30m reason` or `/ban username 2d reason`. Permanent bans and terminations block chat access.
- Chat writes require an active, unmuted account, are limited to 1 message per second, and award gems in a database trigger. `/pay <member|self> <amount> <coins|gems>` transfers your own balance; each payment is limited to 1,000,000. Co-Founder and Founder ranks can grant gems to themselves.
- Cosmetic loadouts are saved in the inventory table and changed through a server-checked equip function. Members can equip one title, one name color, one name effect, and up to three tags.
- Advisors and higher can save a personal title, title color, name-effect style, and effect color. The SQL function enforces rank eligibility, and the shop includes additional Advisor+ exclusive titles and effects.
- Advisors and above can run `/lockchat` or use the Staff Room control to pause public chat. While paused, all public channels are read-only and staff can continue in the private `#staffchat` channel; database permissions enforce both the lock and staff-only access.
- Founders can enable emergency lockdown from the Staff Room with a required reason and explicit confirmation. During lockdown, normal member writes are blocked by database checks; authenticated members see a read-only safety notice, while Founders can unlock the site or disable a compromised lower-ranked account. Disabling an account bans it and writes an audit record but does not delete data or revoke its Supabase Auth session.
- Each channel keeps only its most recent 60 messages. Incoming realtime messages update the message list without rebuilding the composer, preserving text you are currently typing.
- `/hi` shows a large live rank-styled greeting to everyone online. Supabase enforces one use per member every 24 hours; `/hi preview` shows your own style without using the cooldown.
- Replying to a message shows a quoted preview in the thread. Chat only follows new messages if you were already near the bottom, so sending while reading older messages preserves your position.
- Active members can send public chat images and GIFs (5 MB maximum); uploads use private storage and signed links. Private conversations are limited to the sender and recipient, and DM attachments also use private storage with signed links.
- Friend requests, accept/decline controls, and private conversations are available from the Friends & DMs page and member profiles.
- Members can select a personal chat background. Managers and above can edit the community rules; Admins and above can delete channels except `#general`.
- Tycoon actions refresh only the current member's balance and Tycoon status instead of reloading the full community.
- Members can delete their own messages. Moderators and higher can delete messages from lower-ranked members; the database checks these permissions.
- Private notifications are generated for moderation actions and reviewed rank applications, and are delivered live while members are online.
- Members can write a 280-character public bio and view profiles by selecting a member's name in chat.
- `/staffnotice` requires Moderator rank or higher; `/announce` requires Manager rank or higher, with matching server-side checks.
- The Staff Room command reference is shown to Co-Founder and Founder ranks. It documents the current slash commands; emergency lockdown and compromised-account disabling remain Founder-only Staff Room controls.
- Shop purchases and currency changes happen transactionally in the database.
- Tycoon income accrues every second (capped at 5 hours, or 24 hours with the optional expansion). Upgrades increase income and boss damage; levels and XP unlock titles. Upgrade purchases, level progression, and cooldown-limited boss rewards are validated and credited by Supabase, not the browser. The leaderboard includes gems and coins.
- Tycoon has 50 boss tiers, with separate income, damage, luck, and reward upgrades. Each path has 70 levels, or 170 with the optional expansion. Mining is marked as coming soon.
- Tycoon also has 50 coin-purchased businesses. Business ownership, purchases, and passive income settlement are handled by server-side database functions.
- Tycoon has separate Bosses, Upgrades, and Pets tabs. The optional expansion migration adds coin-purchased income-boosting pets, permanent prestige multipliers, VIP+ daily rewards, 24-hour offline income, and 170 levels for each upgrade path.
- The shop includes additional collectible tags and titles, name colors, and animated name effects. Reduced-motion preferences disable animations.
- Games includes browser-playable Klondike Solitaire, Fishing for server-awarded coins, and Memory Match. Members can suggest HTTPS game or website links; Managers and above review them before publication.
- Members can submit suggestions; Managers and above review them and publish updates visible to the community.
- Profile photos are limited to 2 MB and stored in each member's own avatar folder.
- Login uses a generated, non-deliverable Supabase email alias; real email addresses are not collected. Forgotten passwords cannot be recovered by users.

The Supabase publishable key is public by design; row-level security and restricted database functions are the security boundary. Do not disable RLS or add a service-role key to frontend configuration.
