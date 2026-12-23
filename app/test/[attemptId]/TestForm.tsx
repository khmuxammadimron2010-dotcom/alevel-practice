"use client";
// The test page's form: shows every question, AUTOSAVES answers while the student types,
// and finishes the test (with a confirm step).
//
// How the saving works, in plain words:
//  - Typing marks a question "unsaved" and (re)starts a short timer (800 ms). When the
//    student pauses, the unsaved answers are sent to the server one at a time. A multiple
//    choice click is sent straight away.
//  - If the network drops, the answers stay in the browser, the bar says "No connection",
//    and we retry by ourselves (2 s, 4 s, 8 s ... up to 30 s) and again the moment the
//    browser says it is back online.
//  - "Finish" first makes sure EVERYTHING is saved. If something could not be saved, the test
//    is NOT finished and the student is told, so no answer can be lost.
//  - Typing is kept in refs, not React state, so a 50-question page stays fast on a school laptop.
//  - "Saved" must never be a lie, so three extra safety nets:
//      * every few seconds, and before every save, we compare what is REALLY in the boxes with
//        what we last saved (covers autofill, typing before the page finished loading, ...);
//      * a save that hangs for 15 s counts as failed and is retried;
//      * every save carries an increasing number; the server ignores a late, older one, so a
//        slow request can never overwrite a newer answer.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { finishAttemptAction, saveAnswerAction, sendAnswerAction } from "@/app/actions/attempts";
import { QuestionText } from "@/components/QuestionText";
import type { TestQuestion } from "@/lib/student/attempts";
import {
  MAX_BLANK_CHARS,
  isAnswered,
  parseFillAnswer,
  parseMatchAnswer,
  serialiseFillAnswer,
  serialiseMatchAnswer,
  splitBlankText,
} from "@/lib/question-answer";
import {
  MAX_ANSWER_CHARS,
  findQuestionParts,
  maxCharsPerPart,
  parsePartAnswers,
  rowsForMarks,
  serialisePartAnswers,
  type QuestionLayout,
} from "@/lib/question-parts";

type SaveStatus = "saved" | "saving" | "unsaved" | "offline" | "login" | "error";

const DEBOUNCE_MS = 800;
const FIRST_RETRY_MS = 2000;
const MAX_RETRY_MS = 30_000;
const SAVE_TIMEOUT_MS = 15_000;
const DOM_CHECK_MS = 4000;
const LETTERS = "ABCDEFGH";

/**
 * A multi-part LONG question shown with one answer box per part (lib/question-parts.ts): the parts, their labels, the
 * answer per part when the page opened, and the longest text one box may hold. Null = the single big box, as before:
 * the question has no parts, OR an answer was already saved in another form (e.g. one free text from before the part
 * boxes existed). That old text is shown untouched in the single box rather than squeezed into the first part's box,
 * where it would be stored (and marked) as the answer to that one part only. Worked out once per question.
 */
type PartMode = { layout: QuestionLayout; labels: string[]; initial: string[]; maxChars: number };
const partModes = new WeakMap<TestQuestion, PartMode | null>();

function partMode(q: TestQuestion): PartMode | null {
  if (q.type !== "long") return null;
  if (partModes.has(q)) return partModes.get(q) ?? null;
  let mode: PartMode | null = null;
  const layout = findQuestionParts(q.text, q.maxMarks);
  if (layout) {
    const labels = layout.parts.map((p) => p.label);
    const initial = parsePartAnswers(q.answer ?? "", labels);
    if (initial) mode = { layout, labels, initial, maxChars: maxCharsPerPart(labels) };
  }
  partModes.set(q, mode);
  return mode;
}

/**
 * What is REALLY on the screen for a fill_blank, match or multi-part long question, as the text that gets saved. Null if the
 * boxes are not on the page. (fill_blank: one text box per blank, data-part = the blank's number from 0; match: one radio group
 * per item, named `q<id>-item<k>`; long with parts: one textarea per part, data-part = the part's number from 0.) Reading the
 * boxes themselves means typing, autofill and clicks are all noticed the same way.
 */
