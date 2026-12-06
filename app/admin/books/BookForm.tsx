"use client";
// One form for BOTH "add a book" and "edit a book". It only talks to the staff action saveBookAction and to the upload route
// (POST /admin/books/upload), both of which check on the server who is calling. It never receives a storage secret: the page only
// tells it whether uploads are set up (a yes / no).
//
// Uploading a PDF: the file is sent as the RAW request body with XMLHttpRequest (so we can show a real progress bar). The route
// answers with a random storage key; that key goes into a hidden input and the form can only be saved AFTER the upload worked.
import { useActionState, useRef, useState } from "react";
import { saveBookAction, type BookActionState } from "@/app/actions/books";
import { formatFileSize } from "@/lib/books-format";
import { previewDriveFileId } from "./drive-preview";

const MAX_PDF_BYTES = 200 * 1024 * 1024; // the server checks again
const MAX_COVER_BYTES = 1024 * 1024;

export type BookFormInitial = {
  title: string;
  subjectId: number | null;
  level: "AS" | "A2" | "both" | null;
  description: string;
  source: "drive" | "upload";
  driveFileId: string | null;
  fileSize: number | null;
  visibility: "students" | "classes" | "teachers";
  classIds: number[];
  allowDownload: boolean;
  hidden: boolean;
};

type Uploaded = { storageKey: string; size: number; originalName: string };

const EMPTY: BookFormInitial = {
  title: "", subjectId: null, level: null, description: "", source: "drive", driveFileId: null, fileSize: null,
  visibility: "students", classIds: [], allowDownload: false, hidden: false,
};

