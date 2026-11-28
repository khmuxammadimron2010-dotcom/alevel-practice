"use client";
// The "Reset password" button on one row of the students table.
// Step 1: the button. Step 2: "Are you sure?" (a reset logs the student out everywhere).
// Step 3: the temporary password, shown ONCE. It is only kept in this component's memory:
// reload the page and it is gone for good (the database only has a hash of it).
import { useActionState, useState } from "react";
import { resetPasswordAction, type ResetState } from "@/app/actions/students";

export function ResetPasswordButton({ studentId, name }: { studentId: number; name: string }) {
  const [state, formAction, pending] = useActionState(resetPasswordAction, {} as ResetState);
  const [asking, setAsking] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [copied, setCopied] = useState(false);

  if (state.reset) {
    if (hidden) return <span className="muted">Password reset ✓ (hidden)</span>;
    return (
      <div className="temp-password-box" role="status">
        <div>Temporary password for <b>{state.reset.name}</b>:</div>
        <div className="temp-password">{state.reset.tempPassword}</div>
        <p className="muted">
          Give it to the student now. <b>It is shown only once.</b> They must choose their own password when they log in.
        </p>
        <div className="toolbar">
          <button
            type="button"
            className="btn btn-small"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(state.reset!.tempPassword);
                setCopied(true);
              } catch {
                setCopied(false); // clipboard blocked: the teacher can select and copy it by hand
              }
            }}
          >
            {copied ? "Copied ✓" : "Copy"}
          </button>
          <button type="button" className="btn btn-small btn-ghost" onClick={() => setHidden(true)}>
            Hide
          </button>
        </div>
      </div>
    );
  }

  if (!asking) {
    return (
      <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsking(true)}>
        Reset password
      </button>
    );
  }

  return (
    <form action={formAction} className="inline-form">
      <input type="hidden" name="student_id" value={studentId} />
      <span>Reset the password of <b>{name}</b>? They will be logged out everywhere.</span>
      <button type="submit" className="btn btn-small" disabled={pending}>
        {pending ? "Resetting…" : "Yes, reset"}
      </button>
      <button type="button" className="btn btn-small btn-ghost" onClick={() => setAsking(false)} disabled={pending}>
        Cancel
      </button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </form>
  );
}
