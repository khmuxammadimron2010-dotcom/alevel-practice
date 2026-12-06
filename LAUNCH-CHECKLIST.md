# Launch checklist: starting with ONE class

Tick each box with a pen or by changing `[ ]` to `[x]`. Do the sections **in order**. Nothing here needs code,
only settings and common sense. The deploy steps themselves are in [README.md](README.md), part B.

The idea: start **small** (one class, a few students first), watch it for a week, then open it up.

---

## 1. Money first (before the AI can spend anything)

- [ ] **Set a monthly spending limit in your Anthropic account** (console.anthropic.com → Settings → **Limits**; the exact menu names change, so look for "spend limit" and verify on the day). Pick a number you are happy to lose in the worst case, for example a small amount for the first month. This is your *real* safety net: it works even if everything else fails.
- [ ] **Set `AI_DAILY_TOKEN_CAP`** on the site (the site's own daily limit; when it is reached, marking pauses until the next UTC day and tests wait safely in the queue).
  - A written answer uses very roughly **1,000 to 3,000 tokens** (the question, the mark scheme and the answer go in, a short reply comes out; questions whose scheme is a picture cost more). I have **not** measured this on real data.
  - For one class of 30 students doing a 6-written-answer test: 180 answers × about 2,500 = **about 450,000 tokens** for the whole class's test.
  - Start with **`1500000`** per day for one class, then look at the teacher dashboard ("AI usage today") after the first real lesson and adjust. If the cap is reached the dashboard shows a red warning.
- [ ] You know where to read your real usage and cost: the Anthropic console's usage page. Check it after the first day.

## 2. Secrets (do this before the site is public)

- [ ] **A fresh `SESSION_SECRET`.** Make a new one just for the live site; do **not** reuse the one in your Mac's `.env`:
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- [ ] **A strong `ADMIN_PASSWORD`**: 14+ characters, not used anywhere else. (It is only used the first time the teacher account is made. Change it later on the site: **Change password**.)
- [ ] **Change `STUDENT_ACCESS_CODE`** to a new code for the live site (not the one you used while testing). Share it only with the class, in person or in a class message, never on a public page.
- [ ] **Neon: reset the database password if it was ever shared** (pasted in a chat, email or screenshot). Neon dashboard → your project → the role → reset password. Then use the new address only on your Mac.
- [ ] **Teachers (new):** register one teacher account yourself and approve it on Admin -> Teachers. Check that a teacher you have NOT approved sees only "Waiting for approval", and that an approved teacher sees every class and student but cannot open the Teachers, Subjects or password-reset pages.
- [ ] **Question owners (new):** existing questions start with no owner. On Admin -> Questions use **Assign questions** to give them to the right teacher (e.g. "only questions with no owner"); a teacher can edit only their own questions. Nothing students see changes.
- [ ] **Google sign-in (optional, new):** if you use it, set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `APP_URL` (the live address, https, no slash at the end) in Railway, and add `https://YOUR-LIVE-ADDRESS/auth/google/callback` to the **Authorized redirect URIs** in the Google console. Try "Continue with Google" with a test account before telling anyone. If you leave them out, the button is hidden.
- [ ] **Anthropic API key**: if it was ever pasted anywhere, make a new key in the console, put the new one in Railway, and delete the old one.
- [ ] Nothing secret is written in a file inside the project except `.env` (which is never uploaded). Quick check: the upload folder from README step 2 has no `.env`.

## 3. Copyright and privacy reminder

- [ ] The question pictures and mark schemes come from **Cambridge past papers, which are copyrighted**. Using them for your own class's practice is one thing; publishing them is another. **Keep the site private:**
  - only people with the **class access code** can register, and the question pictures need a login;
  - do **not** post the website address, the access code, screenshots of questions or the marking schemes on social media, public chats or forums;
  - the `Topical 2021-2025/` folder and any past-paper files **stay on your Mac** (they are never uploaded).
- [ ] You told the school (or whoever is responsible) that student names, emails and answers are stored on this site and that answers are sent to an AI service to be marked.
- [ ] Students' passwords are never visible to anyone (they are stored scrambled). If a student forgets theirs, use the teacher's **Reset password** button.

## 3b. Books

- [ ] **Decide how books are added:** Google Drive links (nothing to set up) and/or uploaded PDFs (needs file storage). Steps are in [README.md](README.md), section "Books".
- [ ] **If you use uploads:** the five storage variables (`STORAGE_ENDPOINT`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, `STORAGE_REGION`) are set on Railway, and the site was redeployed. The Add a book form shows **Upload a PDF**.
- [ ] **The R2 bucket is PRIVATE:** no public access / `r2.dev` address, no custom domain, and the API token is limited to that one bucket (Object Read & Write).
- [ ] **Test upload:** upload one small PDF as the Hakimov, open it as a student (and, on a phone, check it shows; "open it in a new tab" is the fallback).
- [ ] **Test the walls:** a **Hidden** book, a **Teachers only** book and a book for **another class** do NOT appear for a test student, and typing their address (`/books/<number>`) gives "not found". Download buttons appear only for books where you ticked **Allow download**.
- [ ] **Test a Drive book** the same way (open it as a student; remember Drive's own Download setting is separate from ours).
- [ ] **Copyright:** you have the right to share every book you add (the add form reminds you). Keep the site private, as in section 3.
- [ ] **Backups:** you know the PDF files are NOT in the database backup; the originals are kept somewhere else.

## 4. Test with 2 or 3 students FIRST

Before any class uses it, ask 2 or 3 trusted students (or friends on their own phones) to do this. Watch what happens.

- [ ] They register with the access code and tick their class.
- [ ] They start a test, type answers, and see "Saved". (Ask one to **turn off Wi-Fi for 10 seconds** while typing, then on again: it must say it reconnected and keep the text.)
- [ ] One closes the browser **in the middle** and opens it again later: the answers are still there.
- [ ] They press **Finish**. The short and multiple-choice answers show a mark straight away; the written ones say "marking in progress".
- [ ] Within a few minutes the results page updates by itself and shows marks and feedback.
- [ ] You, as the teacher: the dashboard shows the queue empty again; **Classes → Results** shows their scores in the chart; open one attempt and check the AI's marks against the official scheme (**do this for at least 10 answers**; the AI is a helper, you are the final judge).
- [ ] Change one mark with **Save my mark**: the student sees your mark; the total updates.
- [ ] Try the **Reset password** button on one test student; they must be able to log in with the temporary password and are made to choose a new one.
- [ ] A student **cannot** open `/admin` (they land on their own page).
- [ ] You are happy with how the AI marked. If it is too harsh or too generous on some kind of question, note which questions, **tell me**, and fix the marking scheme text before opening it up.

## 5. Day one: what to watch

Keep the **teacher dashboard** (`/admin`) open on your laptop during the lesson. Look at it every few minutes.

| Look at | Healthy | If not |
| --- | --- | --- |
| **Marking queue**: tests waiting / being marked / oldest waiting | Goes up when the class presses Finish, then back down. Oldest waiting under about 10 minutes | Waiting keeps growing → see "If marking stops" |
| **Marking worker** badge | `idle` or `working` | `paused` for a minute or two is normal (the AI is busy). `stopped` or `off` needs you |
| **Answers needing review** | A few is normal | Many at once → the scheme for that question is probably unclear |
| **AI usage today** | Well under the daily cap | The red "cap reached" warning appears → marking waits until tomorrow (UTC) |
| **Health page**: `https://YOUR-ADDRESS/api/health` | `{"ok":true,"marking":"idle"}` | `{"ok":false}` = the site cannot reach its database |
| **Logs** (`npx @railway/cli logs --service alevel-app --lines 200`) | Lines like `attempt 17 done` | `***** MARKING IS STOPPED` or lots of errors |

- [ ] I watched the dashboard during the first lesson.
- [ ] At the end of day one I read the logs once and the Anthropic usage page once.
- [ ] I made a **backup** (README, "Backups") at the end of day one.

## 6. What to tell students

You can read this out or paste it into your class message:

> This is our practice site. Log in with your own email and password and **never share your password**.
> Choose a topic and press **Start**. Your answers **save automatically**: watch for "Saved" at the top.
> If your internet drops, keep typing; it will catch up when it is back. You can leave and come back to carry on.
> Press **Finish** only when you are done: after that you cannot change your answers.
> Multiple-choice and short answers are marked **immediately**. Written answers are marked a few minutes later by an AI
> and your teacher may change the mark: that is why some marks say **provisional**. The results page updates by itself.
> This site is **only for our class**. Please don't share the address, the code, or pictures of the questions with anyone outside.
> If you forget your password, ask me to reset it.

- [ ] I told the class (and mentioned that an AI helps with marking).

## 7. If marking stops

First look at the dashboard badge and `https://YOUR-ADDRESS/api/health`.

1. **Don't panic. Nothing is lost.** Finished tests wait safely in the queue; students' answers are saved. Marking just takes longer.
2. Badge says **`paused`**: wait 2 to 5 minutes. It retries by itself (the AI service is busy or the network blinked).
3. Badge says **`stopped`**, or the log shows `***** MARKING IS STOPPED: ... *****`: read the reason after the colon.
   - "the API key was rejected" → the key is wrong, deleted or expired. Make a new key in the Anthropic console and set it: `npx @railway/cli variable set ANTHROPIC_API_KEY --stdin --service alevel-app` (paste, Enter, Ctrl+D). The site restarts and the queue is worked off.
   - a billing / credit problem → add credit or raise your limit in the Anthropic console, then restart (`npx @railway/cli service restart --service alevel-app`; verify the command with `--help`).
   - "keeps rejecting requests" → something in a request is wrong. Send me the log lines.
4. Badge says **`off`**: `ANTHROPIC_API_KEY` is missing or `RUN_WORKER` is `0`. Fix the variable.
5. The red **cap reached** warning: you hit `AI_DAILY_TOKEN_CAP`. Marking resumes at UTC midnight. To resume sooner, raise the cap (the site restarts and carries on).
6. Still stuck: students can still work and finish tests. **Tell them** "your marks will arrive later today", then mark the important ones yourself from **Review** / the attempt pages (type a mark under each answer).
7. After the problem is fixed, the dashboard's "tests waiting" number should fall to 0.

## 8. When to open it to more classes

Open it up **one class at a time**, at least a few days apart, only when **all** of these are true for the first class:

- [ ] At least **one full week** of normal use with nothing alarming in the logs.
- [ ] No test was lost or stuck, and the queue always emptied.
- [ ] You checked **many** of the AI's marks and are satisfied; the "needs review" list is manageable.
- [ ] The daily token usage is **stable and affordable**, and the monthly spending limit has plenty of room.
- [ ] You ran the [load test](load-test/README.md) on a **staging copy** (never the live site) at roughly the size of the next step (e.g. 60 students for two classes, 300 for the whole school) and it **passed**.
- [ ] You have a recent **backup** you have tested restoring (even once, on a throwaway database).
- [ ] You know how to reset a password, move a student to another class, and override a mark without looking it up.

For each new class: create the class in **Classes**, give them the access code, and repeat section 6 for them.

## 9. Every week

- [ ] Backup (README, "Backups"), and copy it off this Mac.
- [ ] Look at Anthropic usage/cost against your limits.
- [ ] Read the logs for `error` once (`--filter '@level:error'`).
- [ ] Clear the **Answers needing review** list.
- [ ] If a student left, you can leave their account: nothing needs to be deleted for the site to work.
