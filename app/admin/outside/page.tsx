import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listOutsidePeople, type OutsideRow } from "@/lib/admin/outside";
import { formatDate } from "@/lib/format";
import { OutsideStatusButton } from "./OutsideForms";

export const metadata = { title: "Outside people" };

const STATUS_TEXT = { pending: "Waiting", approved: "Approved", rejected: "Rejected", deactivated: "Deactivated" } as const;

function Who({ p }: { p: OutsideRow }) {
  return (
    <>
      <td>{p.name}{p.usesGoogle && <span className="muted"> (Google)</span>}</td>
      <td>
        {p.email}
        <br />
        <span className={`badge ${p.usesGoogle ? "badge-approved" : "badge-rejected"}`}>{p.usesGoogle ? "email verified by Google" : "email NOT verified"}</span>
      </td>
      <td>{p.contactNumber ?? <span className="muted">–</span>}</td>
    </>
  );
}

// Hakimov ONLY (requireAdmin runs first; every button calls an action that checks again).
// People from outside the school: waiting first, then approved, then rejected / deactivated.
export default async function OutsidePeoplePage() {
  await requireAdmin();
  const people = await listOutsidePeople();
  const pending = people.filter((p) => p.status === "pending").reverse(); // oldest request first
  const approved = people.filter((p) => p.status === "approved");
  const others = people.filter((p) => p.status === "rejected" || p.status === "deactivated");

  return (
    <div>
      <p><Link href="/admin">← Admin</Link></p>
      <h1>Outside people</h1>
      <p className="muted">People who are not in the school registered here with a contact number. They can use nothing until you approve them.</p>

      <div className="card section">
        <h2>Waiting for approval ({pending.length})</h2>
        {pending.length === 0 ? (
          <p className="muted">Nobody is waiting.</p>
        ) : (
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>Contact number</th><th>Registered</th><th>Decision</th></tr></thead>
            <tbody>
              {pending.map((p) => (
                <tr key={p.id}>
                  <Who p={p} />
                  <td>{formatDate(p.createdAt)}</td>
                  <td>
                    <div className="row-actions">
                      <OutsideStatusButton userId={p.id} name={p.name} kind="approve" emailVerified={p.usesGoogle} />
                      <OutsideStatusButton userId={p.id} name={p.name} kind="reject" />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card section">
        <h2>Approved ({approved.length})</h2>
        {approved.length === 0 ? (
          <p className="muted">Nobody approved yet.</p>
        ) : (
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>Contact number</th><th>Approved</th><th></th></tr></thead>
            <tbody>
              {approved.map((p) => (
                <tr key={p.id}>
                  <Who p={p} />
                  <td>{p.changedAt ? formatDate(p.changedAt) : <span className="muted">–</span>}</td>
                  <td><OutsideStatusButton userId={p.id} name={p.name} kind="deactivate" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card section">
        <h2>Rejected or deactivated ({others.length})</h2>
        {others.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>Contact number</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {others.map((p) => (
                <tr key={p.id}>
                  <Who p={p} />
                  <td><span className={`badge badge-${p.status}`}>{STATUS_TEXT[p.status]}</span></td>
                  <td><OutsideStatusButton userId={p.id} name={p.name} kind="approve" label="Approve again" emailVerified={p.usesGoogle} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
