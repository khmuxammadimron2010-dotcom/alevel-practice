import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { listSubjects } from "@/lib/admin/subjects";
import { UploadForm } from "./UploadForm";

// Admin: bulk-import questions and marking schemes from a CSV file into ONE chosen subject.
export default async function UploadPage() {
  await requireStaff();
  const subjects = await listSubjects();

  return (
    <div>
      <p><Link href="/admin/questions">← Questions</Link></p>
      <h1>Upload questions (CSV)</h1>

      <div className="card section">
        <h2>1. Get the template</h2>
        <p>
          <a href="/admin/questions/template" className="btn btn-small">Download CSV template</a>
        </p>
        <p className="muted">
          Open it in Excel or Google Sheets, replace the example rows with your questions, and save as CSV.
        </p>

        <table className="table">
          <thead><tr><th>Column</th><th>What to put in it</th></tr></thead>
          <tbody>
            <tr>
              <td><code>subject</code></td>
              <td>
                <b>Optional.</b> Leave it empty: the subject you choose below is used. If you fill it in, it must be
                the same subject, otherwise that row is rejected (this stops typos creating new subjects).
              </td>
            </tr>
            <tr><td><code>topic</code></td><td>Created automatically inside the chosen subject the first time it appears. Capital letters don&apos;t matter.</td></tr>
            <tr><td><code>level</code></td><td><code>AS</code> or <code>A2</code></td></tr>
            <tr><td><code>type</code></td><td><code>long</code> (AI marks it after the test), <code>short</code>, <code>mcq</code>, <code>fill_blank</code> or <code>match</code> (the last four are marked instantly)</td></tr>
            <tr><td><code>question</code></td><td>The question text</td></tr>
            <tr><td><code>max_marks</code></td><td>Whole number, 1 to 100</td></tr>
            <tr><td><code>marking_scheme</code></td><td><b>long only.</b> One scheme point per line inside the cell.</td></tr>
            <tr><td><code>options</code></td><td><b>mcq and match.</b> 2 to 8 choices, one per line (match: they are lettered A, B, C…).</td></tr>
            <tr><td><code>correct_answer</code></td><td><b>mcq:</b> the letter (A, B, C…) or exact option text. <b>short:</b> the accepted answer; put alternatives on separate lines. <b>match:</b> one line per item, like <code>1=B</code> (add <code> @2</code> for 2 marks, default 1).</td></tr>
            <tr><td><code>blanks</code></td><td><b>fill_blank only (optional column).</b> Write the blanks in the question as <code>{"{{1}}"}</code>, <code>{"{{2}}"}</code>… then give one line per blank, in order. Alternatives are separated by <code>|</code>; add <code> @2</code> for that blank&apos;s marks (default 1), e.g. <code>Pa|pascal @2</code>. The marks must add up to max_marks.</td></tr>
            <tr><td><code>items</code></td><td><b>match only (optional column).</b> The numbered left-hand items, one per line (1 to 20).</td></tr>
          </tbody>
        </table>
      </div>

      <div className="card section">
        <h2>2. Choose the subject and upload</h2>
        <p className="muted">
          Every row is checked first. If any row has a problem, <b>nothing</b> is imported and you get a list of
          problems with row numbers (row 1 is the header). Uploading a question that already exists
          (same topic, level and wording) <b>updates</b> it instead of making a copy.
        </p>
        {subjects.length === 0 ? (
          <p className="error">
            There are no subjects yet. <Link href="/admin/subjects">Add a subject first</Link>, then come back here.
          </p>
        ) : (
          <UploadForm subjects={subjects} />
        )}
      </div>
    </div>
  );
}
