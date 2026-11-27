import { requireUser } from "@/lib/auth";

// Student home. Phase 3 will list subjects/topics, test history and progress here.
export default async function DashboardPage() {
  const user = await requireUser();

  return (
    <div className="card">
      <h1>Welcome, {user.name}</h1>
      <p>{user.className ? <>Class: <strong>{user.className}</strong></> : `Logged in as ${user.role}.`}</p>
      <p className="muted">Practice tests will appear here in a later phase.</p>
    </div>
  );
}
