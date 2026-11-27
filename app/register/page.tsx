import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, homePathFor } from "@/lib/auth";
import { listClasses } from "@/lib/classes";
import { RegisterForm } from "./RegisterForm";

export default async function RegisterPage() {
  const user = await getCurrentUser();
  if (user) redirect(homePathFor(user));

  const classes = await listClasses();

  return (
    <div className="card narrow">
      <h1>Create your account</h1>
      {classes.length === 0 ? (
        // The teacher must create the classes first (Admin → Classes).
        <p className="muted">No classes have been set up yet. Please ask your teacher.</p>
      ) : (
        <RegisterForm classes={classes} />
      )}
      <p className="muted">
        Already registered? <Link href="/login">Log in</Link>
      </p>
    </div>
  );
}
