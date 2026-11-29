# AS / A Level Practice

Students practise AS and A Level questions. **An AI marks their written answers only AFTER they finish a test.**
The teacher sees every class's scores, can check the AI's marks and change them.

- Requirements, rules and how everything works: **[CLAUDE.md](CLAUDE.md)**
- Starting with one class: **[LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)**
- Load test for 300 students: **[load-test/README.md](load-test/README.md)**

This file has two parts: **A. Run it on your Mac** and **B. Put it on Railway (for deploy day)**.
Nothing in this project deploys by itself. Nothing is uploaded unless **you** run `railway up`.

---

## A. Run it on your Mac

### What you need

1. **Node.js 20.9 or newer** (22 or newer is better). Check with `node -v`.
2. **A Postgres database.** Pick ONE:
   - **Docker** (if you have it):
     `docker run --name alevel-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=alevel -p 5432:5432 -d postgres:16`
   - **Postgres.app** (a normal Mac app, postgresapp.com), then create a database called `alevel`.
   - **A free test database on Neon or Railway.** Use a *separate* one for testing, never your live one.

### First time

```bash
cd /Users/macbook/Muhammadimron/alevel-practice-main
npm install
cp .env.example .env        # then open .env and fill it in (see the table below)
npm run dev                 # http://localhost:3000
```

On start the site creates its tables (`migrations/`, each file once) and the teacher account from
`ADMIN_EMAIL` / `ADMIN_PASSWORD`. Log in as the teacher, then: **Classes** (make a class) → **Subjects** (make a
subject) → **Questions** (upload a CSV or a topical pack). Students register with `STUDENT_ACCESS_CODE`.

Make the secrets like this (copy the result into `.env`):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # SESSION_SECRET
```

### Everyday commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Run the site while you work on it |
| `npm run typecheck` | Check the code for type mistakes |
| `npm test` | Run all tests (the AI is always fake; they never touch a real database) |
| `npm run build` | Build the real version |
| `npm start` | Run the built version. On `http://localhost` add `COOKIE_SECURE=0` (the login cookie is https-only otherwise) |

Without `ANTHROPIC_API_KEY` the site works and finished tests wait in the marking queue. The server log says so.

### Environment variables

Set them in `.env` on your Mac, and in the service's **Variables** on Railway. **Never** put real values in any
other file and never paste `.env` into a chat.

