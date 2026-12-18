"use client";
// Reports a STUDENT's presence to the server: "still here" every 5 seconds, and at once when the tab is hidden, shown again or closed.
// Renders nothing. Only the layout adds it, and only for students. A failed report is ignored (the next one tries again).
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

const BEAT_MS = 5000;

export function PresenceBeat() {
  const path = usePathname();
  const pathRef = useRef(path);
  pathRef.current = path;

  useEffect(() => {
    const send = (event: "beat" | "away" | "back" | "leave", useBeacon = false) => {
      const body = JSON.stringify({ event, visible: document.visibilityState === "visible", path: pathRef.current });
      try {
        if (useBeacon && typeof navigator.sendBeacon === "function") {
          navigator.sendBeacon("/api/presence", new Blob([body], { type: "application/json" }));
        } else {
          void fetch("/api/presence", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => undefined);
        }
      } catch {
        /* nothing to do */
      }
    };
    send("beat");
    const timer = setInterval(() => send("beat"), BEAT_MS);
    const onVisibility = () => send(document.visibilityState === "visible" ? "back" : "away");
    const onHide = () => send("leave", true);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
    };
  }, []);

  // A page change inside the site tells the server which page they are on (a test page is what the teacher sees).
  useEffect(() => {
    void fetch("/api/presence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: "beat", visible: document.visibilityState === "visible", path }), keepalive: true }).catch(() => undefined);
  }, [path]);

  return null;
}