function readStructured(q: TestQuestion): string | null {
  if (q.type === "long") {
    const mode = partMode(q);
    if (!mode) return null;
    const boxes = document.querySelectorAll<HTMLTextAreaElement>(`textarea[data-qid="${q.id}"][data-part]`);
    if (boxes.length === 0) return null;
    const values = mode.labels.map(() => "");
    boxes.forEach((box) => {
      const k = Number(box.dataset.part);
      if (Number.isInteger(k) && k >= 0 && k < values.length) values[k] = box.value;
    });
    return serialisePartAnswers(mode.labels, values);
  }
  if (q.type === "fill_blank") {
    const boxes = document.querySelectorAll<HTMLInputElement>(`input[data-qid="${q.id}"][data-part]`);
    if (boxes.length === 0) return null;
    const values = parseFillAnswer("", q.blankCount ?? boxes.length);
    boxes.forEach((box) => {
      values[Number(box.dataset.part)] = box.value;
    });
    return serialiseFillAnswer(values);
  }
  if (q.type === "match") {
    const count = q.items?.length ?? 0;
    if (!document.querySelector(`input[data-qid="${q.id}"]`)) return null;
    const values: (number | null)[] = [];
    for (let k = 0; k < count; k++) {
      const chosen = document.querySelector<HTMLInputElement>(`input[name="q${q.id}-item${k}"]:checked`);
      values.push(chosen ? Number(chosen.value) : null);
    }
    return serialiseMatchAnswer(values);
  }
  return null;
}

/** The same answer written the one standard way, so "nothing changed" can be told apart from a real change. */
function canonical(q: TestQuestion, text: string): string {
  if (q.type === "fill_blank") return serialiseFillAnswer(parseFillAnswer(text, q.blankCount ?? undefined));
  if (q.type === "match") return serialiseMatchAnswer(parseMatchAnswer(text, q.items?.length ?? undefined));
  const mode = partMode(q);
  if (mode) {
    const values = parsePartAnswers(text, mode.labels);
    return values ? serialisePartAnswers(mode.labels, values) : text;
  }
  return text;
}

/** Give up waiting for a save after SAVE_TIMEOUT_MS (a stalled connection must not freeze the page). */
function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("save timed out")), SAVE_TIMEOUT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const STATUS_TEXT: Record<SaveStatus, string> = {
  saved: "✓ Saved",
  saving: "Saving…",
  unsaved: "Unsaved changes…",
  offline: "No connection. Your answers are kept here and will save automatically when you are back online.",
  login: "You have been logged out. Open the login page in a new tab, log in, then come back here and keep typing.",
  error: "Something went wrong while saving. We will try again.",
};

