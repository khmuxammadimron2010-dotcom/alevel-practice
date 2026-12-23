"use client";
import { useActionState } from "react";
import { loginAction, type FormState } from "@/app/actions/auth";
import { googleLoginAction } from "@/app/actions/google";
import { markArrival } from "@/components/wow/welcome-flag";
import { useLaptopFocus } from "@/components/wow/useLaptopFocus";

const initial: FormState = {};

export function LoginForm({ googleEnabled, notice }: { googleEnabled: boolean; notice: string | null }) {
  const [state, formAction, pending] = useActionState(loginAction, initial);
  const error = state.error ?? notice;
  const firstBox = useLaptopFocus();
  return (
    <>
      <form action={formAction} onSubmit={() => markArrival("back")} className="form pub-form">
        {error && <p className="error" role="alert">{error}</p>}
        <label>
          Email
          <input type="email" name="email" defaultValue={state.values?.email} autoComplete="email" required ref={firstBox} />
        </label>
        <label>
          Password
          <input type="password" name="password" autoComplete="current-password" required />
        </label>
        <button type="submit" className="btn pub-submit" disabled={pending}>
          {pending ? "Logging in…" : "Log in"}
        </button>
      </form>
      {googleEnabled && (
        <>
          <p className="or-divider" aria-hidden="true">or</p>
          {/* A separate form (forms cannot be nested). The button only starts the Google sign-in; the server does the rest. */}
          <form action={googleLoginAction}>
            <button type="submit" className="btn btn-ghost btn-block">Continue with Google</button>
          </form>
        </>
      )}
    </>
  );
}
