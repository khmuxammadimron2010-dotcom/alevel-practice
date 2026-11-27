import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, homePathFor } from "@/lib/auth";
import { LoginForm } from "./LoginForm";

export default async function LoginPage() {
  const user = await getCurrentUser();
  if (user) redirect(homePathFor(user)); // already logged in

  return (
    <div className="card narrow">
      <h1>Log in</h1>
      <LoginForm />
      <p className="muted">
        New student? <Link href="/register">Create an account</Link> (you need the class access code).
      </p>
    </div>
  );
}
