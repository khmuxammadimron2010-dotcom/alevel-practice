"use client";
import { useEffect, useMemo, useState } from "react";
import { LIVE_REFRESH_MS, type LiveStudent } from "@/lib/presence-types";

const ORDER = { online: 0, away: 1, offline: 2 } as const;

function ago(seconds: number | null): string {
  if (seconds === null) return "not seen yet";
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
}

// "14:05" for today, otherwise "3 Dec, 14:05" (the teacher's own clock).
function when(iso: string | null): string {
  if (!iso) return "not yet";
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? `today ${time}` : `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

function Card({ s }: { s: LiveStudent }) {
  const word = s.status === "online" ? "Online" : s.status === "away" ? `Away ${s.awayForSeconds} s` : "Offline";
  return (
    <li className={`live-card live-card-${s.status}`}>
      <span className="live-name">{s.name}</span>
      <span className="live-status"><span className="live-dot" aria-hidden="true" />{word}</span>
      {s.status !== "offline" && s.enteredAt && <span className="live-meta">Came in {when(s.enteredAt)}</span>}
      {s.status === "offline" && <span className="live-meta">Last online {s.lastOnlineAt ? when(s.lastOnlineAt) : ago(s.lastSeenSecondsAgo)}</span>}
      {s.topic && <span className="live-meta">In a test: {s.topic}</span>}
      {s.topic && (s.awayCount ?? 0) + (s.pasteBlocks ?? 0) > 0 && (
        <span className="live-meta">Left the page {s.awayCount} time{s.awayCount === 1 ? "" : "s"} · copy/paste blocked {s.pasteBlocks}</span>
      )}
    </li>
  );
}

export function LiveBoard({ who = "students" }: { who?: "students" | "teachers" }) {
  const [students, setStudents] = useState<LiveStudent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [classFilter, setClassFilter] = useState("");

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const res = await fetch(who === "teachers" ? "/admin/live/data?who=teachers" : "/admin/live/data", { cache: "no-store" });
        if (!res.ok) throw new Error("bad answer");
        const data = (await res.json()) as LiveStudent[];
        if (!stopped) {
          setStudents(data);
          setFailed(false);
        }
      } catch {
        if (!stopped) setFailed(true);
      }
      if (!stopped) timer = setTimeout(load, LIVE_REFRESH_MS);
    }
    void load();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [who]);

  const classes = useMemo(() => [...new Set((students ?? []).map((s) => s.className ?? "No class"))].sort(), [students]);
  const shown = (students ?? []).filter((s) => classFilter === "" || (s.className ?? "No class") === classFilter);
  const groups = new Map<string, LiveStudent[]>();
  for (const s of shown) {
    const key = s.className ?? (who === "teachers" ? "Teachers" : "No class");
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const count = (status: LiveStudent["status"]) => shown.filter((s) => s.status === status).length;

  if (students === null) return <p className="muted">{failed ? "Could not load. Trying again…" : "Loading…"}</p>;

  return (
    <div>
      <div className="live-bar">
        {who === "students" && (
        <label>
          Class{" "}
          <select value={classFilter} onChange={(e) => setClassFilter(e.target.value)} aria-label="Class">
            <option value="">All classes</option>
            {classes.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        )}
        <span className="live-counts" role="status">
          <span className="badge badge-done">{count("online")} online</span>
          <span className="badge badge-marking">{count("away")} away</span>
          <span className="badge badge-queued">{count("offline")} offline</span>
        </span>
        {failed && <span className="error" role="alert">Connection lost. Trying again…</span>}
      </div>
      {groups.size === 0 && <p className="muted">There are no {who} yet.</p>}
      {[...groups.entries()].map(([name, list]) => (
        <section key={name}>
          <h2 className="live-class">{name}</h2>
          <ul className="plain-list live-grid">
            {[...list].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name)).map((s) => (
              <Card key={s.id} s={s} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