| Name | Needed | What it is |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres address. On Railway: the PRIVATE address (see part B) |
| `SESSION_SECRET` | yes | 32+ random characters; signs the login cookie. Changing it logs everybody out |
| `STUDENT_ACCESS_CODE` | yes | The class code students type to register |
| `ADMIN_EMAIL` | yes | The teacher's login email |
| `ADMIN_NAME` | optional | The name shown for the admin before "Log out" (default `Teacher`). If set, an existing admin account is renamed to it at start-up (name only) |
| `ADMIN_PASSWORD` | yes | The teacher's first password (used only when the account is first created) |
| `ANTHROPIC_API_KEY` | for AI marking | Claude API key. Without it, tests wait in the queue |
| `MARKING_MODEL` | optional | Default `claude-sonnet-5-5` |
| `MARKING_ESCALATION_MODEL` | optional | A stronger model for a second look (see "Cheaper two-step AI marking" below). Unset = every answer is marked once by `MARKING_MODEL` |
| `AI_DAILY_TOKEN_CAP` | optional | Stop calling the AI after this many tokens (input + output) per UTC day; marking resumes the next day. **Unset or empty = a safe default of 2,000,000 tokens per day** (one warning is logged at start-up). `0`, `none` or `unlimited` = explicitly no limit. A bad value (negative, text) falls back to the default with a warning |
| `RUN_WORKER` | optional | `0` turns the marking worker off (the load test uses this) |
| `DB_POOL_MAX` | optional | Database connections per server (default 10) |
| `DATABASE_SSL` | optional | `1` if your address needs SSL (Railway's *public* address does; the private one does not) |
| `COOKIE_SECURE` | optional | `0` only for `npm start` over plain http on your Mac |
| `GOOGLE_CLIENT_ID` | for Google sign-in | From the Google console (see "Teachers and Google sign-in"). Leave all Google settings empty and the Google button is hidden |
| `GOOGLE_CLIENT_SECRET` | for Google sign-in | From the Google console. A secret: never paste it into a chat or a file |
| `APP_URL` | for Google sign-in | The site's own address with no slash at the end, e.g. `http://localhost:3000`. Google sends people back to `APP_URL/auth/google/callback` |
| `GOOGLE_ALLOWED_DOMAINS` | optional | Comma-separated email domains allowed to use Google (e.g. `school.org`). Empty = any Google account |

### Cheaper two-step AI marking (optional)

By default every written answer is marked once by `MARKING_MODEL` (`claude-sonnet-5-5`). To spend less, mark everything with a cheap model first and let a stronger model look only at the answers the cheap one could not handle:

```
MARKING_MODEL=claude-haiku-5-5
MARKING_ESCALATION_MODEL=claude-sonnet-5-5
```

- An answer the first model **flags** (unsure, mark above the maximum, points not named, reply unusable, scheme does not cover it) is marked **once more** by the escalation model, and the second result wins if it is valid. If it flags the answer too, the answer stays flagged for the teacher, with a reason that names both passes.
- Tokens of **both** passes are counted and count towards `AI_DAILY_TOKEN_CAP`.
- Leave `MARKING_ESCALATION_MODEL` unset, or set it to the same model as `MARKING_MODEL`, and nothing changes: one pass.
- **Before you switch:** test about 100 past answers on the cheap model against your teachers' marks first. Haiku's accuracy on your marking schemes and its reading of picture questions/schemes are **unverified**.

Railway also sets `PORT` for you; do not set it. Never set `ANTHROPIC_BASE_URL` on the live site (it is only for
pointing a throwaway copy at a fake AI).

### Teachers and Google sign-in

**Teachers.** On the register page a person chooses "I am a student" or "I am a teacher". A teacher needs no class code, but
the account is **pending** until the Hakimov (the account from `ADMIN_EMAIL`) approves it on **Admin -> Teachers**. An approved
teacher sees **every class and every student** (names, emails, results, attempts, progress charts, the review list), can review
and override marks for any student (the page records which teacher changed a mark and when, and keeps the original AI mark), and
can add and edit **their own questions** and upload CSV files. A teacher cannot approve teachers, create or rename classes or
subjects, reset passwords, move students or change roles.

**Question owners.** Every question has an owner: the person who added or uploaded it (questions that existed before owners were
introduced start with no owner). A teacher can edit only their own questions; the Hakimov can edit all of them. The Hakimov
can hand questions to a teacher with the **Assign questions** box on **Admin -> Questions**: choose an approved teacher, choose
"all questions", "only questions with no owner" or "only the current filtered list", press **Check how many will change**, read the
number, and confirm. Ownership only records who owns a question; it changes nothing students see and no mark or result. It works
the same on the live site.

**Google sign-in** (optional). Students and teachers can use "Continue with Google" instead of a password. Setting it up
(the Google console changes its wording from time to time, so the names below are a guide; "verify" them on screen):

1. Go to <https://console.cloud.google.com/> and create a project (for example "Dombit practice").
2. Open **APIs & Services -> OAuth consent screen** (newer consoles call it **Google Auth Platform**). Choose the user type:
   **Internal** if your school uses Google Workspace and only school accounts should sign in, otherwise **External**. Fill in
   the app name, your support email and developer email. While an External app is in "Testing" only the **test users** you list
   there can sign in; press **Publish app** when you are ready for everybody.
3. Open **APIs & Services -> Credentials -> Create credentials -> OAuth client ID**, application type **Web application**.
   Under **Authorized redirect URIs** add exactly (one line each, same spelling, no slash at the end):
   - `http://localhost:3000/auth/google/callback` (for trying it on your Mac)
   - `https://YOUR-LIVE-ADDRESS/auth/google/callback` (when the site is live)
4. Copy the **Client ID** and **Client secret**. Put them in `.env` on your Mac (and in Railway **Variables** later), together with
   the site address: `GOOGLE_CLIENT_ID=...`, `GOOGLE_CLIENT_SECRET=...`, `APP_URL=http://localhost:3000`. Optionally
   `GOOGLE_ALLOWED_DOMAINS=school.org` to accept only your school's accounts. Never paste the secret into a chat.
5. Restart the site. The **Continue with Google** button now appears on the log-in and register pages.

How it behaves: Google only tells the site who the person is (a verified email). **Log in:** an existing account with that
email is signed in (the first time, the Google account is linked to it); with no account yet the person is sent to register.
**Register:** the student/teacher choice, the class and the class access code are checked first, then the account is created
after Google returns; a teacher made this way is also pending. Google can never log anyone into the Hakimov account.

### Folders you may meet

`app/` pages · `lib/` server code · `components/` shared UI · `migrations/` database changes (never edit an old one) ·
`tests/` · `load-test/` · `scripts/` (copy or back up the database) · `samples/` example CSV files ·
`Topical 2021-2025/` your past-paper pictures source (**copyrighted, stays on your Mac**, never uploaded).

---

## B. Put it on Railway (for deploy day)

> **Read this first.** I wrote this part **without a Railway account**, so I could not run any of it. I checked every
> command against the Railway CLI's own `--help` text (CLI version **5.76.2**, using `npx @railway/cli --help`, which
> works without logging in). Railway changes its CLI and dashboard from time to time: **where a step says
> "verify", check it against https://docs.railway.com on the day** (`npx @railway/cli docs` opens it).
> Nothing here uses GitHub or git: you upload straight from this folder.

