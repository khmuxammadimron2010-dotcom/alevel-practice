"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Re-reads the server data of the CURRENT page every `seconds` seconds (default 10), so a dashboard stays up to date
// without the teacher pressing reload. It does not reload the whole page: scroll position and open menus stay.
// It skips a beat while the tab is hidden (saves the database) and refreshes at once when the tab is shown again.
// It renders nothing, and it only calls router.refresh(), which re-runs the page's own server checks (login, role).
export function AutoRefresh({ seconds = 10 }: { seconds?: number }) {
  const router = useRouter();

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const timer = setInterval(refreshIfVisible, seconds * 1000);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [router, seconds]);

  return null;
}
