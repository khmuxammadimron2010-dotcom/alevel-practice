"use client";
// During a test the student types every word: paste, drop, copy and cut are blocked on this page, and each blocked attempt is counted
// for the teacher who checks the test. Typing, dictation and the keyboard's own suggestions still work. Renders only a short notice.
import { useEffect } from "react";

function report(event: "paste" | "copy") {
  try {
    void fetch("/api/presence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event, visible: true, path: window.location.pathname }), keepalive: true }).catch(() => undefined);
  } catch {
    /* nothing to do */
  }
}

export function TestGuard() {
  useEffect(() => {
    const block = (kind: "paste" | "copy") => (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      report(kind);
    };
    const onPaste = block("paste");
    const onDrop = block("paste");
    const onCopy = block("copy");
    const onCut = block("copy");
    const onMenu = (e: Event) => e.preventDefault(); // no right-click menu (it holds Copy / Paste)
    const onBeforeInput = (e: Event) => {
      const type = (e as InputEvent).inputType;
      if (type === "insertFromPaste" || type === "insertFromDrop" || type === "insertFromYank") {
        e.preventDefault();
        report("paste");
      }
    };
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("drop", onDrop, true);
    document.addEventListener("copy", onCopy, true);
    document.addEventListener("cut", onCut, true);
    document.addEventListener("contextmenu", onMenu, true);
    document.addEventListener("beforeinput", onBeforeInput, true);
    return () => {
      document.removeEventListener("paste", onPaste, true);
      document.removeEventListener("drop", onDrop, true);
      document.removeEventListener("copy", onCopy, true);
      document.removeEventListener("cut", onCut, true);
      document.removeEventListener("contextmenu", onMenu, true);
      document.removeEventListener("beforeinput", onBeforeInput, true);
    };
  }, []);

  return (
    <p className="muted test-notice" role="note">
      In a test you type every answer yourself: copy and paste are switched off. Your teacher can see when you leave this page.
    </p>
  );
}
