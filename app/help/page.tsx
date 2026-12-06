import Link from "next/link";
import { requireStudent } from "@/lib/auth";
import { teachersMarkEverything } from "@/lib/teacher-checking";

export const metadata = { title: "Help" };

// Student help page: plain words, no JavaScript, no database. Students only (staff are sent to /admin).
// It explains how the test and the marking work; it never shows any answers or marking guidance.
export default async function HelpPage() {
  await requireStudent();
  const teacherChecks = teachersMarkEverything();

  return (
    <div className="help-page stu-page">
      <h1>Help</h1>
      <p className="muted stu-lead">Short answers to the questions students ask most.</p>

      <div className="card section stu-step">
        <span className="stu-step-num" aria-hidden="true">1</span>
        <div className="stu-step-body">
          <h2>Is my work saved?</h2>
          <p>
            Yes. While you type, your answers are saved by themselves every moment. You do not need a save button. The
            bar on the test page tells you what is happening:
          </p>
          <ul className="help-list">
            <li><strong>Saved</strong>: everything you typed is safely stored.</li>
            <li><strong>Saving</strong>: the page is sending your latest changes. It takes a second or two.</li>
            <li>
              <strong>No connection</strong>: your internet dropped. Your answers are kept in your browser and are
              saved by themselves as soon as you are back online. Keep the page open until it says Saved.
            </li>
          </ul>
          <p>If you close the page by mistake, open the test again from &quot;Continue where you left off&quot; on My tests.</p>
        </div>
      </div>

      <div className="card section stu-step">
        <span className="stu-step-num" aria-hidden="true">2</span>
        <div className="stu-step-body">
          <h2>Finishing a test</h2>
          <p>
            When you have answered everything, press <strong>Finish test</strong>. The page asks you to confirm, because
            after you finish you cannot change your answers. It first makes sure every answer is saved; if something could
            not be saved, the test is not finished and you can try again.
          </p>
        </div>
      </div>

      <div className="card section stu-step">
        <span className="stu-step-num" aria-hidden="true">3</span>
        <div className="stu-step-body">
          {teacherChecks ? (
            <>
              <h2>When will I see my marks?</h2>
              <ul className="help-list">
                <li>A teacher checks every test, including the multiple choice questions. Nothing is marked automatically.</li>
                <li>You see no score and no comments until your teacher has checked the whole test, so it can take a while.</li>
                <li>Until then the results page says &quot;Waiting for your teacher&quot; and still shows your own answers. It updates by itself. You can leave and come back later: your test is not lost.</li>
              </ul>
            </>
          ) : (
            <>
              <h2>Why does marking take a while?</h2>
              <ul className="help-list">
                <li>Multiple choice and short answers are marked straight away.</li>
                <li>Written (long) answers are marked after you finish, one test at a time, so it can take a few minutes when many students finish together.</li>
                <li>The results page says &quot;Marking in progress&quot; and updates by itself. You can leave and come back later: your test is not lost.</li>
              </ul>
            </>
          )}
        </div>
      </div>

      <div className="card section stu-step">
        <span className="stu-step-num" aria-hidden="true">4</span>
        <div className="stu-step-body">
          <h2>What does &quot;provisional&quot; mean?</h2>
          <p>
            A mark shown as <strong>provisional</strong> (a hollow dot on your progress chart) means{" "}
            {teacherChecks
              ? "it was given automatically on an earlier test and the marker was not completely sure, so your teacher still has to check it."
              : "the marker was not completely sure, so your teacher will check it."}{" "}
            The mark can still go up or down a little.
          </p>
        </div>
      </div>

      <div className="card section stu-step">
        <span className="stu-step-num" aria-hidden="true">5</span>
        <div className="stu-step-body">
          <h2>When my teacher changes a mark</h2>
          <p>
            If your teacher changes a mark, you will see your teacher&apos;s mark and comment on that question, and the
            word provisional goes away. Your test total is added up again by itself.
          </p>
        </div>
      </div>

      <div className="card section stu-step">
        <span className="stu-step-num" aria-hidden="true">6</span>
        <div className="stu-step-body">
          <h2>Why can&apos;t I see the correct answers?</h2>
          <p>
            Correct answers and the mark scheme are never shown on the website, before or after a test. You see your own
            answer, your mark and short feedback. If you want to understand an answer better, ask your teacher.
          </p>
        </div>
      </div>

      <div className="card section stu-step">
        <span className="stu-step-num" aria-hidden="true">6</span>
        <div className="stu-step-body">
          <h2>Books</h2>
          <p>
            Open <Link href="/books">Books</Link> in the menu to read the books your school has shared with you. They are for
            classroom use only. You can download a book only when your teacher allows it.
          </p>
        </div>
      </div>

      <p><Link href="/dashboard" className="stu-back">← My tests</Link></p>
    </div>
  );
}
