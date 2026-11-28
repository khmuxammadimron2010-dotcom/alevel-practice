# Load test: 300 students at once

This pretends a whole school class group is using the site **at the same moment** and tells you, with numbers,
whether it copes. Each pretend student does the real journey:

**log in → pick the subject → press Start → open the test → type answers (autosave every couple of seconds) → press Finish → open the results page and keep checking its status.**

> ## Two rules that cannot be broken
> 1. **Only ever test a THROWAWAY database**, never your live one and never your Neon one. The seed and cleanup scripts refuse Neon addresses and refuse any non-local address unless you say `LOAD_TEST_DATABASE_IS_THROWAWAY=yes`.
> 2. **Always start the site with `RUN_WORKER=0`** so the AI is never called and no money is spent. (Finished tests simply wait in the queue. That is the point: 300 tests get finished, nothing marks them.)

Nothing in this folder is needed by the live site; it is never started by the app.

## What is in this folder

| File | What it does |
| --- | --- |
| `seed.mjs` | Adds 300 fake students (`loadtest-0001@loadtest.invalid` …), a fake class, subject, topic and 10 questions to the throwaway database |
| `cleanup.mjs` | Removes all of that again (and every test the fake students made). Real students, classes and subjects are never matched |
| `smoke.mjs` | **One** fake student does the whole journey once, with a tick for every step. Run this before k6. It needs only Node |
| `k6-load-test.js` | The real load test, for [k6](https://k6.io) |
| `lib.mjs`, `protocol.mjs` | Code shared by the scripts above (tested by `tests/load-test-tools.test.ts`) |

## What you need (later, when you want to run it)

1. **A throwaway Postgres.** I did not install one for you. Pick one:
   - Docker: `docker run --name loadtest-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=loadtest -p 5433:5432 -d postgres:16`
   - Postgres.app, with a new database called `loadtest`.
   - A separate Railway/Neon database made only for this (then you need `LOAD_TEST_DATABASE_IS_THROWAWAY=yes`, see below).
2. **k6.** On a Mac with Homebrew: `brew install k6` (you run this yourself; I did not install it). Check with `k6 version`.
3. **Node 18 or newer** (you already have it).

## Run it (on your Mac, against a throwaway database)

Open **three** terminal windows in the project folder. Use the address of *your throwaway* database in `DB` (below it is the Docker example).

**Window 1: the site, with the worker OFF.** The settings on the command line beat `.env`, so your real database is not used.
```bash
DB="postgresql://postgres:postgres@127.0.0.1:5433/loadtest"
npm run build
DATABASE_URL="$DB" DB_POOL_MAX=10 RUN_WORKER=0 ANTHROPIC_API_KEY="" COOKIE_SECURE=0 PORT=3000 \
SESSION_SECRET="throwaway-$(openssl rand -hex 16)" STUDENT_ACCESS_CODE=loadtest \
ADMIN_EMAIL=teacher@loadtest.invalid ADMIN_PASSWORD=Loadtest-admin-123 npm start
```
Wait for `[startup] ready` and `[marking] worker is OFF (RUN_WORKER=0)`. If the log says anything else about the worker, stop.

**Window 2: add the fake students, then check one of them works.**
```bash
DB="postgresql://postgres:postgres@127.0.0.1:5433/loadtest"
DATABASE_URL="$DB" node load-test/seed.mjs                # 300 students (STUDENTS=100 for fewer)
BASE_URL=http://127.0.0.1:3000 node load-test/smoke.mjs   # must end with: SMOKE TEST PASSED
```

**Window 2: the real test.**
```bash
mkdir -p load-test/results
k6 run -e BASE_URL=http://127.0.0.1:3000 --summary-export=load-test/results/summary.json load-test/k6-load-test.js
```
It takes about 4 to 6 minutes (students arrive over 60 seconds, then each works for roughly 2 to 3 minutes).

**Afterwards: clean up.**
```bash
DATABASE_URL="$DB" node load-test/cleanup.mjs
```
Then stop the site in window 1 (Ctrl+C). You can delete the throwaway database.

> Run `cleanup.mjs` between runs, or just run again: the same fake students are reused. Unfinished tests are
> resumed and finished ones start new tests. Both work.

### Settings (add `-e NAME=value` to the k6 command)

| Name | Default | Meaning |
| --- | --- | --- |
| `BASE_URL` | `http://127.0.0.1:3000` | The site to test |
| `STUDENTS` | `300` | How many students at once (must not be more than you seeded) |
| `RAMP_SECONDS` | `60` | Students arrive at random times within this many seconds. **`0` = everybody in the same second**, the hardest case (everyone logging in together at the start of a lesson) |
| `SAVE_PAUSE_SECONDS` | `2` | Seconds between autosaves while "typing". The real page saves at most about once a second per student, so `1` is the worst case |
| `SAVES_PER_QUESTION` | `3` | Autosaves while typing one written answer |
| `POLLS`, `POLL_PAUSE_SECONDS` | `4`, `4` | Status checks on the results page |
| `ITERATIONS` | `1` | Journeys per student |
| `LOAD_TEST_PASSWORD` | the one `seed.mjs` prints | Set the same value for `seed.mjs` and `k6` if you changed it |
| `SAVE_ACTION_ID`, `FINISH_ACTION_ID` | found automatically | Only if k6 says it could not find them (see Troubleshooting) |

Three good runs, from friendly to brutal:
1. the default (what a normal lesson looks like);
2. `-e RAMP_SECONDS=0` (everybody logs in at once);
3. `-e SAVE_PAUSE_SECONDS=1 -e RAMP_SECONDS=10` (everybody types non-stop).

## The pass / fail rules (thresholds) and why

k6 prints a green tick or a red cross next to each rule, and **exits with an error if any rule fails**.

| Rule | Why this number |
| --- | --- |
| `http_req_failed < 1%` | Fewer than 1 request in 100 may fail. A student seeing an error is a bad experience; the page retries autosaves, so a rare blip is survivable |
| `http_req_duration p(95) < 1000 ms` | 95 of every 100 requests must finish within a second. People notice a pause beyond about one second |
| `checks > 99%` | k6 also checks the *content*: the login really redirects, the autosave really says `"ok":true`, Finish really works |
| `login` p(95) < 3000 ms | Checking a password is **deliberately slow** (scrypt), so login is allowed longer |
| `autosave` p(95) < 500 ms | The busiest request. If it is slow the "Saved" indicator lags |
| `finish` p(95) < 1500 ms | Finish does a bit more work (it marks the instant answers) |
| `status` p(95) < 500 ms | A tiny request many students repeat |
| `journeys_completed ≥ 99%` | At least 99 in 100 students got all the way to the end |

`p(95)` means "95% of requests were faster than this". A rule fails if the number is **bigger** than shown.

## How to read the results

At the end k6 prints something like this (numbers below are made up):

```
 ✓ http_req_failed................: 0.12%  ✓ 31 ✗ 25800
 ✓ http_req_duration..............: avg=84ms  p(90)=190ms p(95)=310ms max=2.1s
     { step:login }...............: p(95)=1.4s     <- the slow-by-design one
     { step:autosave }............: p(95)=210ms
 ✓ checks.........................: 99.9%
 ✓ journeys_completed.............: 299 (of 300)
   iterations.....................: 300
   vus_max........................: 300
```

1. **Look at the ticks first.** All green = the site coped. Any ✗ names the rule that failed.
2. **`http_req_failed`**: if it is not near 0, something is erroring. Look at the site's log (window 1) at the same time.
3. **Compare `p(95)` with `max`.** A good `p(95)` with a huge `max` means a few unlucky requests waited. A bad `p(95)` means *most* people felt it.
4. **`step:` lines** tell you *which* part is slow:
   - `login` slow → the server's CPU is busy hashing passwords. Real fix: more CPU, or tell students to log in over a minute instead of all at once.
   - `autosave` slow → the database is the bottleneck. Try `DB_POOL_MAX` a little higher (never above what the database allows).
   - `finish` slow → many students pressing Finish together; usually fine and short-lived.
5. **`journeys_completed` less than expected** → students dropped out; the failed `checks` names the step.

## Running it later against a staging copy of the live site

Never test the live site: 300 fake students would fill your real database and could lock real students out.
Instead make a **staging copy** on Railway:

1. In Railway make a **second project** (or environment) called e.g. `alevel-staging` with its own Postgres.
2. Deploy this same code to it ([README.md](../README.md), part B), with **`RUN_WORKER=0`** and **no** `ANTHROPIC_API_KEY`, and **no** real student data.
3. Get the staging database's **public** address from the Railway dashboard (Postgres → Variables → `DATABASE_PUBLIC_URL`). It contains a password: type it with `read -s`, do not paste it into chats:
   ```bash
   read -s -p "STAGING database address: " DATABASE_URL; echo; export DATABASE_URL
   LOAD_TEST_DATABASE_IS_THROWAWAY=yes DATABASE_SSL=1 node load-test/seed.mjs
   unset DATABASE_URL
   ```
4. Run `BASE_URL=https://your-staging-address node load-test/smoke.mjs`, then k6 with `-e BASE_URL=https://your-staging-address`.
5. Run the same `read -s` + `cleanup.mjs` afterwards, then delete the staging project.

The scripts **refuse Neon addresses** even with the override. They cannot tell a staging database from a live one on any other
host: **you** are responsible for pointing them at the staging one. Check the host name they print.

Notes for a staging run: all 300 fake students come from *your* single internet address, so Railway's own protections may
throttle you (look for `429` in `railway logs --http`); that is a testing artefact, not a bug. The site's login limit is
deliberately high (150 failed attempts per address) and only *failed* logins count, so 300 good logins are fine.

## Troubleshooting

| Problem | Likely cause |
| --- | --- |
| `REFUSED: ... not a local database` | Your `DATABASE_URL` is not on this computer. Read the message; use `LOAD_TEST_DATABASE_IS_THROWAWAY=yes` only for a real throwaway/staging database |
| `The database has no tables yet` | Start the site once against that database (window 1) first |
| `smoke.mjs`: `Login did not work` | Seed not run, or `LOAD_TEST_PASSWORD` differs between the seed and the test |
| k6: `could not find the autosave / Finish action ids` | The ids are read from the site's script files. Set them by hand: open the test page in a browser, DevTools → Network, press autosave, copy the `Next-Action` request header value of the save request; do the same for Finish. Then `-e SAVE_ACTION_ID=... -e FINISH_ACTION_ID=...` |
| Lots of `401`/`redirect` failures | The site was restarted with a new `SESSION_SECRET` mid-test |
| Everything fails at once | The site is not running, wrong `BASE_URL`, or you started it without `COOKIE_SECURE=0` on plain http |

## What I checked, and what I could not

I wrote and tested this on a Mac with **no Postgres, no Docker and no k6**, and I did not install any of them. So:

- ✅ **Seed, cleanup and the safety rules**: covered by automated tests on an in-memory database (they also check that real data is never removed and that Neon is always refused).
- ✅ **The journey itself**: `smoke.mjs` and a stand-in runner that executes `k6-load-test.js`'s own code through `curl` both completed the whole journey against a real copy of the site (46 requests, every check passed). A test also proves the helper code inside the k6 file behaves exactly like `protocol.mjs`.
- ✅ **300 students at once** (a quick Node stand-in, not k6) all finished the whole journey with zero errors when the site used one database connection. **The timings from that run mean nothing:** the stand-in database was a single-threaded in-memory one. (With several connections it produced errors that came from the stand-in database mixing connections up, not from the site.)
- ❌ **k6 itself was not run.** The script is written in plain ES2015 and a test checks it avoids newer syntax, but a real `k6 run` is the first time it meets k6. If k6 rejects something, the error names the line.
- ❌ **No real timings.** Only a real run on real Postgres can tell you if 95% of requests are under a second. That is exactly what this folder is for.
- ✅ **Query plans** (`tests/query-plans.test.ts`): with 300 students, about 9,000 attempts and 110,000 answers, every query a student triggers (login, pages, autosave, finish, status, results, progress) and the marking worker's queries use indexes. The teacher's pages read whole tables only because one class is about a tenth of all attempts, which takes a few milliseconds. No missing index was found, so no new migration was needed.
