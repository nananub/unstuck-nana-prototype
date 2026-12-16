# Inktrigue

> **Name change:** the browser storage keys (`unstuck-…`) and the Supabase table (`unstuck_events`) keep the project’s old name on purpose, so saved stories, settings and existing stats keep working.

A story-writing workshop: a timeline story map, a Worldbuilding section for characters, places and world rules, and AI that finds plot holes, suggests ideas and lists the characters in your notes.

The project has two parts:

- **Website:** `index.html`, `writer-desktop.html` and `writer-phone.html`.
- **Backend:** `server.js`. It serves the website, forwards AI requests to Google Gemini or OpenAI (the API key is stored only on the server, so visitors never see it), and records anonymous usage stats for the admin page.
- **Admin page:** `admin.html`, shown at `/admin` after logging in with the admin password.

## Run it on your computer

1. Install [Node.js](https://nodejs.org) (version 18 or newer). There are no other packages to install.
2. Get a free Gemini API key at [Google AI Studio](https://aistudio.google.com/app/apikey).
3. Make a copy of `.env.example` named `.env` (in VS Code: right-click → Copy, Paste, then rename). Open `.env` and replace `paste-your-key-here` with your key:
   ```
   GEMINI_API_KEY=your-real-key
   ```
4. In a terminal in this folder, run:
   ```
   npm start
   ```
5. Open **http://localhost:3000**. The **✦ AI** button in the top bar turns gold when the AI is on.

VS Code's Live Server can't run the backend. If you open the files with Live Server, the site works but the AI only runs if you paste your own key in **✦ AI → Use your own key instead**.

## Put it online with Render

1. Push this folder to a GitHub repository. `.env` is listed in `.gitignore`, so your key is never uploaded.
2. On [Render](https://render.com), choose **New → Web Service** and connect the repository.
3. Use these settings:
   - **Runtime:** Node
   - **Build command:** `npm install`
   - **Start command:** `npm start`
4. Under **Environment**, add `GEMINI_API_KEY` with your key and `ADMIN_PASSWORD` with a password for the admin page. For stats that survive restarts, also add `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (see **Admin page and stats** below). You can also add `GEMINI_MODEL` (default `gemini-3.8-flash`) and `RATE_LIMIT_PER_MINUTE` (default 20 AI requests per visitor per minute).
5. Deploy and open the `onrender.com` address Render gives you.

Free Render services go to sleep when nobody uses them, so the first visit after a break can take a little while to load.

### Keeping the GitHub Pages site instead

If the website stays on GitHub Pages and only the backend runs on Render:

1. In `writer-desktop.html` and `writer-phone.html`, set `const AI_SERVER = 'https://your-app.onrender.com';`.
2. On Render, add `ALLOWED_ORIGINS=https://aellanguyen.github.io`.

## Choosing the AI: Gemini or OpenAI

The server works with either provider. Set `AI_PROVIDER` in `.env` (locally) or in Render's **Environment** settings:

| | Google Gemini | OpenAI (GPT-6 Luna) |
|---|---|---|
| `AI_PROVIDER` | `gemini` | `openai` |
| Key setting | `GEMINI_API_KEY` | `OPENAI_API_KEY` |
| Model setting (optional) | `GEMINI_MODEL` (default `gemini-3.8-flash`) | `OPENAI_MODEL` (default `gpt-6-luna`) |
| Cost | Free tier with daily limits | Paid per use; needs credit on the OpenAI account |
| Get a key | [Google AI Studio](https://aistudio.google.com/app/apikey) | [OpenAI API keys](https://platform.openai.com/api-keys) |

To switch to OpenAI on Render:

1. Create an API key at platform.openai.com and add credit under **Billing**.
2. In Render → **Environment**, add `OPENAI_API_KEY` (your `sk-…` key) and set `AI_PROVIDER` to `openai`.
3. Click **Save, rebuild, and deploy**. The log should say `AI is on (OpenAI, model gpt-6-luna)`.

To go back to Gemini, set `AI_PROVIDER` to `gemini`. Both keys can stay saved. The ✦ AI settings dialog shows which provider and model the server is using.

## Languages: English and Tiếng Việt

The **EN / VI** buttons in the top bar switch the whole interface between English and Vietnamese. The choice is remembered, and browsers set to Vietnamese start in Vietnamese. On phones, only the language you can switch to is shown.

- Only interface text is translated. Story notes stay exactly as written, and saved data (such as character roles) is stored the same way in both languages.
- The AI answers in the chosen language, but quotes evidence from your notes word for word.
- Click stats on the admin page are recorded in English in both languages.
- Translations live in `writer-desktop.html`: the `VI` list holds fixed text and `VI_PATTERNS` holds text with numbers or names in it. To add a translation, add the English text and its Vietnamese version to `VI`. Remember to copy the changes to `writer-phone.html` too.

## Admin page and stats

Open **/admin** on your site (for example `https://your-app.onrender.com/admin`). The browser asks for a login: type anything as the username and your `ADMIN_PASSWORD` as the password.

The admin page shows:

- **Totals:** visitors, visits, page views, clicks, AI requests (and failures), phone vs desktop.
- **Daily activity:** a chart of visitors and page views per day.
- **Pages:** which screens people open.
- **AI usage:** how often each AI feature is used, how often it fails, and how long it takes.
- **Most-clicked buttons.**
- **Click map:** a live preview of each page with every click drawn on top, for desktop and phone.
- **Recent activity** and **Export CSV** for all raw events.
- **Don't count my own visits:** stops your browser from adding to the stats.

**What is recorded:** page names, button names, click positions (as a fraction of the screen), screen size, phone or desktop, and random IDs for the browser and the visit. Story text is never recorded; clicks on story nodes are stored by kind only (beat, flag, idea, plot hole). The landing page tells visitors this.

### Keeping stats with Supabase (free)

Render's free plan wipes the server's files whenever it restarts or sleeps, so without a database the stats reset. Supabase's free plan keeps them. Free Supabase projects pause after a week with no activity; the data is kept and you can resume the project from the Supabase dashboard.

1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, paste this, and click **Run**:
   ```sql
   create table if not exists public.unstuck_events (
     id bigint generated always as identity primary key,
     ts timestamptz not null default now(),
     visitor text, session text, type text not null,
     page text, action text, label text,
     x real, y real, vw int, vh int,
     edition text, meta jsonb
   );
   create index if not exists unstuck_events_ts on public.unstuck_events (ts);
   -- Only the server (with the secret key) can read or write this table.
   alter table public.unstuck_events enable row level security;
   ```
3. In **Project Settings → API Keys**, copy a **secret key** (starts with `sb_secret_`). In **Project Settings → Data API** (or the project's Connect dialog), copy the **Project URL** (`https://….supabase.co`).
4. Add them to `.env` locally and to Render's environment variables:
   ```
   SUPABASE_URL=https://your-project.supabase.co
   SUPABASE_SECRET_KEY=sb_secret_...
   ```
5. Restart the server (or let Render redeploy). The server log says `Stats are saved to Supabase` when it's connected, and the admin page footer says "stored in Supabase".

Keep the secret key on the server only. It is never sent to the browser.

## Tutorial (guided tour)

Each page (landing, Story Map, Worldbuilding…) shows its short tutorial **once**. After that it doesn’t come back on reload, after undo, or after logging out.

- Guests: remembered in that browser.
- Logged in: remembered in the account, so it doesn’t repeat on other devices either.
- A **brand-new account** sees the tutorial again from the start.
- The **Guide** button in the top bar replays the current page’s tutorial at any time.

## Importing your writing (PDF, Word, text)

Click **⤓ Import** on the Story Map, or **⤓ Import document** on the Worldbuilding page. Upload one or more files (PDF, Word `.docx`, `.txt`, `.md`), paste text, or both. Then tick what to fill in:

- **Story map:** the AI finds the main beats in order, plus the conflicts, and adds them as nodes.
- **Character sheets:** every field (role, age, occupation, appearance, personality, want, need, flaw, backstory, arc, relationships, voice). Characters and places hang from the beat where they first appear.
- **Places:** type, where, era, sights and sounds, people, customs, role in the story.
- **World rules:** premise, geography, politics, beliefs, magic and its limits, history, glossary and so on.

It shows a summary first. It only fills **empty** fields and matches characters and places by name (accents ignored, so “Ba Thinh” finds “Ba Thịnh”). Nothing you already wrote is overwritten, and nobody is duplicated. Up to 120,000 characters are read per import.

Word files are read directly in the browser. PDFs are read with Mozilla’s free PDF.js, which loads from the web the first time. Scanned PDFs without selectable text, and old `.doc` files, show a message explaining what to do.

## Character sheets (export)

Add a **portrait** to a character in their full sheet (or straight from the export window). Then click **⤓ Export sheet** on the character’s card in Worldbuilding, or in their pop-up on the Story Map. A preview shows the finished sheet:

- name, role, profile facts, about, where they appear in the story;
- the portrait, or a placeholder figure if there isn’t one yet;
- a colour palette taken from the portrait. **Edit it in the export window:** click a swatch to pick any colour or type a colour code under it (`#FF6B57`, `FF6B57` or short `#F65`, then press Enter), × to remove one, + to add (up to 6), and “↺ Use the portrait’s colours” to go back. Custom colours are saved with the character;
- every filled-in field from the character sheet. Long text shrinks to fit, and very long fields end with “…”.

Choose **Light** or **Dark**, the size (1600×1000 or 3200×2000) and the format: **PNG, JPEG, WEBP, SVG** or **PDF** (a one-page PDF file, downloaded directly, which also works on phones). Labels follow the site language (EN/VI). On phones, tap the preview to zoom in.

## Accounts: logging in and saved stories

Anyone can look around and open the sample story without an account. When someone clicks **Start a new story**, the site asks them to log in or create an account (email + username + password). After that, their stories are saved to their account on the server, so they can open them on any device.

- **Log in** with the email *or* the username, plus the password.
- **Remember me** (ticked by default) keeps them logged in on that device for 30 days. Unticked, the login ends when the browser is closed. Good for shared computers.
- The account button in the top bar shows who is logged in. A small dot shows the save status: yellow = saving, green = saved, red = can’t reach the server (changes are kept on the device and saved once it’s back).
- Stories a guest had in that browser are added to the account the first time they log in.
- Logging out removes the account’s stories from that browser (they stay safe in the account).
- Passwords are stored as scrypt hashes, never as plain text. There is no “forgot password” email yet, because the site has no email service.

**Setup (once):** in Supabase, open **SQL Editor → New query**, paste this and click **Run**:

```sql
-- Inktrigue accounts: run this once in Supabase → SQL Editor → New query → Run.
-- Safe to run again (it only creates what's missing).

create table if not exists public.inktrigue_accounts (
  id            uuid primary key,
  email         text not null unique,
  username      text not null,
  username_key  text not null unique,      -- lower-case username, so "Nana" and "nana" can't both exist
  password_hash text not null,             -- scrypt hash, never the real password
  created_at    timestamptz not null default now(),
  last_login    timestamptz
);

create table if not exists public.inktrigue_stories (
  account_id  uuid primary key references public.inktrigue_accounts(id) on delete cascade,
  data        jsonb not null,              -- all of this person's stories
  story_count integer not null default 0,
  updated_at  timestamptz not null default now()
);

-- Lock the tables: only the server (with the secret key) can read or write them.
alter table public.inktrigue_accounts enable row level security;
alter table public.inktrigue_stories  enable row level security;
```

Optional: add `AUTH_SECRET` on Render (any long random text) to sign the login tokens. Without it, the server derives one from `SUPABASE_SECRET_KEY` and `ADMIN_PASSWORD`, so if you change either of those, everyone has to log in again.

Without Supabase, accounts work in test mode but are kept in the server’s memory, so they disappear when the server restarts.

### Per-account stats on the admin page

Every page view, click and AI request made while logged in is linked to that account (stored in the event’s `meta.account`, so the old events table needs no change).

- **The admin page always shows everyone.** Totals, chart, pages, AI, most-clicked buttons, the **click map** and recent activity cover every visitor, logged in or not. Reloading always brings you back to this overview.
- The **Accounts** table lists every account: joined, last seen, stories, visits, page views, clicks, AI use, most-used page and device.
- **Click a person** (or their name in Recent activity) to open **their own panel**, on top of the overview, which doesn’t change:
  - their visits, page views, clicks, AI requests and number of stories;
  - their **stories**: title, created date and counts (beats, characters, places, conflicts, words, world rules, portraits). The story text itself stays private;
  - **their own click map** (purple dots), with page and device pickers;
  - their pages, AI use, most-clicked buttons and recent activity;
  - **Export their CSV**.
- The period buttons at the top (Today / 7 days / 30 days / All time) apply to both the overview and the panel.
- The page shown behind the click-map dots is a clean preview: logged out, with the sample story. That means it never shows your own account’s stories, even if you’re logged in to the site in the same browser.

## How the AI works

- **✦ Scan with AI** (Story Map) reads the whole story: beats in order, character sheets, places and world rules. It marks plot holes between beats. Each one quotes the notes it is based on. A second AI pass double-checks every problem, and quotes that don't appear in the notes are thrown out.
- **✦ Ask AI for ideas / other fixes** (a node's Suggestions or Experiment tab) suggests beats that fit your characters and world, and says which notes each idea builds on.
- **✦ Find characters with AI** (Worldbuilding) lists characters mentioned in your notes that don't have a sheet yet.

The AI has no memory of its own, so the whole story is sent with every request. On Google's free tier, Google may use what you send to improve its products, so avoid pasting anything private.

## Backend endpoints

- `POST /api/auth/signup`, `POST /api/auth/login`: create an account / log in; returns a login token.
- `GET /api/auth/me`: who the token belongs to.
- `GET /api/admin/user?account=<id>&days=7` (admin login): one person's stats, click map points and stories list (titles and counts only).
- `GET /api/stories`, `PUT /api/stories`: load / save the logged-in person’s stories (needs `Authorization: Bearer <token>`).
- `GET /api/health` returns `{ ok, ai, provider, model, tracking, accounts }`. `ai` is true when a key is set.
- `POST /api/ai` with `{ system, prompt }` returns `{ text }`. It is rate-limited per visitor and accepts requests up to about 1.5 MB.
- `POST /api/track` receives page views and clicks from the app, linked to the account when someone is logged in (up to 50 per request).
- `GET /admin`, `GET /api/admin/stats?days=1|7|30|0` and `GET /api/admin/export.csv` need the admin password.

Only the three app HTML files are public. `admin.html` is only served after logging in, and `server.js`, `.env` and `package.json` are never sent to the browser.

## Other features

- **Undo / redo:** Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y (⌘ on Mac), or the ↶ ↷ buttons. Press **?** for all shortcuts.
- **Board:** zoom from 20% to 250% and pan without limit. The **+ / −** buttons (or the **+ / −** keys, **0** for 100%) step through set sizes (25%, 33%, 50%, 67%, 75%, 90%, 100%, 110%, 125%, 150%, 175%, 200%, 250%); pinch and Ctrl+scroll zoom smoothly. **Fit** zooms out to show every node but never enlarges past 100%. Click a node (or drag a box / press Ctrl+A to select several, Shift or Ctrl-click to add or remove one) and drag a corner handle to make it bigger or smaller; a group scales together. Double-click a handle to go back to 100%. **Fit** is also Shift+1.
- **Dark mode:** the moon/sun button in the top bar switches between light and dark. The choice is saved in the browser (`unstuck-theme`) and shared by the phone and desktop views. The colours are CSS variables at the end of the `<style>` block in `writer-desktop.html` (`html[data-theme=dark]`). Remember to copy changes to `writer-phone.html` too.
- **Phone and desktop views:** `index.html` opens the phone view only on phones. Use the link in the top bar to switch, or add `?view=desktop` or `?view=phone` to the address. `writer-phone.html` is the same file as `writer-desktop.html` except for `data-edition` on line 2.