### What the finished setup looks like

- **One project** with **two services**: your app and a **Postgres** database.
- The app talks to the database over Railway's **private network** (`DATABASE_URL` is a *reference* to the database service, so the password is never typed anywhere).
- **Exactly ONE running copy of the app.** The marking worker runs *inside* the server, so a second copy would be a second worker. (The queue is safe for two workers, but the daily token cap, the status on the teacher dashboard and the logs all assume one. `railway.json` asks for one.)
- Railway checks **`/api/health`** before it switches to a new version. If it fails, the old version stays up.

### Steps

**1. Before you start** (all on your Mac)

```bash
cd /Users/macbook/Muhammadimron/alevel-practice-main
npm run typecheck && npm test && npm run build
```

Work through [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) sections 1 and 2 first (Anthropic spending limit, new secrets).

**2. Make a clean upload folder.** `railway up` uploads this folder. Instead of trusting ignore files alone, copy only
what is allowed into a separate folder and upload *that*:

```bash
rsync -a --delete --exclude-from=.railwayignore ./ ../alevel-practice-upload/
ls -A ../alevel-practice-upload
```

Look at the list. You must **not** see: `.env`, `node_modules`, `.next`, `Topical 2021-2025`, `backups`, any `.docx`, `.pdf` or `.zip`.
You should see: `app`, `lib`, `components`, `migrations`, `package.json`, `package-lock.json`, `railway.json`, `next.config.ts` and so on.
If anything private is there, **stop** and fix `.railwayignore` before going on. Do the rest of part B from inside that folder:

```bash
cd ../alevel-practice-upload
```

**3. Log in to Railway** (opens your browser)

```bash
npx @railway/cli login
```

**4. Create the project and add the database**

```bash
npx @railway/cli init --name alevel-practice      # makes the project and links this folder to it
npx @railway/cli add --database postgres          # adds a Postgres service (named "Postgres")
npx @railway/cli add --service alevel-app         # an empty service for the website
npx @railway/cli service link alevel-app          # later commands now mean "the website"
```

**5. Set the variables** (once; they stay on Railway). `--skip-deploys` stops it deploying before it is ready.
The single quotes matter: Railway, not your shell, fills in `${{ ... }}`.

