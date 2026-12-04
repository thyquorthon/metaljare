// Minimal dependency-free ZIP reader (stored + deflate, ZIP64 aware).
import { open } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInflateRaw, inflateRawSync } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CDIR_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

export class ZipReader {
  #fh;
  #entries = new Map();

  static async open(path) {
    const zip = new ZipReader();
    zip.path = path;
    zip.#fh = await open(path, 'r');
    await zip.#readCentralDirectory();
    return zip;
  }

  get entries() {
    return [...this.#entries.values()];
  }

  has(name) {
    return this.#entries.has(name);
  }

  async #read(position, length) {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await this.#fh.read(buf, 0, length, position);
    return buf.subarray(0, bytesRead);
  }

  async #readCentralDirectory() {
    const { size } = await this.#fh.stat();
    const tailLen = Math.min(size, 0xffff + 22);
    const tail = await this.#read(size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error(`Not a ZIP file: ${this.path}`);

    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);

    const locPos = eocd - 20;
    if (locPos >= 0 && tail.readUInt32LE(locPos) === ZIP64_LOCATOR_SIG) {
      const z64Offset = Number(tail.readBigUInt64LE(locPos + 8));
      const z64 = await this.#read(z64Offset, 56);
      count = Number(z64.readBigUInt64LE(32));
      cdSize = Number(z64.readBigUInt64LE(40));
      cdOffset = Number(z64.readBigUInt64LE(48));
    }

    const cd = await this.#read(cdOffset, cdSize);
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== CDIR_SIG) throw new Error('Corrupt central directory');
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      let compressedSize = cd.readUInt32LE(p + 20);
      let size = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let localOffset = cd.readUInt32LE(p + 42);
      const name = cd.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen);

      // ZIP64 extended information extra field (0x0001)
      let e = p + 46 + nameLen;
      const extraEnd = e + extraLen;
      while (e + 4 <= extraEnd) {
        const id = cd.readUInt16LE(e);
        const len = cd.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (size === 0xffffffff) { size = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(cd.readBigUInt64LE(q)); }
        }
        e += 4 + len;
      }

      if (!name.endsWith('/')) {
        this.#entries.set(name, { name, method, compressedSize, size, localOffset });
      }
      p = extraEnd + commentLen;
    }
  }

  async #dataOffset(entry) {
    const header = await this.#read(entry.localOffset, 30);
    if (header.readUInt32LE(0) !== LOCAL_SIG) throw new Error(`Bad local header: ${entry.name}`);
    return entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  }

  #entry(name) {
    const entry = this.#entries.get(name);
    if (!entry) throw new Error(`Entry not found in ZIP: ${name}`);
    if (entry.method !== 0 && entry.method !== 8) {
      throw new Error(`Unsupported compression method ${entry.method}: ${name}`);
    }
    return entry;
  }

  async readBuffer(name) {
    const entry = this.#entry(name);
    const raw = await this.#read(await this.#dataOffset(entry), entry.compressedSize);
    return entry.method === 8 ? inflateRawSync(raw) : raw;
  }

  async readJson(name) {
    return JSON.parse((await this.readBuffer(name)).toString('utf8'));
  }

  /** Streams an entry into a writable stream (for large media files). */
  async pipeTo(name, writable) {
    const entry = this.#entry(name);
    const start = await this.#dataOffset(entry);
    // createReadStream with end < start would read the whole file
    const source = entry.compressedSize === 0
      ? [Buffer.alloc(0)]
      : createReadStream(this.path, { start, end: start + entry.compressedSize - 1 });
    const decoder = entry.method === 8 ? createInflateRaw() : new PassThrough();
    await pipeline(source, decoder, writable);
  }

  async close() {
    await this.#fh?.close();
  }
}
