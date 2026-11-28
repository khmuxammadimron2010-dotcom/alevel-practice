"use client";
// "Move to another class": a dropdown and a Save button on the teacher's student page.
// It only calls the admin action (which calls requireAdmin again).
import { useActionState } from "react";
import { moveStudentAction, type MoveState } from "@/app/actions/students";

const initial: MoveState = {};

export function MoveClassForm({ studentId, classId, classes }: { studentId: number; classId: number | null; classes: { id: number; name: string }[] }) {
  const [state, formAction, pending] = useActionState(moveStudentAction, initial);
  return (
    <form action={formAction} className="inline-form">
      <input type="hidden" name="student_id" value={studentId} />
      <select name="class_id" defaultValue={classId ? String(classId) : ""} aria-label="Class" required>
        {classId === null && <option value="" disabled>Choose a class</option>}
        {classes.map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
      </select>
      <button type="submit" className="btn btn-small" disabled={pending}>Save</button>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.done && <p className="success" role="status">{state.done}</p>}
    </form>
  );
}
