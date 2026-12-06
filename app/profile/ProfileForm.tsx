"use client";
// Add, replace or remove your OWN picture. It only calls /profile/avatar (upload) and removeMyPictureAction (server action);
// both use the logged-in person from the session, never anything typed here.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { removeMyPictureAction } from "@/app/actions/profile";

const MAX_BYTES = 1024 * 1024;

export function ProfileForm({ hasPicture }: { hasPicture: boolean }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "done"; text: string } | null>(null);
  const [removing, startRemoving] = useTransition();

  async function upload() {
    const file = fileRef.current?.files?.[0];
    if (!file) return setMessage({ kind: "error", text: "Please choose a picture first." });
    if (file.size > MAX_BYTES) return setMessage({ kind: "error", text: "That picture is bigger than 1 MB. Please choose a smaller one." });
    setBusy(true);
    setMessage(null);
    try {
      const body = new FormData();
      body.set("file", file);
      const res = await fetch("/profile/avatar", { method: "POST", body });
      const isJson = res.headers.get("content-type")?.includes("application/json");
      const data = (isJson ? await res.json() : {}) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setMessage({ kind: "error", text: data.error ?? "The upload failed. Please try again." });
      } else {
        if (fileRef.current) fileRef.current.value = "";
        setMessage({ kind: "done", text: "Your picture was saved." });
        router.refresh();
      }
    } catch {
      setMessage({ kind: "error", text: "Could not upload the picture. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  function remove() {
    startRemoving(async () => {
      const result = await removeMyPictureAction();
      setMessage(result.error ? { kind: "error", text: result.error } : { kind: "done", text: result.done ?? "Removed." });
      if (!result.error) router.refresh();
    });
  }

  return (
    <div className="pf-form">
      <label className="pz-file">
        <span>Add or replace your picture (JPEG, PNG or WebP, up to 1 MB)</span>
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" aria-describedby="pf-privacy" />
      </label>
      <div className="pf-actions">
        <button type="button" className="btn btn-small" onClick={upload} disabled={busy || removing}>
          {busy ? "Uploading…" : "Upload picture"}
        </button>
        {hasPicture && (
          <button type="button" className="btn btn-small btn-ghost" onClick={remove} disabled={busy || removing}>
            {removing ? "Removing…" : "Remove my picture"}
          </button>
        )}
      </div>
      <p id="pf-privacy" className="muted pf-help">
        Teachers and the Main Admin can see your picture. Other students cannot. It is shrunk to a small square and its
        location and camera details are removed. <Link href="/privacy">Read more</Link>.
      </p>
      {message && (
        <p className={message.kind === "error" ? "error" : "success"} role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
