// Books: pure helpers (Drive link parsing, file size text, the Range header). No database, no network.
import { describe, expect, it } from "vitest";
import { drivePreviewUrl, driveViewUrl, parseDriveFileId, safeOriginalName } from "@/lib/books";
import { formatFileSize } from "@/lib/books-format";
import { parseRange } from "@/lib/http-range";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz_-0123";

describe("parseDriveFileId", () => {
  it("accepts the usual Drive and Docs links and a bare id", () => {
    expect(parseDriveFileId(`https://drive.google.com/file/d/${ID}/view?usp=sharing`)).toBe(ID);
    expect(parseDriveFileId(`https://drive.google.com/file/u/0/d/${ID}/preview`)).toBe(ID);
    expect(parseDriveFileId(`https://drive.google.com/open?id=${ID}`)).toBe(ID);
    expect(parseDriveFileId(`https://drive.google.com/uc?export=download&id=${ID}`)).toBe(ID);
    expect(parseDriveFileId(`https://docs.google.com/document/d/${ID}/edit`)).toBe(ID);
    expect(parseDriveFileId(`  ${ID}  `)).toBe(ID);
  });

  it("refuses other hosts, schemes, look-alike hosts, credentials and junk", () => {
    const bad = [
      `javascript:alert(1)//drive.google.com/file/d/${ID}/view`,
      `data:text/html,<script>alert(1)</script>`,
      `https://evil.example/file/d/${ID}/view`,
      `https://drive.google.com.evil.example/file/d/${ID}/view`,
      `https://evil.example/?u=https://drive.google.com/file/d/${ID}/view`,
      `https://user:pw@drive.google.com/file/d/${ID}/view`,
      `ftp://drive.google.com/file/d/${ID}/view`,
      `https://docs.google.com/open?id=${ID}`, // /open only counts on drive.google.com
      `https://drive.google.com/drive/folders/${ID}`,
      `https://drive.google.com/file/d/short/view`,
      `https://drive.google.com/file/d/${"a".repeat(101)}/view`,
      "a".repeat(101),
      "", "   ", "not a link", `https://drive.google.com/file/d/${ID}!/view`,
      "x".repeat(2500),
    ];
    for (const input of bad) expect(parseDriveFileId(input), input.slice(0, 60)).toBeNull();
    expect(parseDriveFileId(undefined as unknown as string)).toBeNull();
    expect(parseDriveFileId({} as unknown as string)).toBeNull();
  });

  it("builds only fixed Drive addresses", () => {
    expect(drivePreviewUrl(ID)).toBe(`https://drive.google.com/file/d/${ID}/preview`);
    expect(driveViewUrl(ID)).toBe(`https://drive.google.com/file/d/${ID}/view`);
  });
});

describe("safeOriginalName", () => {
  it("keeps an ASCII basename only", () => {
    expect(safeOriginalName("C:\\Users\\me\\Physics Notes.pdf")).toBe("Physics Notes.pdf");
    expect(safeOriginalName("../../etc/passwd")).toBe("passwd");
    expect(safeOriginalName("<b>x</b>.pdf")).toBe("bx.pdf".replace("bx", "b"));
    expect(safeOriginalName("")).toBe("book.pdf");
    expect(safeOriginalName(undefined)).toBe("book.pdf");
  });
});

describe("formatFileSize", () => {
  it("writes sizes the way people read them", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(12.4 * 1024 * 1024)).toBe("12.4 MB");
    expect(formatFileSize(200 * 1024 * 1024)).toBe("200 MB");
    expect(formatFileSize(0)).toBe("");
    expect(formatFileSize(null)).toBe("");
    expect(formatFileSize(Number.NaN)).toBe("");
  });
});

describe("parseRange", () => {
  it("no header means the whole file", () => expect(parseRange(null, 1000)).toEqual({ kind: "none" }));
  it("closed, open-ended and suffix ranges", () => {
    expect(parseRange("bytes=0-99", 1000)).toEqual({ kind: "ok", start: 0, end: 99 });
    expect(parseRange("bytes=500-", 1000)).toEqual({ kind: "ok", start: 500, end: 999 });
    expect(parseRange("bytes=-100", 1000)).toEqual({ kind: "ok", start: 900, end: 999 });
    expect(parseRange("bytes=-5000", 1000)).toEqual({ kind: "ok", start: 0, end: 999 });
    expect(parseRange("bytes=990-5000", 1000)).toEqual({ kind: "ok", start: 990, end: 999 }); // end is clamped
  });
  it("refuses nonsense, several ranges and ranges past the end", () => {
    for (const h of ["bytes=1000-", "bytes=2000-3000", "bytes=50-10", "bytes=-", "bytes=-0", "bytes=0-1,5-9", "items=0-5", "bytes=a-b", ""]) {
      expect(parseRange(h, 1000).kind, h).toBe("invalid");
    }
    expect(parseRange("bytes=0-1", 0).kind).toBe("invalid");
  });
});
