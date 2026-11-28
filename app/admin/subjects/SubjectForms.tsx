"use client";
import { useActionState } from "react";
import { createSubjectAction, renameSubjectAction } from "@/app/actions/subjects";
import type { FormState } from "@/app/actions/auth";

const initial: FormState = {};

export function AddSubjectForm() {
  const [state, formAction, pending] = useActionState(createSubjectAction, initial);
  return (
    <form action={formAction} className="inline-form">
      <input type="text" name="name" placeholder="e.g. Physics" maxLength={100} required />
      <button type="submit" className="btn" disabled={pending}>Add subject</button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </form>
  );
}

// The name of one subject, shown as an editable field with a Rename button.
export function SubjectNameForm({ id, name }: { id: number; name: string }) {
  const [state, formAction, pending] = useActionState(renameSubjectAction, initial);
  return (
    <form action={formAction} className="inline-form">
      <input type="hidden" name="id" value={id} />
      <input type="text" name="name" defaultValue={name} maxLength={100} required aria-label={`Name of ${name}`} />
      <button type="submit" className="btn btn-small btn-ghost" disabled={pending}>Rename</button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </form>
  );
}
