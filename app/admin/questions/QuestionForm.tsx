"use client";
// One form used for BOTH "add a question" and "edit a question". Uses the same
// field names (and the same validation on the server) as the CSV columns.
//
// Subject = a dropdown of the existing subjects (create new ones on the Subjects page).
// Topic   = a text box with suggestions from the chosen subject: pick an existing topic
//           or just type a new one (it is created when you save).
import { useActionState, useState } from "react";
import type { FormState } from "@/app/actions/auth";

type Props = {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  initial: Record<string, string>; // starting values
  questionId?: number; // set when editing
  submitLabel: string;
  subjects: { id: number; name: string }[];
  topicsBySubject: Record<string, string[]>; // subject id -> its topic names
};

export function QuestionForm({ action, initial, questionId, submitLabel, subjects, topicsBySubject }: Props) {
  const [state, formAction, pending] = useActionState(action, {} as FormState);
  // After a failed save, show what the admin typed instead of the starting values.
  const v = (name: string) => state.values?.[name] ?? initial[name] ?? "";
  const [subjectId, setSubjectId] = useState(v("subject_id"));
  // The type decides which extra boxes are shown (fill_blank: blanks, match: items).
  const [type, setType] = useState(v("type") || "long");

  return (
    <form action={formAction} className="form">
      {questionId && <input type="hidden" name="id" value={questionId} />}

      <div className="form-grid">
        <label>
          Subject
          <select name="subject_id" value={subjectId} onChange={(e) => setSubjectId(e.target.value)} required>
            <option value="">Choose a subject…</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        <label>
          Topic <span className="muted">(pick one or type a new one)</span>
          <input type="text" name="topic" list="topic-list" defaultValue={v("topic")} maxLength={100} required />
        </label>
        <label>
          Level
          <select name="level" defaultValue={v("level") || "AS"}>
            <option value="AS">AS</option>
            <option value="A2">A2</option>
          </select>
        </label>
        <label>
          Type
          <select name="type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="long">long (AI marks it after the test)</option>
            <option value="short">short (exact answer)</option>
            <option value="mcq">mcq (multiple choice)</option>
            <option value="fill_blank">fill_blank (type words into blanks)</option>
            <option value="match">match (match items to choices)</option>
          </select>
        </label>
        <label>
          Max marks
          <input type="number" name="max_marks" defaultValue={v("max_marks") || "1"} min={1} max={100} required />
        </label>
      </div>
      {/* Suggestions change with the chosen subject. */}
      <datalist id="topic-list">
        {(topicsBySubject[subjectId] ?? []).map((t) => <option key={t} value={t} />)}
      </datalist>

      <label>
        Question
        <textarea name="question" defaultValue={v("question")} rows={4} maxLength={5000} required />
      </label>

      {type === "fill_blank" && (
        <p className="muted">Write the blanks in the question as {"{{1}}"}, {"{{2}}"}, ... and give one line per blank below.</p>
      )}

      <label>
        Marking scheme <span className="muted">(long only — one scheme point per line)</span>
        <textarea name="marking_scheme" defaultValue={v("marking_scheme")} rows={5} />
      </label>

      {type === "fill_blank" && (
        <label>
          Blanks <span className="muted">(fill_blank only — one line per blank, in order; accepted answers separated by |, add &quot; @2&quot; for 2 marks, default 1; the marks must add up to max marks)</span>
          <textarea name="blanks" defaultValue={v("blanks")} rows={4} placeholder="Pa|pascal&#10;N|newton @2" />
        </label>
      )}

      {type === "match" && (
        <label>
          Items <span className="muted">(match only — the numbered left-hand items, one per line, 1 to 20)</span>
          <textarea name="items" defaultValue={v("items")} rows={4} />
        </label>
      )}

      <label>
        Options <span className="muted">(mcq: one per line, 2 to 8 · match: the lettered choices A, B, C... one per line, 2 to 8)</span>
        <textarea name="options" defaultValue={v("options")} rows={4} />
      </label>

      <label>
        Correct answer{" "}
        <span className="muted">(mcq: letter such as B, or the exact option text · short: accepted answer, one alternative per line · match: one line per item like 1=B, add &quot; @2&quot; for 2 marks)</span>
        <textarea name="correct_answer" defaultValue={v("correct_answer")} rows={2} />
      </label>

      <label>
        Image <span className="muted">(optional — web address or a path starting with /)</span>
        <input type="text" name="image_url" defaultValue={v("image_url")} maxLength={500} />
      </label>

      {state.error && <p className="error" role="alert">{state.error}</p>}
      <div className="toolbar">
        <button type="submit" className="btn" disabled={pending}>{submitLabel}</button>
      </div>
    </form>
  );
}