export function BookForm({
  bookId, initial = EMPTY, subjects, classes, storageConfigured,
}: {
  bookId?: number;
  initial?: BookFormInitial;
  subjects: { id: number; name: string }[];
  classes: { id: number; name: string }[];
  storageConfigured: boolean;
}) {
  const [state, formAction, pending] = useActionState(saveBookAction, {} as BookActionState);
  const [title, setTitle] = useState(initial.title);
  const [subjectId, setSubjectId] = useState(initial.subjectId ? String(initial.subjectId) : "");
  const [level, setLevel] = useState(initial.level ?? "");
  const [description, setDescription] = useState(initial.description);
  // Without storage the upload choice is hidden; an existing upload book keeps its source.
  const [source, setSource] = useState<"drive" | "upload">(initial.source === "upload" ? "upload" : "drive");
  const [driveLink, setDriveLink] = useState(initial.driveFileId ? `https://drive.google.com/file/d/${initial.driveFileId}/view` : "");
  const [visibility, setVisibility] = useState(initial.visibility);
  const [classIds, setClassIds] = useState<number[]>(initial.classIds);
  const [allowDownload, setAllowDownload] = useState(initial.allowDownload);
  const [hidden, setHidden] = useState(initial.hidden);

  // Upload state.
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const [percent, setPercent] = useState<number | null>(null); // null = not uploading
  const [uploadError, setUploadError] = useState("");
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const [coverError, setCoverError] = useState("");

  const driveId = previewDriveFileId(driveLink);
  const uploading = percent !== null;
  const hasExistingFile = initial.source === "upload" && bookId !== undefined;
  const needsFile = source === "upload" && !uploaded && !hasExistingFile;
  const idToSave = state.savedId ?? bookId; // after "saved, but the cover was refused" a second Save edits the same book

  function startUpload(file: File) {
    setUploadError("");
    setUploaded(null);
    if (file.size > MAX_PDF_BYTES) {
      setUploadError(`That file is ${formatFileSize(file.size)}. The biggest PDF allowed is ${formatFileSize(MAX_PDF_BYTES)}.`);
      return;
    }
    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    xhr.open("POST", "/admin/books/upload");
    xhr.setRequestHeader("Content-Type", "application/pdf");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) setPercent(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      xhrRef.current = null;
      setPercent(null);
      let body: { storageKey?: string; size?: number; originalName?: string; error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // not JSON: fall through to the plain message below
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.storageKey) {
        setUploaded({ storageKey: body.storageKey, size: body.size ?? file.size, originalName: body.originalName ?? file.name });
      } else {
        setUploadError(body.error || "The upload did not work. Please try again.");
      }
    };
    xhr.onerror = () => {
      xhrRef.current = null;
      setPercent(null);
      setUploadError("The connection was lost during the upload. Please try again.");
    };
    xhr.onabort = () => {
      xhrRef.current = null;
      setPercent(null);
      setUploadError("Upload cancelled.");
    };
    setPercent(0);
    xhr.send(file);
  }

  function toggleClass(id: number, on: boolean) {
    setClassIds((ids) => (on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id)));
  }

  return (
    <form action={formAction} className="form">
      {idToSave && <input type="hidden" name="id" value={idToSave} />}

      <p className="notice-amber bk-copyright">Only add books the school has the right to share.</p>

      <div className="form-grid">
        <label>
          Title
          <input type="text" name="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required />
        </label>
        <label>
          Subject
          <select name="subject_id" value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            <option value="">No subject</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </label>
        <label>
          Level
          <select name="level" value={level} onChange={(e) => setLevel(e.target.value as typeof level)}>
            <option value="">No level</option>
            <option value="AS">AS</option>
            <option value="A2">A2</option>
            <option value="both">AS and A2</option>
          </select>
        </label>
      </div>

      <label>
        Description <span className="muted">(optional, up to 600 characters)</span>
        <textarea name="description" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={600} />
      </label>

      <label>
        Cover picture <span className="muted">(optional; JPG, PNG or WebP, up to 1 MB)</span>
        <input
          type="file"
          name="cover"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file && file.size > MAX_COVER_BYTES) {
              setCoverError("That picture is bigger than 1 MB. Please choose a smaller one.");
              e.target.value = "";
            } else setCoverError("");
          }}
        />
      </label>
      {coverError && <p className="error" role="alert">{coverError}</p>}

      <fieldset className="choices">
        <legend>Where is the book?</legend>
        <input type="hidden" name="source" value={source} />
        <label className="choice">
          <input type="radio" name="source_choice" checked={source === "drive"} onChange={() => setSource("drive")} />
          Google Drive link
        </label>
        {storageConfigured && (
          <label className="choice">
            <input type="radio" name="source_choice" checked={source === "upload"} onChange={() => setSource("upload")} />
            Upload a PDF
          </label>
        )}
        {!storageConfigured && (
          <p className="muted">File upload is not set up yet. Add the storage settings (see the README) — Google Drive links work now.</p>
        )}

        {source === "drive" && (
          <div className="bk-source">
            <label>
              Google Drive link
              <input type="text" name="drive_link" value={driveLink} onChange={(e) => setDriveLink(e.target.value)} maxLength={500} placeholder="https://drive.google.com/file/d/…/view" />
            </label>
            <p className="muted">Share the file in Drive as &quot;Anyone with the link can view&quot; or with your students&apos; school accounts, then paste the link.</p>
            {driveLink.trim() !== "" && (driveId
              ? <p className="success bk-hint">Drive file found: <code>{driveId}</code></p>
              : <p className="error bk-hint" role="status">That does not look like a Google Drive file link.</p>)}
          </div>
        )}

        {source === "upload" && (
          <div className="bk-source">
            {hasExistingFile && !uploaded && (
              <p className="muted">This book already has an uploaded PDF{initial.fileSize ? ` (${formatFileSize(initial.fileSize)})` : ""}. Choose a file below only to replace it.</p>
            )}
            {storageConfigured && (
              <label>
                PDF file <span className="muted">(up to 200 MB)</span>
                <input
                  type="file"
                  accept="application/pdf"
                  disabled={uploading}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) startUpload(file);
                  }}
                />
              </label>
            )}
            {uploading && (
              <div className="bk-progress">
                <progress className="bk-progress-bar" value={percent ?? 0} max={100} aria-label="Upload progress" />
                <span>{percent}%</span>
                <button type="button" className="btn btn-small btn-ghost" onClick={() => xhrRef.current?.abort()}>Cancel</button>
              </div>
            )}
            {uploadError && <p className="error" role="alert">{uploadError}</p>}
            {uploaded && <p className="success bk-hint">Uploaded: {uploaded.originalName} ({formatFileSize(uploaded.size)}). Now press Save.</p>}
            {uploaded && (
              <>
                <input type="hidden" name="storage_key" value={uploaded.storageKey} />
                <input type="hidden" name="file_size" value={uploaded.size} />
                <input type="hidden" name="original_name" value={uploaded.originalName} />
              </>
            )}
          </div>
        )}
      </fieldset>

      <fieldset className="choices">
        <legend>Who can see it?</legend>
        <label className="choice">
          <input type="radio" name="visibility" value="students" checked={visibility === "students"} onChange={() => setVisibility("students")} />
          All students
        </label>
        <label className="choice">
          <input type="radio" name="visibility" value="classes" checked={visibility === "classes"} onChange={() => setVisibility("classes")} />
          Only chosen classes
        </label>
        <label className="choice">
          <input type="radio" name="visibility" value="teachers" checked={visibility === "teachers"} onChange={() => setVisibility("teachers")} />
          Teachers only
        </label>
        {visibility === "classes" && (
          <div className="bk-classes">
            {classes.length === 0 && <p className="muted">There are no classes yet.</p>}
            {classes.map((c) => (
              <label key={c.id} className="choice">
                <input type="checkbox" name="class_ids" value={c.id} checked={classIds.includes(c.id)} onChange={(e) => toggleClass(c.id, e.target.checked)} />
                {c.name}
              </label>
            ))}
            <p className="muted">Tick at least one class.</p>
          </div>
        )}
      </fieldset>

      <label className="choice">
        <input type="checkbox" name="allow_download" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} />
        Allow download
      </label>
      <p className="muted bk-note">Students can save the PDF. For a Drive book this only controls the &quot;Open in Google Drive&quot; link.</p>

      <label className="choice">
        <input type="checkbox" name="hidden" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
        Hidden (not shown to anyone yet)
      </label>

      {state.error && <p className="error" role="alert">{state.error}</p>}
      <div className="toolbar">
        <button type="submit" className="btn" disabled={pending || uploading || needsFile}>
          {pending ? "Saving…" : uploading ? "Uploading…" : "Save"}
        </button>
        {needsFile && !uploading && <span className="muted">Choose the PDF first.</span>}
      </div>
    </form>
  );
}
