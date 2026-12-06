// File storage for the Books section (PDF uploads). SERVER ONLY. Streaming everywhere: a whole file is never held in memory.
//
// Two drivers:
//  - "s3": any S3-compatible bucket (Cloudflare R2, MinIO, AWS S3...), path-style addressing. Needs STORAGE_ENDPOINT,
//    STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID, STORAGE_SECRET_ACCESS_KEY (STORAGE_REGION defaults to "auto").
//  - "local": a folder `storage-local/` (git-ignored). Only when NODE_ENV !== "production" or STORAGE_DRIVER=local.
// STORAGE_DRIVER=local|s3 forces one; otherwise s3 is used when all four s3 variables are set. Otherwise "none"
// (the admin form then hides the upload option; Drive books still work).
//
// Object keys are random hex (see newStorageKey) and are checked against KEY_PATTERN on EVERY call, so a key can never
// contain a path separator or "..". The credentials are read here only, on the server, and never leave this file.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";

export const KEY_PATTERN = /^[a-f0-9]{32,64}$/;

export type StorageMode = "local" | "s3" | "none";
export interface ObjectRange { start: number; end: number }
export interface StoredObject { stream: ReadableStream<Uint8Array>; size: number; start: number; end: number }

/** What the storage code needs; the real drivers and the test fake both implement it. */
export interface StorageDriver {
  put(key: string, stream: ReadableStream<Uint8Array>, opts: { contentType?: string }): Promise<{ size: number }>;
  get(key: string, range?: ObjectRange): Promise<StoredObject>;
  stat(key: string): Promise<{ size: number } | null>;
  remove(key: string): Promise<void>;
}

export class StorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageError";
  }
}

/** A fresh random key: 32 random bytes as hex (64 chars). Never derived from a title, a user or the time. */
export function newStorageKey(): string {
  return randomBytes(32).toString("hex");
}

function assertKey(key: string): void {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) throw new StorageError("Invalid storage key.");
}

// ---------------------------------------------------------------------------------------------------------------- mode

// Tests only: an in-memory fake replaces the real storage (see __setStorageForTests).
let testDriver: StorageDriver | null = null;

export function storageMode(): StorageMode {
  if (testDriver) return "local";
  const explicit = process.env.STORAGE_DRIVER?.trim().toLowerCase();
  const s3Ready = Boolean(
    process.env.STORAGE_ENDPOINT?.trim() && process.env.STORAGE_BUCKET?.trim() &&
    process.env.STORAGE_ACCESS_KEY_ID?.trim() && process.env.STORAGE_SECRET_ACCESS_KEY?.trim(),
  );
  if (explicit === "s3") return s3Ready ? "s3" : "none";
  if (explicit === "local") return "local";
  if (s3Ready) return "s3";
  return process.env.NODE_ENV !== "production" ? "local" : "none";
}

export function storageConfigured(): boolean {
  return storageMode() !== "none";
}

/** Tests only: replace the storage with an in-memory fake (null = back to normal). Does nothing outside NODE_ENV=test. */
export function __setStorageForTests(fake: StorageDriver | null): void {
  if (process.env.NODE_ENV !== "test") return;
  testDriver = fake;
}

// ---------------------------------------------------------------------------------------------------------- local

const LOCAL_DIR = path.join(process.cwd(), "storage-local");

function localDriver(): StorageDriver {
  const file = (key: string) => {
    assertKey(key);
    return path.join(LOCAL_DIR, key);
  };
  return {
    async put(key, stream) {
      const target = file(key);
      await fsp.mkdir(LOCAL_DIR, { recursive: true });
      let size = 0;
      const source = Readable.fromWeb(stream as never);
      source.on("data", (chunk: Buffer) => { size += chunk.length; });
      try {
        await pipeline(source, fs.createWriteStream(target, { flags: "wx" }));
      } catch (err) {
        await fsp.rm(target, { force: true });
        throw err;
      }
      return { size };
    },
    async get(key, range) {
      const target = file(key);
      const stat = await fsp.stat(target).catch(() => null);
      if (!stat) throw new StorageError("Not found.");
      const start = range?.start ?? 0;
      const end = range?.end ?? stat.size - 1;
      if (start < 0 || end < start || end >= stat.size) throw new StorageError("Bad range.");
      return { stream: Readable.toWeb(fs.createReadStream(target, { start, end })) as ReadableStream<Uint8Array>, size: stat.size, start, end };
    },
    async stat(key) {
      const stat = await fsp.stat(file(key)).catch(() => null);
      return stat && stat.isFile() ? { size: stat.size } : null;
    },
    async remove(key) {
      await fsp.rm(file(key), { force: true });
    },
  };
}

