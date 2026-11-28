"use client";
import { useActionState, useState } from "react";
import { registerAction, type FormState } from "@/app/actions/auth";
import { googleRegisterAction } from "@/app/actions/google";
import type { ClassRow } from "@/lib/classes";

const initial: FormState = {};
type AccountType = "student" | "teacher";

// The register form. At the top a two-option toggle chooses "I am a student" / "I am a teacher":
//  - student: name, email, password, tick your class, class access code
//  - teacher: name, email, password, and an optional note for the Main Admin (no access code; the Main Admin approves the account)
// The server decides what the account is from the toggle ONLY; it ignores any other field a browser might add.
// "Continue with Google" is a second button in the same form: it sends the same choices (and the class + code for a student),
// which the server checks BEFORE going to Google (see app/actions/google.ts).
export function RegisterForm({ classes, googleEnabled, notice }: { classes: ClassRow[]; googleEnabled: boolean; notice: string | null }) {
  const [state, formAction, pending] = useActionState(registerAction, initial);
  const [googleState, googleAction, googlePending] = useActionState(googleRegisterAction, initial);
  const values = state.values ?? googleState.values;
  const [type, setType] = useState<AccountType>(values?.accountType === "teacher" ? "teacher" : "student");
  const error = state.error ?? googleState.error ?? notice;

  return (
    <form action={formAction} className="form pub-form">
      {error && <p className="error" role="alert">{error}</p>}

      {/* The choice at the top. Two radio buttons shown as a toggle: works with the keyboard, no JavaScript needed to submit. */}
      <fieldset className="account-toggle">
        <legend className="sr-only">Are you a student or a teacher?</legend>
        <label className={type === "student" ? "account-option is-selected" : "account-option"}>
          <input type="radio" name="accountType" value="student" checked={type === "student"} onChange={() => setType("student")} />
          I am a student
        </label>
        <label className={type === "teacher" ? "account-option is-selected" : "account-option"}>
          <input type="radio" name="accountType" value="teacher" checked={type === "teacher"} onChange={() => setType("teacher")} />
          I am a teacher
        </label>
      </fieldset>

      <label>
        Your name
        <input type="text" name="name" defaultValue={values?.name} autoComplete="name" required autoFocus />
      </label>
      <label>
        Email
        <input type="email" name="email" defaultValue={values?.email} autoComplete="email" required />
      </label>
      <label>
        Password <span className="muted">(at least 8 characters)</span>
        <input type="password" name="password" autoComplete="new-password" minLength={8} required />
      </label>

      {type === "student" ? (
        <>
          {/* Tick your class. Radio buttons: exactly one can be chosen. */}
          {classes.length === 0 ? (
            <p className="muted pub-note">No classes have been set up yet. Please ask your teacher.</p>
          ) : (
            <fieldset className="choices">
              <legend>Which class are you in?</legend>
              {classes.map((c, i) => (
                <label key={c.id} className="choice">
                  <input type="radio" name="classId" value={c.id} defaultChecked={values?.classId === String(c.id)} required={i === 0} />
                  {c.name}
                </label>
              ))}
            </fieldset>
          )}
          <label>
            Class access code
            <input type="text" name="code" autoComplete="off" required />
          </label>
        </>
      ) : (
        <>
          <label>
            What do you teach? <span className="muted">(optional, the Main Admin reads this)</span>
            <textarea name="note" rows={3} maxLength={500} defaultValue={values?.note} />
          </label>
          <p className="muted pub-note">A teacher account must be approved by the Main Admin before you can use the site. You do not need a class access code.</p>
        </>
      )}

      <button type="submit" className="btn pub-submit" disabled={pending || googlePending}>
        {pending ? "Creating account…" : type === "teacher" ? "Ask for a teacher account" : "Create account"}
      </button>

      {googleEnabled && (
        <>
          <p className="or-divider" aria-hidden="true">or</p>
          {/* Same form, other action: no required-field checks in the browser (Google supplies name and email); the server checks the rest. */}
          <button type="submit" formAction={googleAction} formNoValidate className="btn btn-ghost btn-block" disabled={pending || googlePending}>
            {googlePending ? "Going to Google…" : "Continue with Google"}
          </button>
          <p className="muted pub-note">
            {type === "student"
              ? "With Google you still need to tick your class and type the class access code above."
              : "A teacher who signs up with Google also waits for the Main Admin's approval."}
          </p>
        </>
      )}
    </form>
  );
}
