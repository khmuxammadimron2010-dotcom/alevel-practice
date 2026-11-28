"use client";
import { useActionState } from "react";
import { changePasswordAction, type PasswordFormState } from "@/app/actions/password";

const initial: PasswordFormState = {};

export function ChangePasswordForm({ forced }: { forced: boolean }) {
  const [state, formAction, pending] = useActionState(changePasswordAction, initial);
  return (
    <form action={formAction} className="form pub-form">
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.success && (
        <p className="success" role="status">Your password was changed. You were logged out on your other devices.</p>
      )}
      <label>
        {forced ? "Temporary password (the one your teacher gave you)" : "Current password"}
        <input type="password" name="current" autoComplete="current-password" required autoFocus />
      </label>
      <label>
        New password <span className="muted">(at least 8 characters)</span>
        <input type="password" name="next" autoComplete="new-password" minLength={8} required />
      </label>
      <label>
        New password again
        <input type="password" name="confirm" autoComplete="new-password" minLength={8} required />
      </label>
      <button type="submit" className="btn pub-submit" disabled={pending}>
        {pending ? "Saving…" : forced ? "Save and continue" : "Change password"}
      </button>
    </form>
  );
}
