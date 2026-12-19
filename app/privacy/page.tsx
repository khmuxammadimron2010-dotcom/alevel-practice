import Link from "next/link";
import { getEffectiveSiteSettings } from "@/lib/site-settings-server";
import { teachersMarkEverything } from "@/lib/teacher-checking";

export const metadata = { title: "Privacy" };

// Public page (no login needed). It only states what the site really does. It needs no user, so it never reads the session.
export default async function PrivacyPage() {
  const school = (await getEffectiveSiteSettings()).schoolName;

  return (
    <div className="card section pf-privacy-page">
      <h1>Privacy</h1>
      <p className="muted">How {school} practice site handles your information, in plain words.</p>

      <h2>What the site stores</h2>
      <p>
        Your name, your email address, your class, the answers you type in tests and the marks you get. If your school allows it
        and you choose to add one, it also stores your profile picture.
      </p>

      <h2>When you are on the site</h2>
      <p>
        While you are logged in, the site notes when you arrive, when you leave, and whether the site is open in front or you have
        switched to another tab or window. Your teachers can see this. During a test it also counts how many times you left the test page
        and how many times a copy or paste was blocked. Copy and paste are switched off in tests: you type every answer yourself.
        Nothing is recorded about what you do in other tabs or programs.
      </p>

      <h2>Who can see a profile picture</h2>
      <ul>
        <li>You can see your own picture.</li>
        <li>Teachers and the Main Admin can see it.</li>
        <li>Other students cannot see it. They see the standard student logo instead.</li>
        <li>Visitors who are not logged in cannot see it.</li>
      </ul>

      <h2>How pictures are protected</h2>
      <p>
        A picture is only sent to people who are logged in and allowed to see it. It does not have a public link. When you
        upload a picture it is resized to a small square and its extra details, such as location and camera information, are
        removed. The original file is never kept.
      </p>

      <h2>Removing your picture</h2>
      <p>
        Open <Link href="/profile">My profile</Link> and choose &quot;Remove my picture&quot;, or ask the Main Admin to remove it.
        The Main Admin can also switch personal pictures off for everyone: stored pictures are then hidden and the standard logo
        is shown.
      </p>

      <h2>Books</h2>
      <p>
        Books and PDFs shared here are for classroom use only and must not be shared outside the school; the school only adds
        books it has the right to share. Opening a book is logged only as a download count limit (no reading history is kept).
      </p>

      {teachersMarkEverything() ? (
        <>
          <h2>Who marks your tests</h2>
          <p>
            Your teachers read your answers and give the marks. Answers are never marked by an AI on its own.
            Written answers in tests that were marked automatically earlier were sent to Anthropic&apos;s Claude AI service.
          </p>
          <p>
            A teacher can press a button to ask an AI helper for a suggested mark. Then the question, the school&apos;s answer guide and
            your written answer (without your name) are sent through OpenRouter to an AI model such as Google Gemini. The
            suggestion is only shown to the teacher, who decides the mark. The site asks for providers that do not store or
            train on this data, but their own privacy rules also apply.
          </p>
        </>
      ) : (
        <>
          <h2>Marking with AI</h2>
          <p>
            After you finish a test, your written answers (with the question and the school&apos;s answer guide, without your name) are sent to an
            AI service so that they can be marked: Anthropic&apos;s Claude, or a model such as Google Gemini through OpenRouter. The
            site asks for providers that do not store or train on this data, but their own privacy rules also apply.
            Multiple choice is marked by the site itself. You see the AI&apos;s marks straight away, marked as provisional, until a
            teacher has read your answer and confirmed or changed the mark. Teachers can change any mark.
          </p>
        </>
      )}

      <p className="notice-amber">Ask your school office or the Main Admin if you have questions about your data.</p>
    </div>
  );
}
