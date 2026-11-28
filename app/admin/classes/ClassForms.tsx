"use client";
import Link from "next/link";
import { useActionState } from "react";
import { createClassAction, renameClassAction } from "@/app/actions/classes";
import type { FormState } from "@/app/actions/auth";

const initial: FormState = {};

export function AddClassForm() {
  const [state, formAction, pending] = useActionState(createClassAction, initial);
  return (
    <form action={formAction} className="inline-form">
      <input type="text" name="name" placeholder="e.g. Year 12 Physics" maxLength={60} required />
      <button type="submit" className="btn" disabled={pending}>Add class</button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
    </form>
  );
}

// One row of the class table: shows the name as an editable field.
export function ClassRow({ id, name, students }: { id: number; name: string; students: number }) {
  const [state, formAction, pending] = useActionState(renameClassAction, initial);
  return (
    <tr>
      <td>
        <form action={formAction} className="inline-form">
          <input type="hidden" name="id" value={id} />
          <input type="text" name="name" defaultValue={name} maxLength={60} required aria-label={`Name of ${name}`} />
          <button type="submit" className="btn btn-small btn-ghost" disabled={pending}>Rename</button>
        </form>
        {state.error && <p className="error" role="alert">{state.error}</p>}
      </td>
      <td>{students}</td>
      {/* Phase 5: the class's results page (main class chart + student table). */}
      <td><Link href={`/admin/classes/${id}`}>Results →</Link></td>
    </tr>
  );
}
