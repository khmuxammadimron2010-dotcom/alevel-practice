"use client";
// Keeps the results page up to date while the test is waiting to be marked. LIGHT on purpose, because a
// whole class may be waiting at once:
//  - it asks a tiny status endpoint (one indexed query), not the whole page,
//  - it starts at 4 s and slows down to every 30 s,
//  - it pauses while the browser tab is hidden,
//  - it STOPS as soon as the attempt is done (and does nothing at all if it already is).
// When the status changes, the page is refreshed once to show the new marks.
import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function ResultsPoller({ attemptId, status }: { attemptId: number; status: string }) {
  const router = useRouter();

  useEffect(() => {
    if (status === "done") return; // nothing left to wait for

    let delay = 4000;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;

    const check = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        try {
          const res = await fetch(`/api/attempts/${attemptId}/status`, { cache: "no-store" });
          if (res.status === 401 || res.status === 404) return; // logged out or not ours: stop asking
          if (res.ok) {
            const data = (await res.json()) as { status: string };
            if (data.status !== status) {
              router.refresh(); // new marks to show; the effect restarts with the new status
              return;
            }
          }
        } catch {
          // offline: just try again later
        }
      }
      delay = Math.min(delay * 1.25, 30_000);
      timer = setTimeout(check, delay);
    };

    timer = setTimeout(check, delay);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [attemptId, status, router]);

  if (status === "done") return null;
  return <p className="muted">This page checks for new marks by itself, so you do not need to reload it.</p>;
}