```bash
R="npx @railway/cli"
$R variable set --service alevel-app --skip-deploys 'DATABASE_URL=${{Postgres.DATABASE_URL}}'   # the PRIVATE address
$R variable set --service alevel-app --skip-deploys 'ADMIN_EMAIL=teacher@your-school.example'
$R variable set --service alevel-app --skip-deploys 'AI_DAILY_TOKEN_CAP=1500000'
# Secrets: read from the keyboard so they are not saved in your shell history.
read -s -p "SESSION_SECRET (64 random characters): " V; echo; printf '%s' "$V" | $R variable set SESSION_SECRET --stdin --service alevel-app --skip-deploys
read -s -p "STUDENT_ACCESS_CODE: " V; echo;            printf '%s' "$V" | $R variable set STUDENT_ACCESS_CODE --stdin --service alevel-app --skip-deploys
read -s -p "ADMIN_PASSWORD (strong): " V; echo;        printf '%s' "$V" | $R variable set ADMIN_PASSWORD --stdin --service alevel-app --skip-deploys
read -s -p "ANTHROPIC_API_KEY: " V; echo;              printf '%s' "$V" | $R variable set ANTHROPIC_API_KEY --stdin --service alevel-app --skip-deploys
unset V
$R variable list --service alevel-app             # shows the NAMES (values of secrets are hidden unless you add --kv: do not)
```

Not set on purpose: `PORT` (Railway sets it), `COOKIE_SECURE` (secure cookies are the default on the live site),
`DATABASE_SSL` (the private address does not need it), `RUN_WORKER` (leave it on).
*Verify:* the variable-reference name `Postgres` must match the database service's real name in your project.

**6. Deploy**

```bash
$R up --service alevel-app --detach --message "first deploy"
$R logs --service alevel-app --lines 100
```

You should see, in this order: `[migrate] applying 001_core.sql` … `011_teacher_review.sql`, then
`[startup] created admin account ...`, `[startup] ready`, and `[marking] worker started`.
If you see `Bad environment configuration:` it lists every missing variable by name.

**7. Give it an address and check it**

```bash
$R domain --service alevel-app                    # makes a https://....up.railway.app address
curl https://YOUR-ADDRESS/api/health              # should print {"ok":true,"marking":"idle"}
```

`marking` should be `idle`. `off` means the worker did not start (no `ANTHROPIC_API_KEY`, or `RUN_WORKER=0`).
`stopped` means it needs fixing: read the logs.

**8. Check there is exactly one copy** (the file `railway.json` asks for one, but look)

```bash
$R service status
```

*Verify in the dashboard:* project → the app service → **Settings → Deploy**: replicas = **1**.

**9. Move your classes, subjects and questions into the new database**
(do this **before any student registers**). See "Moving your content" below.

**10. First look.** Open the address, log in as the teacher, check Classes, Subjects, Questions. Then follow
[LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) section 4: test with 2 or 3 students first.

### Moving your classes, subjects and questions to the new database

Two ways. Use whichever is easier.

**Way 1, simplest: upload them again.** On the new site, create the classes, then use **Questions → Import topical pack**
and **Upload CSV** with the same files you used before. Nothing is lost and nothing needs scripts.

**Way 2, exact copy** (keeps edits you made by hand, every id and every picture). The scripts are in `scripts/`.
You need the address of the old database (Neon) and of the new one. For the new one use Railway's **public** address
(dashboard → Postgres → **Variables** → `DATABASE_PUBLIC_URL`, or the **Connect** tab). The addresses contain passwords:
type them with `read -s` as below so they do not stay in your history, and never paste them into a chat.

```bash
cd /Users/macbook/Muhammadimron/alevel-practice-main          # the real folder, not the upload folder

read -s -p "OLD database address: " SOURCE_DATABASE_URL; echo; export SOURCE_DATABASE_URL
node scripts/db-export.mjs content                             # makes backups/alevel-content-....json (only READS the old database)

read -s -p "NEW database address (Railway public): " TARGET_DATABASE_URL; echo; export TARGET_DATABASE_URL
export TARGET_DATABASE_SSL=1
node scripts/db-import.mjs backups/alevel-content-YYYY-MM-DDTHH-MM-SS.json     # asks you to type the host name first
unset SOURCE_DATABASE_URL TARGET_DATABASE_URL
```

