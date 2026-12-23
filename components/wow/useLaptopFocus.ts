"use client";
// Puts the cursor in the first box of a form, on a computer only. On a phone `autoFocus` made the page jump down to the box
// (past the moving picture) and opened the keyboard before anybody asked for it.
import { useEffect, useRef } from "react";

export function useLaptopFocus() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (window.matchMedia("(hover: hover) and (min-width: 821px)").matches) ref.current?.focus({ preventScroll: true });
  }, []);
  return ref;
}
