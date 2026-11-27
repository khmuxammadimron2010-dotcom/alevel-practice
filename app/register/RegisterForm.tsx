"use client";
import { useActionState } from "react";
import { registerAction, type FormState } from "@/app/actions/auth";
import type { ClassRow } from "@/lib/classes";

const initial: FormState = {};

export function RegisterForm({ classes }: { classes: ClassRow[] }) {
  const [state, formAction, pending] = useActionState(registerAction, initial);
  return (
    <form action={formAction} className="form">
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <label>
        Your name
        <input type="text" name="name" defaultValue={state.values?.name} autoComplete="name" required autoFocus />
      </label>
      <label>
        Email
        <input type="email" name="email" defaultValue={state.values?.email} autoComplete="email" required />
      </label>
      <label>
        Password <span className="muted">(at least 8 characters)</span>
        <input type="password" name="password" autoComplete="new-password" minLength={8} required />
      </label>

      {/* Tick your class. Radio buttons: exactly one can be chosen. */}
      <fieldset className="choices">
        <legend>Which class are you in?</legend>
        {classes.map((c, i) => (
          <label key={c.id} className="choice">
            <input
              type="radio"
              name="classId"
              value={c.id}
              defaultChecked={state.values?.classId === String(c.id)}
              required={i === 0} // one "required" is enough for a radio group
            />
            {c.name}
          </label>
        ))}
      </fieldset>

      <label>
        Class access code
        <input type="text" name="code" autoComplete="off" required />
      </label>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Creating account…" : "Create account"}
      </button>
    </form>
  );
}