The import **refuses** to run if the new database already has classes, subjects or questions, and it is
all-or-nothing. The new site must have been started once first (step 6), so its tables exist.
Students are **not** copied by `content`; they register on the new site (or use `all`, below).

### Updating the live site

1. Change things on your Mac. `npm run typecheck && npm test && npm run build` must pass.
2. **Back up first** if the change adds a migration (see "Backups").
3. Pick a quiet time (not while a class is mid-test: the site restarts for a moment; autosave and the queue survive it).
4. Rebuild the clean folder and deploy:
   ```bash
   rsync -a --delete --exclude-from=.railwayignore ./ ../alevel-practice-upload/
   cd ../alevel-practice-upload && npx @railway/cli up --service alevel-app --detach --message "what changed"
   npx @railway/cli logs --service alevel-app --lines 100
   ```
5. New migrations run by themselves at start; the old version keeps serving until `/api/health` passes on the new one.
6. Check `/api/health` and the teacher dashboard.

### Rolling back

The CLI has no "undo" command (checked with `railway deployment --help`: only `list`, `up`, `redeploy`).

- **Quickest (verify in the dashboard):** project → the app service → **Deployments** → pick the last good deployment → **Rollback** (or **Redeploy**). `npx @railway/cli deployment list --service alevel-app` shows deployment ids and statuses.
- **Always works:** before each deploy keep a zip of the version you are replacing, and re-deploy that folder to go back:
  ```bash
  cd /Users/macbook/Muhammadimron && zip -qr "alevel-release-$(date +%Y%m%d-%H%M).zip" alevel-practice-upload
  ```
  (`.zip` files are never uploaded.)
- **The database does not roll back.** Migrations only ever add things, and the old code ignores columns it does not know, so rolling the *code* back is normally safe. If a change went wrong in the *data*, restore from a backup (below).

### Reading the logs

```bash
npx @railway/cli logs --service alevel-app --lines 200                 # the latest 200 lines
npx @railway/cli logs --service alevel-app --lines 200 --filter '@level:error'
npx @railway/cli logs --service alevel-app --http --lines 100 --filter '@httpStatus:>=500'   # failing web requests
```

What the lines mean:

| You see | It means |
| --- | --- |
| `[startup] ready` | Started fine |
| `[marking] worker started (model ..., daily cap ...)` | AI marking is on |
| `[marking] attempt 17 done (3 answer(s) marked by the AI)` | A test was marked |
| `[marking] paused for 30 s: ...` | The AI is busy or the network blinked. It retries by itself |
| `[marking] paused ...: the daily AI token cap (...) is reached` | Cap reached. Marking resumes at the next UTC midnight |
| `***** MARKING IS STOPPED: ... *****` | **Needs you.** Usually a wrong key or a billing problem. See the checklist, "If marking stops" |
| `Bad environment configuration:` | A variable is missing or wrong (the names are listed) |

Logs never contain students' answers, passwords or the API key.

### Backups

Do both of these. **Before every update that adds a migration, and once a week** while the site is in use.

1. **Your own copy (works anywhere, you control it).** A full backup as one file:
   ```bash
   read -s -p "LIVE database address (public): " SOURCE_DATABASE_URL; echo; export SOURCE_DATABASE_URL
   export SOURCE_DATABASE_SSL=1
   node scripts/db-export.mjs all            # backups/alevel-all-....json  (only READS the database)
   unset SOURCE_DATABASE_URL
   ```
   `all` contains students' **password hashes and answers**: keep it private (the file is readable only by you, and
   `backups/` is never uploaded). Copy it to somewhere safe off this Mac (an encrypted drive).
   **Restoring:** make a new, empty database, start the app once against it, then
   `TARGET_DATABASE_URL=... node scripts/db-import.mjs backups/alevel-all-....json`. It refuses to run if the database
   already has students or content, so it can never overwrite a live site by accident.
