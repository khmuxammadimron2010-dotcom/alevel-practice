"use client";
// The buttons on /admin/teachers. They only call the Main Admin's actions (app/actions/teachers.ts), which check on the
// server who is calling; this file never touches the database.
import { useActionState } from "react";
import { approveTeacherAction, deactivateTeacherAction, rejectTeacherAction, type TeacherActionState } from "@/app/actions/teachers";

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
// NOT verified shows a clear warning in the confirm step (it only warns: the Main Admin may still approve).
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
