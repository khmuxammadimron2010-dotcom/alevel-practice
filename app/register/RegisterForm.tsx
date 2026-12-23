"use client";
import { useActionState, useState } from "react";
import { registerAction, type FormState } from "@/app/actions/auth";
import { googleRegisterAction } from "@/app/actions/google";
import type { ClassRow } from "@/lib/classes";
import { SPELL_EVENT } from "@/components/wow/ShapeStage";
import { markArrival } from "@/components/wow/welcome-flag";
import { useLaptopFocus } from "@/components/wow/useLaptopFocus";

const initial: FormState = {};
type AccountType = "student" | "teacher" | "outside";

// The register form. At the top a two-option toggle chooses "I am a student" / "I am a teacher":
//  - outside: name, email, password, contact number (no class, no code; the Hakimov approves the account)
//  - student: name, email, password, tick your class, class access code
//  - teacher: name, email, password, and an optional note for the Hakimov (no access code; the Hakimov approves the account)
// The server decides what the account is from the toggle ONLY; it ignores any other field a browser might add.
// "Continue with Google" is a second button in the same form: it sends the same choices (and the class + code for a student),
// which the server checks BEFORE going to Google (see app/actions/google.ts).
export function RegisterForm({ classes, googleEnabled, notice }: { classes: ClassRow[]; googleEnabled: boolean; notice: string | null }) {
  const [state, formAction, pending] = useActionState(registerAction, initial);
  const [googleState, googleAction, googlePending] = useActionState(googleRegisterAction, initial);
  const values = state.values ?? googleState.values;
  const [type, setType] = useState<AccountType>(values?.accountType === "teacher" || values?.accountType === "outside" ? values.accountType : "student");
  const error = state.error ?? googleState.error ?? notice;
  const firstBox = useLaptopFocus();
  // The dots on the side panel spell the first name while it is typed (it stays in this browser).
  const spell = (name: string) => window.dispatchEvent(new CustomEvent(SPELL_EVENT, { detail: name.trim().split(/\s+/)[0] }));

  return (
    <form action={formAction} onSubmit={() => markArrival("new")} className="form pub-form">
      {error && <p className="error" role="alert">{error}</p>}

      {/* The choice at the top. Two radio buttons shown as a toggle: works with the keyboard, no JavaScript needed to submit. */}
      <fieldset className="account-toggle">
        <legend className="sr-only">Are you a student, a teacher, or from outside the school?</legend>
        <label className={type === "student" ? "account-option is-selected" : "account-option"}>
          <input type="radio" name="accountType" value="student" checked={type === "student"} onChange={() => setType("student")} />
          I am a student
        </label>
        <label className={type === "teacher" ? "account-option is-selected" : "account-option"}>
          <input type="radio" name="accountType" value="teacher" checked={type === "teacher"} onChange={() => setType("teacher")} />
          I am a teacher
        </label>
        <label className={type === "outside" ? "account-option is-selected" : "account-option"}>
          <input type="radio" name="accountType" value="outside" checked={type === "outside"} onChange={() => setType("outside")} />
          I am outside the school
        </label>
      </fieldset>

      <label>
        Your name
        <input type="text" name="name" defaultValue={values?.name} autoComplete="name" required ref={firstBox} onChange={(e) => spell(e.target.value)} />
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
      ) : type === "outside" ? (
        <>
          <label>
            Contact number <span className="muted">(so the school can reach you)</span>
            <input type="tel" name="contactNumber" defaultValue={values?.contactNumber} autoComplete="tel" inputMode="tel" maxLength={30} required />
          </label>
          <p className="muted pub-note">You do not need a class or a class access code. After you register, please wait until the owner (admin) approves your account.</p>
        </>
      ) : (
        <>
          <label>
            What do you teach? <span className="muted">(optional, the school reads this)</span>
            <textarea name="note" rows={3} maxLength={500} defaultValue={values?.note} />
          </label>
          <p className="muted pub-note">A teacher account must be approved by the school before you can use the site. You do not need a class access code.</p>
        </>
      )}

      <button type="submit" className="btn pub-submit" disabled={pending || googlePending}>
        {pending ? "Creating account…" : type === "teacher" ? "Ask for a teacher account" : type === "outside" ? "Ask for an account" : "Create account"}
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
              : type === "outside"
                ? "With Google you still need to type your contact number above, and wait for the admin's approval."
                : "A teacher who signs up with Google also waits for the school's approval."}
          </p>
        </>
      )}
    </form>
  );
}
