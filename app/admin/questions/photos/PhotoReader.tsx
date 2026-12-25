"use client";
// "Let the AI type them": asks the server for one photo after the other, three at a time. Every result is saved at once, so stopping or
// closing the page loses nothing. The texts are drafts: they are used only after the Hakimov looked at them (./check).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { tryProblemsAgainAction } from "@/app/actions/photo-drafts";
import type { ReadOutcome } from "./read/route";

const AT_ONCE = 3;
const BUSY_WAITS = [10, 30, 60]; // seconds; after that the run stops

type Run = { total: number; done: number; typed: number; problems: number };

export function PhotoReader({ subjectId, unread, waiting, problems }: { subjectId: number; unread: number[]; waiting: number; problems: number }) {
  const router = useRouter();
  const stop = useRef(false);
  const [run, setRun] = useState<Run | null>(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const tryAgain = tryProblemsAgainAction.bind(null, subjectId);

  // Leaving the page stops the run.
  useEffect(() => () => { stop.current = true; }, []);

  async function start(count: number) {
    const todo = unread.slice(0, count);
    stop.current = false;
    setMessage("");
    setWorking(true);
    setRun({ total: todo.length, done: 0, typed: 0, problems: 0 });

    const halt = (why: string) => { stop.current = true; setMessage(why); };
    async function worker() {
      for (let id = todo.shift(); id !== undefined && !stop.current; id = todo.shift()) {
        for (let tries = 0; !stop.current; tries++) {
          const outcome = await ask(id);
          if (outcome.result === "stop") { halt(outcome.message); break; }
          if (outcome.result !== "busy") {
            setRun((r) => r && { ...r, done: r.done + 1, typed: r.typed + (outcome.result === "typed" ? 1 : 0), problems: r.problems + (outcome.result === "problem" ? 1 : 0) });
            break;
          }
          if (tries >= BUSY_WAITS.length) { halt(`${outcome.message} Try again later: everything so far is saved.`); break; }
          await new Promise((resolve) => setTimeout(resolve, BUSY_WAITS[tries] * 1000));
        }
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    setWorking(false);
    router.refresh(); // the new numbers
  }

  return (
    <div>
      <p>
        The AI that checks answers can also read these photos and type them out. You compare each text with its photo, and only then
        students get the text. The photo question is kept, so you can always go back.
      </p>
      <p><b>{unread.length}</b> not read yet · <b>{waiting}</b> waiting for your check · <b>{problems}</b> could not be typed</p>

      <div className="toolbar">
        {!working && unread.length > 0 && (
          <>
            {unread.length > 5 && <button type="button" className="btn" onClick={() => void start(5)}>Try 5 photos first</button>}
            <button type="button" className={unread.length > 5 ? "btn btn-ghost" : "btn"} onClick={() => void start(unread.length)}>
              {unread.length === 1 ? "Read the 1 photo" : `Read all ${unread.length} photos`}
            </button>
          </>
        )}
        {working && <button type="button" className="btn btn-ghost" onClick={() => { stop.current = true; setMessage("Stopping after the photos that are being read now…"); }}>Stop</button>}
        {waiting + problems > 0 && <Link className="btn" href={`/admin/questions/photos/check?subject=${subjectId}`}>Check the texts</Link>}
        {!working && problems > 0 && (
          <form action={tryAgain}>
            <button type="submit" className="btn btn-ghost">Try the {problems} failed again</button>
          </form>
        )}
      </div>

      {run && (
        <p role="status">
          {working ? `Reading… ${run.done} of ${run.total}. Keep this page open.` : `${run.done} of ${run.total} photos read.`}{" "}
          {run.typed} typed, {run.problems} could not be typed.
        </p>
      )}
      {run && <progress className="adm-meter" max={run.total} value={run.done} aria-label="Photos read" />}
      {message && <p className="notice-amber" role="alert">{message}</p>}
      {unread.length > 0 && <p className="muted">Each photo uses a little of your OpenRouter credit. Photos use at most half of the daily AI limit; the rest is kept for marking.</p>}
    </div>
  );
}

async function ask(id: number): Promise<ReadOutcome> {
  try {
    const res = await fetch("/admin/questions/photos/read", { method: "POST", body: String(id) });
    if (res.redirected) return { result: "stop", message: "You are logged out. Log in again, then go on." };
    if (res.ok && res.headers.get("content-type")?.includes("application/json")) return (await res.json()) as ReadOutcome;
  } catch {
    // no connection: the same as busy
  }
  return { result: "busy", message: "The website could not be reached." };
}