// ------------------------------------------------------------------------------------------------------------- s3

let s3Cached: StorageDriver | null = null;

function s3Driver(): StorageDriver {
  if (s3Cached) return s3Cached;
  const bucket = process.env.STORAGE_BUCKET!.trim();
  const client = new S3Client({
    endpoint: process.env.STORAGE_ENDPOINT!.trim(),
    region: process.env.STORAGE_REGION?.trim() || "auto",
    forcePathStyle: true, // R2 and MinIO want the bucket in the path
    credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY_ID!.trim(), secretAccessKey: process.env.STORAGE_SECRET_ACCESS_KEY!.trim() },
  });
  s3Cached = {
    async put(key, stream, opts) {
      let size = 0;
      const body = Readable.fromWeb(stream as never);
      body.on("data", (chunk: Buffer) => { size += chunk.length; });
      // lib-storage switches to a multipart upload for big bodies: 8 MB parts, at most 4 held in memory at once.
      const upload = new Upload({
        client,
        params: { Bucket: bucket, Key: key, Body: body, ContentType: opts.contentType ?? "application/octet-stream" },
        queueSize: 4,
        partSize: 8 * 1024 * 1024,
        leavePartsOnError: false,
      });
      try {
        await upload.done();
      } catch (err) {
        await upload.abort().catch(() => {});
        throw err;
      }
      return { size };
    },
    async get(key, range) {
      const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: range ? `bytes=${range.start}-${range.end}` : undefined }));
      if (!out.Body) throw new StorageError("Not found.");
      const total = range ? Number(/\/(\d+)$/.exec(out.ContentRange ?? "")?.[1] ?? NaN) : Number(out.ContentLength ?? NaN);
      if (!Number.isFinite(total)) throw new StorageError("Unknown size.");
      const start = range?.start ?? 0;
      const end = range?.end ?? total - 1;
      return { stream: (out.Body as unknown as { transformToWebStream(): ReadableStream<Uint8Array> }).transformToWebStream(), size: total, start, end };
    },
    async stat(key) {
      try {
        const out = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return { size: Number(out.ContentLength ?? 0) };
      } catch (err) {
        const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 404 || (err as Error).name === "NotFound" || (err as Error).name === "NoSuchKey") return null;
        throw err;
      }
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
  return s3Cached;
}

function driver(): StorageDriver {
  if (testDriver) return testDriver;
  const mode = storageMode();
  if (mode === "none") throw new StorageError("File storage is not set up.");
  return mode === "s3" ? s3Driver() : localDriver();
}

// ------------------------------------------------------------------------------------------------------- public API

/** Stream `stream` into the object `key`. Returns the number of bytes stored. A failed stream leaves nothing behind. */
export async function putObjectStream(key: string, stream: ReadableStream<Uint8Array>, opts: { contentType?: string } = {}): Promise<{ size: number }> {
  assertKey(key);
  return driver().put(key, stream, opts);
}

/** Open an object (optionally only bytes start..end inclusive). `size` is the whole object's size. */
export async function getObjectRange(key: string, range?: ObjectRange): Promise<StoredObject> {
  assertKey(key);
  return driver().get(key, range);
}

/** Delete an object; deleting a missing one is fine. */
export async function deleteObject(key: string): Promise<void> {
  assertKey(key);
  await driver().remove(key);
}

/** The object's size, or null when it does not exist. */
export async function statObject(key: string): Promise<{ size: number } | null> {
  assertKey(key);
  return driver().stat(key);
}
