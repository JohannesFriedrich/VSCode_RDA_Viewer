// Minimal big-endian byte reader used for the XDR-encoded R serialization
// format (R's "version 2/3" format written by save()/saveRDS()).

export class ByteReader {
  private offset = 0;

  constructor(private readonly buf: Buffer) {}

  get position(): number {
    return this.offset;
  }

  get remaining(): number {
    return this.buf.length - this.offset;
  }

  private need(n: number): void {
    if (this.offset + n > this.buf.length) {
      throw new Error(
        `Unexpected end of data while reading ${n} byte(s) at offset ${this.offset} (length ${this.buf.length}).`
      );
    }
  }

  readInt32(): number {
    this.need(4);
    const v = this.buf.readInt32BE(this.offset);
    this.offset += 4;
    return v;
  }

  readUint32(): number {
    this.need(4);
    const v = this.buf.readUInt32BE(this.offset);
    this.offset += 4;
    return v;
  }

  readDouble(): number {
    this.need(8);
    const v = this.buf.readDoubleBE(this.offset);
    this.offset += 8;
    return v;
  }

  readBytes(n: number): Buffer {
    this.need(n);
    const v = this.buf.subarray(this.offset, this.offset + n);
    this.offset += n;
    return v;
  }

  /** Reads a vector "length" field: a normal 32-bit length, or (for R's long
   * vector support) -1 followed by two 32-bit words giving the upper/lower
   * bits of a 64-bit length. */
  readLength(): number {
    const len = this.readInt32();
    if (len === -1) {
      const upper = this.readUint32();
      const lower = this.readUint32();
      const full = upper * 2 ** 32 + lower;
      if (full > Number.MAX_SAFE_INTEGER) {
        throw new Error('Vector length exceeds safe integer range.');
      }
      return full;
    }
    return len;
  }

  peekBytes(n: number): Buffer {
    this.need(n);
    return this.buf.subarray(this.offset, this.offset + n);
  }
}
