// A small ZIP writer for downloads. The files are stored as they are (pictures are already compressed), one after the other, so a big
// download never has to be in memory at once. Pure code: no database.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export type ZipFile = { name: string; data: Buffer };

/** The bytes of a ZIP archive, piece by piece. Names must be plain (letters, digits, "-", "_", "." and "/"). */
export async function* zipStream(files: AsyncIterable<ZipFile>): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let offset = 0;
  for await (const { name, data } of files) {
    if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(name) || name.includes("..")) throw new Error("bad file name in the archive");
    const nameBytes = Buffer.from(name);
    // The fields that stand in both the file's own header and the directory at the end.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // needs ZIP version 2.0
    common.writeUInt16LE(0x0021, 8); // date: 1 January 1980 (no date)
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);

    const head = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, nameBytes]);
    const tail = Buffer.alloc(14); // comment, disk, attributes: nothing; then where the file starts
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, nameBytes]));
    offset += head.length + data.length;
    yield head;
    yield data;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(directory.length, 4);
  end.writeUInt16LE(directory.length, 6);
  end.writeUInt32LE(list.length, 8);
  end.writeUInt32LE(offset, 12);
  yield list;
  yield Buffer.concat([Buffer.from("PK\x05\x06", "latin1"), end]);
}