2. **Railway's own backups (verify what your plan includes).** The CLI has `npx @railway/cli postgres pitr status` /
   `enable` (continuous point-in-time recovery) and `postgres pitr backup` (on-demand backups); `postgres pitr restore --at <time>`
   restores into a **new** service. Check the dashboard (Postgres service → **Backups**) for the schedule and price.

Also keep the old Neon database untouched for a few weeks after moving, as a second copy.

### Nightly backups (copy and paste)

`scripts/backup-nightly.sh` makes one full backup per run with `scripts/db-export.mjs all` (which only **reads** the
database), saves it in `backups/` and keeps the newest **14** (older ones of its own are deleted; nothing else is touched).
It is never started by the app or by the tests: you set it up once. Do **not** try it on real data until you have read this.

**Warning: a backup is personal data** (students' names, emails, password hashes and answers). Keep it private and encrypted,
never commit it, never upload it, never email it. `backups/` is already in `.gitignore` and `.railwayignore`, and the
script makes the folder and files readable by you only. Set `BACKUP_GPG_RECIPIENT` (a gpg key on that computer) and every
backup is encrypted and the plain file deleted.

1. Put the settings in a private file **outside** the project (the address holds a password, so keep it out of the crontab):
   ```bash
   read -s -p "LIVE database address (public): " ADDR; echo
   umask 077
   printf 'SOURCE_DATABASE_URL=%s\nSOURCE_DATABASE_SSL=1\nBACKUP_KEEP=14\n' "$ADDR" > ~/.alevel-backup.env
   unset ADDR
   ```
   (Optional: add `BACKUP_GPG_RECIPIENT=you@example.com` and `BACKUP_DIR=/path/on/an/encrypted/drive`.)
2. Try it once by hand, on a quiet day: `set -a; . ~/.alevel-backup.env; set +a; ./scripts/backup-nightly.sh`
3. Run it every night at 02:00 with cron (`crontab -e`, one line):
   ```
   0 2 * * * set -a; . $HOME/.alevel-backup.env; set +a; /Users/macbook/Muhammadimron/alevel-practice-main/scripts/backup-nightly.sh >> $HOME/alevel-backup.log 2>&1
   ```
   A Mac only runs it while it is awake and (on recent macOS) cron needs "Full Disk Access" (verify in System Settings);
   a small always-on computer or a `launchd` job is more reliable.
4. **Railway cron (verify in the dashboard):** a Railway service can run a command on a schedule (service Settings, Cron
   Schedule). Its disk is **not** kept between runs unless you add a volume, so a backup written there would vanish. Use it
   only if the command also copies the file to private storage; otherwise rely on Railway's own backups (previous section)
   and on the Mac job above.
5. **Check it works:** `ls -lh backups/` shows a new file each morning, and `tail alevel-backup.log` ends with `backup: saved ...`.
   A backup you have never restored is not a backup: once a month restore one into a throwaway database (below).

**Restoring.** Make a **new, empty** Postgres database (never the live one), start the app once against it so the tables
exist, then:
```bash
gpg --decrypt backups/alevel-all-YYYY-MM-DDTHH-MM-SS.json.gpg > /tmp/restore.json   # only if it was encrypted
read -s -p "NEW EMPTY database address: " TARGET_DATABASE_URL; echo; export TARGET_DATABASE_URL
node scripts/db-import.mjs /tmp/restore.json        # asks you to type the host name; refuses a database that has data
rm /tmp/restore.json; unset TARGET_DATABASE_URL
```
The import is all-or-nothing and refuses a database that already holds students or content. Then point `DATABASE_URL` of
the site at the restored database (and keep the old one until you are sure).

### Know when it breaks

Do not wait for a teacher to tell you the site is down. Point a free uptime checker at the health address:

1. Make a free account at an uptime service (for example UptimeRobot or Better Stack; **verify their current free limits**,
   they change).
2. Add an HTTP(s) monitor for `https://YOUR-ADDRESS/api/health`, checking every 5 minutes (or the shortest free interval),
   with an email alert to you. "Up" = the page answers with status 200. It answers **503** (`{"ok":false}`) when the
   database cannot be reached, so that is an alert too.
3. Optional: use the checker's "keyword" option to alert when the page does **not** contain `"ok":true`, and a second
   keyword monitor that alerts when it contains `"marking":"stopped"`.

`/api/health` is public on purpose and shows only `{"ok":true,"marking":"<word>"}`: no names, counts, errors, addresses or
settings. The word is the state of the AI marking worker on that server:

| Word | Meaning | What to do |
| --- | --- | --- |
| `idle` | Running, nothing to mark | Nothing |
| `working` | Marking a test right now | Nothing |
| `paused` | Waiting a little: the AI is busy, the network blinked, or the daily token cap was reached | Wait a few minutes. If it lasts, check the dashboard (it shows the reason and "AI cap") and raise `AI_DAILY_TOKEN_CAP` if the cap was the cause |
| `off` | The worker is not running (`RUN_WORKER=0`, or no `ANTHROPIC_API_KEY`) | Finished tests wait safely in the queue. Set the key / `RUN_WORKER`, restart |
| `stopped` | Something needs fixing and it will not restart by itself | Check `ANTHROPIC_API_KEY`, Anthropic billing, then the server log (`MARKING IS STOPPED`). Fix, restart |

The Hakimov dashboard (`/admin`) shows the same state with the next step, refreshes itself every 10 seconds, shows
"Last updated hh:mm:ss UTC" (if that time stops moving, the page or the server is stuck), and turns amber at 80% of the
daily AI token cap and red at 100%.

### If something goes wrong on deploy day

| Problem | Do this |
| --- | --- |
| The build fails | `npx @railway/cli logs --service alevel-app --build --lines 200`. Run `npm run build` on your Mac to see the same error |
| The deploy never becomes healthy | Read the deploy logs; usually a missing variable or `DATABASE_URL` pointing at the wrong service name |
| `/api/health` says `{"ok":false}` | The app cannot reach the database. Check `DATABASE_URL` is the reference `${{Postgres.DATABASE_URL}}` |
| Everyone is logged out after a deploy | You changed `SESSION_SECRET`. That is expected |
| `npm` says `EACCES` about `~/.npm` | Your npm cache has root-owned files. Fix once: `sudo chown -R $(id -u):$(id -g) ~/.npm` |

### Safety rules (they apply on deploy day too)

- Never paste `.env`, a database address or an API key into a chat, an email or a file in this folder.
- Never run the load test, `seed.mjs` or `cleanup.mjs` against the live database (they refuse Neon, but be careful with any other address).
- Never upload `Topical 2021-2025/` or any past paper. The site must stay private behind the class access code.

## C. Pages feel slow? Check the database location first

**Judge speed only on the production build.** `npm run dev` compiles each page when you first open it and ships unminified React, so it is many times slower than the real site. Measure with `npm run build && COOKIE_SECURE=0 npm start` (the `COOKIE_SECURE=0` is only for plain http on your own computer). A Neon database in another region than the host, or a free-tier Neon database that has gone to sleep, adds roughly 100-1000 ms to a page whatever the code does.

With a remote database (Neon) the slow part of a page is the network, not the SQL: every wait for the database costs one round trip, and the app is built to wait as few times as possible (`tests/navigation-speed.test.ts` counts it). What the code cannot fix:

- **Region.** The Neon project and the Railway service must be in the same region (or the nearest ones, e.g. both in the same part of Europe). A database on another continent adds 100-300 ms to every wait. Neon: project Settings, region (it cannot be changed later; a new project in the right region plus the content copy scripts in `scripts/` moves it). Railway: service Settings, region.
- **Pooled connection string.** In Neon's "Connect" box choose the connection string with `-pooler` in the host name and use that as the database address on Railway. It reuses connections on Neon's side, so a new server connection is cheaper.
- **Autosuspend.** On Neon's free plan the database goes to sleep after about 5 quiet minutes and the first request afterwards takes a second or more to wake it. During school hours this rarely matters; if it does, raise or disable the autosuspend delay in the Neon compute settings (a paid setting).
