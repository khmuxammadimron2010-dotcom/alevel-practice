"use client";
// The buttons on /admin/teachers. They only call the Hakimov's actions (app/actions/teachers.ts), which check on the
// server who is calling; this file never touches the database.
import { useActionState } from "react";
import { approveTeacherAction, deactivateTeacherAction, rejectTeacherAction, saveTeacherSubjectsAction, type TeacherActionState } from "@/app/actions/teachers";

const initial: TeacherActionState = {};

const ACTIONS = { approve: approveTeacherAction, reject: rejectTeacherAction, deactivate: deactivateTeacherAction } as const;
const LABELS = { approve: "Approve", reject: "Reject", deactivate: "Deactivate" } as const;
const CONFIRM = {
  approve: null,
  reject: (name: string) => `Reject ${name}? They will not be able to use the site.`,
  deactivate: (name: string) => `Deactivate ${name}? They are blocked on their next page load.`,
} as const;

const UNVERIFIED_APPROVE = (name: string) =>
  `WARNING: ${name}'s email has NOT been verified. Anyone can type any email address when they sign up, so this may not be who you think it is. ` +
  `Approving gives full teacher access (every student's results and the marking schemes). Approve only if you know this person. Approve anyway?`;

/** Approve / Reject / Deactivate for one teacher. */
// `emailVerified` = Google has confirmed this teacher's email. A password sign-up never proves the email, so approving one that is
// NOT verified shows a clear warning in the confirm step (it only warns: the Hakimov may still approve).
export function TeacherStatusButton({ teacherId, name, kind, label, emailVerified = true }: { teacherId: number; name: string; kind: keyof typeof ACTIONS; label?: string; emailVerified?: boolean }) {
  const [state, formAction, pending] = useActionState(ACTIONS[kind], initial);
  const ask = kind === "approve" && !emailVerified ? UNVERIFIED_APPROVE : CONFIRM[kind];
  return (
    <form
      action={formAction}
      className="inline-form"
      onSubmit={(event) => {
        if (ask && !window.confirm(ask(name))) event.preventDefault();
      }}
    >
      <input type="hidden" name="teacher_id" value={teacherId} />
      <button type="submit" className={kind === "approve" ? "btn btn-small" : "btn btn-small btn-ghost"} disabled={pending}>
        {pending ? "Saving…" : (label ?? LABELS[kind])}
      </button>
      {state.error && <span className="error" role="alert">{state.error}</span>}
    </form>
  );
}

/** Tick boxes: the subjects whose finished tests this teacher checks. */
export function TeacherSubjectsForm({ teacherId, name, subjects, chosen }: { teacherId: number; name: string; subjects: { id: number; name: string }[]; chosen: number[] }) {
  const [state, formAction, pending] = useActionState(saveTeacherSubjectsAction, initial);
  if (subjects.length === 0) return <span className="muted">No subjects yet.</span>;
  return (
    <form action={formAction} className="ck-subjects">
      <input type="hidden" name="teacher_id" value={teacherId} />
      {/* The key makes the boxes start fresh from what is saved after every save. */}
      <fieldset className="ck-subject-list" key={chosen.join(",")}>
        <legend className="sr-only">Subjects {name} checks</legend>
        {subjects.map((s) => (
          <label key={s.id} className="ck-subject">
            <input type="checkbox" name="subject_id" value={s.id} defaultChecked={chosen.includes(s.id)} />
            {s.name}
          </label>
        ))}
      </fieldset>
      <button type="submit" className="btn btn-small" disabled={pending}>
        {pending ? "Saving…" : "Save subjects"}
      </button>
      {state.error && <span className="error" role="alert">{state.error}</span>}
      {state.done && <span className="muted" role="status">{state.done}</span>}
    </form>
  );
}