export function TestForm({ attemptId, questions, teacherChecks = false }: { attemptId: number; questions: TestQuestion[]; teacherChecks?: boolean }) {
  const router = useRouter();
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [confirming, setConfirming] = useState(false);
  const [answered, setAnswered] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  // Answers already sent to the teacher (locked), and the one being sent right now.
  const [sent, setSent] = useState<Set<number>>(() => new Set(questions.filter((q) => q.sent).map((q) => q.id)));
  const [sendingId, setSendingId] = useState<number | null>(null);
  const [sendError, setSendError] = useState<{ id: number; text: string } | null>(null);

  // Not React state: typing must not re-render the whole page.
  const latest = useRef<Record<number, string>>(Object.fromEntries(questions.map((q) => [q.id, q.answer])));
  const dirty = useRef(new Set<number>()); // questions whose latest text is not saved yet
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryMs = useRef(FIRST_RETRY_MS);
  const running = useRef<Promise<boolean> | null>(null); // the save pass in progress, if any
  const leaving = useRef(false); // true once we are on our way to the results page
  const flushRef = useRef<() => Promise<boolean>>(async () => true); // lets timers call the newest flush
  const lastSeq = useRef(0); // the number sent with the previous save

  /** An increasing number for each save (clock based, never repeats within this page). */
  function nextSeq(): number {
    lastSeq.current = Math.max(Date.now(), lastSeq.current + 1);
    return lastSeq.current;
  }

  /**
   * Compare what is really in the boxes with what we think we have. Anything different is
   * marked unsaved. Returns true if it found a difference.
   */
  function syncFromDom(): boolean {
    let found = false;
    for (const q of questions) {
      let value: string | null = null;
      if (q.type === "mcq" || q.type === "pic_mcq") {
        const chosen = document.querySelector<HTMLInputElement>(`input[name="q${q.id}"]:checked`);
        value = chosen ? chosen.value : null; // (a chosen option cannot be un-chosen)
      } else if (q.type === "fill_blank" || q.type === "match" || partMode(q)) {
        value = readStructured(q);
        // Compare in the standard form, so an untouched question saved as "" is not mistaken for a change.
        if (value !== null && value === canonical(q, latest.current[q.id])) value = null;
      } else {
        value = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-qid="${q.id}"]`)?.value ?? null;
      }
      if (value !== null && value !== latest.current[q.id]) {
        latest.current[q.id] = value;
        dirty.current.add(q.id);
        found = true;
      }
    }
    return found;
  }

  function scheduleRetry() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current(), retryMs.current);
    retryMs.current = Math.min(retryMs.current * 2, MAX_RETRY_MS);
  }

  /** Save every unsaved answer. Resolves true when nothing is left unsaved. */
  async function flush(): Promise<boolean> {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    while (running.current) await running.current; // let a save already in progress finish first
    syncFromDom(); // never trust "nothing changed" without looking at the real boxes
    if (dirty.current.size === 0) return true;

    const pass = (async () => {
      setStatus("saving");
      while (dirty.current.size > 0) {
        const id = dirty.current.values().next().value as number;
        const text = latest.current[id];
        let result;
        try {
          result = await withTimeout(saveAnswerAction(attemptId, id, text, nextSeq()));
        } catch {
          setStatus("offline"); // network problem or timeout: keep the answers, retry later
          scheduleRetry();
          return false;
        }
        if (!result.ok) {
          if (result.reason === "locked") {
            dirty.current.delete(id); // already sent to the teacher: it cannot change, so there is nothing to save
            continue;
          }
          if (result.reason === "finished") {
            leaving.current = true; // already finished (e.g. in another tab): go to the results
            router.replace(`/test/${attemptId}/results`);
          } else {
            setStatus(result.reason === "login" ? "login" : "error");
            if (result.reason !== "login") scheduleRetry();
          }
          return false;
        }
        // If the student typed more while this was saving, the text differs: keep it unsaved, loop again.
        if (latest.current[id] === text) dirty.current.delete(id);
      }
      retryMs.current = FIRST_RETRY_MS;
      setStatus("saved");
      return true;
    })();

    running.current = pass;
    try {
      return await pass;
    } finally {
      running.current = null;
    }
  }
  flushRef.current = flush;

  /** The student changed an answer. */
  function changed(questionId: number, value: string, immediately = false) {
    latest.current[questionId] = value;
    dirty.current.add(questionId);
    setStatus("unsaved");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current(), immediately ? 0 : DEBOUNCE_MS);
  }

  useEffect(() => {
    const backOnline = () => {
      retryMs.current = FIRST_RETRY_MS;
      void flushRef.current();
    };
    const wentOffline = () => {
      if (dirty.current.size > 0) setStatus("offline");
    };
    // Switching tab or locking the phone: try to save what is pending.
    const hidden = () => {
      if (document.visibilityState === "hidden" && dirty.current.size > 0) void flushRef.current();
    };
    // Closing the tab with unsaved answers: ask the browser to warn the student.
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current.size > 0 && !leaving.current) e.preventDefault();
    };
    // Safety net: every few seconds, notice anything typed that no event told us about.
    const domCheck = setInterval(() => {
      if (syncFromDom()) {
        setStatus("unsaved");
        void flushRef.current();
      }
    }, DOM_CHECK_MS);
    window.addEventListener("online", backOnline);
    window.addEventListener("offline", wentOffline);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      clearInterval(domCheck);
      window.removeEventListener("online", backOnline);
      window.removeEventListener("offline", wentOffline);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("beforeunload", beforeUnload);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  /** "Send to teacher" for one answer: save everything first, then lock this answer and hand it to the teacher. */
  async function send(questionId: number) {
    setSendingId(questionId);
    setSendError(null);
    try {
      if (!(await flush())) {
        setSendError({ id: questionId, text: "Your answers have not been saved yet. Wait until it says Saved, then try again." });
        return;
      }
      const result = await sendAnswerAction(attemptId, questionId);
      if (result.ok) {
        setSent((prev) => new Set(prev).add(questionId));
        return;
      }
      const text =
        result.reason === "empty" ? "Write or choose an answer first, then send it."
        : result.reason === "finished" ? "This test is already finished."
        : result.reason === "login" ? "You have been logged out. Log in again in a new tab, then try again."
        : result.reason === "rate_limited" ? "Too many requests. Please wait a moment and try again."
        : "That answer could not be sent. Please try again.";
      setSendError({ id: questionId, text });
    } catch {
      setSendError({ id: questionId, text: "Could not send because of a network problem. Your answer is saved. Please try again." });
    } finally {
      setSendingId(null);
    }
  }

  function askToFinish() {
    setAnswered(questions.filter((q) => isAnswered(q.type, latest.current[q.id] ?? "")).length);
    setFinishError(null);
    setConfirming(true);
  }

  async function finish() {
    setFinishing(true);
    setFinishError(null);
    // Everything must be saved first, or the marks would be missing answers.
    if (!(await flush())) {
      setFinishing(false);
      setFinishError("Some answers have not been saved yet. Check your internet connection, wait until it says Saved, then try again.");
      return;
    }
    try {
      const result = await finishAttemptAction(attemptId);
      if (result.ok) {
        leaving.current = true;
        router.push(result.path);
      } else {
        setFinishing(false);
        setFinishError(result.error);
      }
    } catch {
      setFinishing(false);
      setFinishError("Could not finish because of a network problem. Your answers are saved. Please try again.");
    }
  }

  return (
    <div>
      {/* Sticky bar: always shows whether the answers are safe. */}
      <div className={`save-bar save-${status}`} role="status" aria-live="polite">
        {STATUS_TEXT[status]}
      </div>

      {teacherChecks && (
        <p className="muted">
          When an answer is ready, press &quot;Send to teacher&quot; under it, so your teacher can check it while you carry on. A sent answer cannot be
          changed. At the end, press &quot;Finish test&quot; to hand in the whole test.
        </p>
      )}

      {questions.map((q, i) => {
        const parts = partMode(q); // multi-part long question with one box per part (null = one big box)
        const locked = sent.has(q.id); // already sent to the teacher: shown read-only
        return (
        <section className="card question" key={q.id}>
          <div className="q-head">
            <strong>Question {i + 1}</strong>
            <span className="muted">{q.maxMarks} mark{q.maxMarks === 1 ? "" : "s"}</span>
          </div>
          {q.imageUrl && (
            // The figure (photo, diagram, graph) comes FIRST, then the typed question and its parts.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={q.imageUrl} alt="Picture for this question" className="q-image" loading="lazy" />
          )}
          {q.type === "fill_blank" ? (
            // The text with a small text box where each {{n}} was. React text only: the question text is never treated as HTML.
            <p className="q-text qt-fill">
              {splitBlankText(q.text, q.blankCount ?? 0).map((part, k) =>
                part.kind === "text" ? (
                  <span key={k}>{part.text}</span>
                ) : (
                  <input
                    key={k}
                    type="text"
                    className="qt-blank"
                    data-qid={q.id}
                    data-part={part.index}
                    defaultValue={parseFillAnswer(q.answer, q.blankCount ?? 0)[part.index]}
                    maxLength={MAX_BLANK_CHARS}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    disabled={locked}
                    aria-label={`Blank ${part.index + 1} of ${q.blankCount ?? 0}`}
                    onChange={() => {
                      const text = readStructured(q);
                      if (text !== null) changed(q.id, text);
                    }}
                  />
                ),
              )}
            </p>
          ) : parts ? (
            // Only the context above the parts (the parts follow, each with its own box; the "start each answer with its label" line is not needed).
            parts.layout.intro !== "" && <QuestionText text={parts.layout.intro} />
          ) : (
            <QuestionText text={q.text} />
          )}

          {q.type === "mcq" && (
            <fieldset className="options">
              <legend className="sr-only">Choose one answer for question {i + 1}</legend>
              {(q.options ?? []).map((option, index) => (
                <label className="option" key={index}>
                  <input
                    type="radio"
                    name={`q${q.id}`}
                    data-qid={q.id}
                    value={index}
                    defaultChecked={q.answer === String(index)}
                    disabled={locked}
                    onChange={() => changed(q.id, String(index), true)}
                  />
                  <span>{LETTERS[index]}. {option}</span>
                </label>
              ))}
            </fieldset>
          )}

          {q.type === "pic_mcq" && (
            // Picture multiple choice: the question is the picture above; four large tap targets A-D (real radio buttons, so the keyboard,
            // screen readers and autosave work like a normal multiple-choice question). The chosen LETTER's number (0-3) is what is saved.
            <fieldset className="pic-choices">
              <legend className="sr-only">Choose A, B, C or D for question {i + 1}</legend>
              {["A", "B", "C", "D"].map((letter, index) => (
                <label className="pic-choice" key={letter}>
                  <input
                    type="radio"
                    name={`q${q.id}`}
                    data-qid={q.id}
                    value={index}
                    defaultChecked={q.answer === String(index)}
                    disabled={locked}
                    onChange={() => changed(q.id, String(index), true)}
                  />
                  <span className="pic-choice-letter" aria-label={`Answer ${letter}`}>{letter}</span>
                </label>
              ))}
            </fieldset>
          )}

          {q.type === "match" && (
            <div className="qt-match">
              <p className="qt-hint">Choose one letter for each numbered item. Two items may use the same letter.</p>
              <ol className="qt-choices" aria-label="The choices">
                {(q.options ?? []).map((option, index) => (
                  <li key={index}>
                    <span className="qt-letter-tag">{LETTERS[index]}</span> {option}
                  </li>
                ))}
              </ol>
              {(q.items ?? []).map((item, k) => {
                const chosen = parseMatchAnswer(q.answer, q.items?.length)[k];
                return (
                  <fieldset className="qt-fieldset" key={k}>
                    <legend className="sr-only">Item {k + 1}: {item}</legend>
                    <div className="qt-row">
                      <span className="qt-item" aria-hidden="true">{k + 1}. {item}</span>
                      <div className="qt-letters">
                      {(q.options ?? []).map((_, index) => (
                        <label className="qt-letter" key={index}>
                          <input
                            type="radio"
                            name={`q${q.id}-item${k}`}
                            data-qid={q.id}
                            data-part={k}
                            value={index}
                            defaultChecked={chosen === index}
                            disabled={locked}
                            aria-label={`Item ${k + 1}: choice ${LETTERS[index]}`}
                            onChange={() => {
                              const text = readStructured(q);
                              if (text !== null) changed(q.id, text, true);
                            }}
                          />
                          <span>{LETTERS[index]}</span>
                        </label>
                      ))}
                      </div>
                    </div>
                  </fieldset>
                );
              })}
            </div>
          )}

          {q.type === "short" && (
            <input
              type="text"
              className="answer-short"
              data-qid={q.id}
              defaultValue={q.answer}
              maxLength={500}
              autoComplete="off"
              disabled={locked}
              aria-label={`Your answer to question ${i + 1}`}
              placeholder="Type your answer"
              onChange={(e) => changed(q.id, e.target.value)}
            />
          )}

          {q.type === "long" && parts && (
            // Like an exam paper: each part's label, text and [marks], with its own answer space directly underneath.
            // A stem (a labelled line without marks, e.g. "(c) Unicode is a different character set.") is shown in its place, without a box.
            <div className="qt-parts">
              {parts.layout.items.map((item, k) => (
                <div className="qt-part" key={k}>
                  <span className="qt-part-label">{item.label}</span>
                  {item.text !== "" && <QuestionText text={item.text} className="qt-part-text" inline />}
                  {item.kind === "part" && (
                    <>
                      <span className="qt-part-marks">
                        [{item.marks}]<span className="sr-only"> mark{item.marks === 1 ? "" : "s"}</span>
                      </span>
                      <textarea
                        className="qt-part-answer"
                        data-qid={q.id}
                        data-part={item.index}
                        defaultValue={parts.initial[item.index]}
                        rows={rowsForMarks(item.marks)}
                        maxLength={parts.maxChars}
                        disabled={locked}
                        aria-label={`Your answer to part ${item.label} of question ${i + 1}`}
                        placeholder={`Write your answer to ${item.label} here`}
                        onChange={() => {
                          const text = readStructured(q);
                          if (text !== null) changed(q.id, text);
                        }}
                      />
                    </>
                  )}
                </div>
              ))}
            </div>
          )}

          {q.type === "long" && !parts && (
            <textarea
              className="answer-long"
              data-qid={q.id}
              defaultValue={q.answer}
              rows={8}
              maxLength={MAX_ANSWER_CHARS}
              disabled={locked}
              aria-label={`Your answer to question ${i + 1}`}
              placeholder="Write your answer here"
              onChange={(e) => changed(q.id, e.target.value)}
            />
          )}

          {teacherChecks && q.type !== "pic_mcq" && (
            // One button per question: sends THIS answer to the teacher now (locked afterwards). Marks stay hidden until the whole test is checked.
            <div className="q-send">
              {locked ? (
                <p className="q-sent" role="status">✓ Sent to your teacher</p>
              ) : (
                <button type="button" className="btn btn-small btn-ghost" onClick={() => void send(q.id)} disabled={sendingId !== null || finishing}>
                  {sendingId === q.id ? "Sending…" : `Send question ${i + 1} to teacher`}
                </button>
              )}
              {sendError?.id === q.id && <p className="error" role="alert">{sendError.text}</p>}
            </div>
          )}
        </section>
        );
      })}

      <div className="card section finish-box">
        {!confirming ? (
          <button type="button" className="btn" onClick={askToFinish}>
            Finish test
          </button>
        ) : (
          <div role="alertdialog" aria-labelledby="finish-title">
            <h2 id="finish-title">Finish this test?</h2>
            <p>
              You have answered {answered} of {questions.length} question{questions.length === 1 ? "" : "s"}.
              <br />
              <strong>After you finish you cannot change your answers.</strong>
              {teacherChecks && (
                <>
                  <br />
                  {sent.size} of them {sent.size === 1 ? "is" : "are"} already sent to your teacher.
                  <br />
                  Your teacher will check the test. You will see your score when they have finished.
                </>
              )}
            </p>
            <div className="toolbar">
              <button type="button" className="btn" onClick={finish} disabled={finishing}>
                {finishing ? "Finishing…" : teacherChecks ? "Yes, finish and hand in my test" : "Yes, finish and mark my test"}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)} disabled={finishing}>
                No, keep working
              </button>
            </div>
          </div>
        )}
        {finishError && <p className="error" role="alert">{finishError}</p>}
      </div>
    </div>
  );
}
