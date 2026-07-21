// Detects and reverses the compression applied to a serialized R object
// (save()/saveRDS() support gzip, bzip2, xz, or no compression at all).

import * as zlib from 'zlib';
import { Readable } from 'stream';

const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);
const BZIP2_MAGIC = Buffer.from('BZh', 'ascii');
const XZ_MAGIC = Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]);

function startsWith(buf: Buffer, magic: Buffer): boolean {
  return buf.length >= magic.length && buf.subarray(0, magic.length).equals(magic);
}

export type CompressionKind = 'gzip' | 'bzip2' | 'xz' | 'none';

export function detectCompression(buf: Buffer): CompressionKind {
  if (startsWith(buf, GZIP_MAGIC)) return 'gzip';
  if (startsWith(buf, BZIP2_MAGIC)) return 'bzip2';
  if (startsWith(buf, XZ_MAGIC)) return 'xz';
  return 'none';
}

async function decompressXz(buf: Buffer): Promise<Buffer> {
  // xz-decompress works with web-standard ReadableStreams.
  const { XzReadableStream } = await import('xz-decompress');
  const nodeReadable = Readable.from(buf);
  const webStream = Readable.toWeb(nodeReadable) as unknown as ReadableStream<Uint8Array>;
  const decompressedStream = new XzReadableStream(webStream);
  const response = new Response(decompressedStream as any);
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

function decompressBzip2(buf: Buffer): Buffer {
  // seek-bzip has no type declarations; require it dynamically.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Bunzip = require('seek-bzip');
  const result: Buffer = Bunzip.decode(buf);
  return result;
}

/** Decompresses `buf` if it looks compressed, otherwise returns it unchanged. */
export async function decompress(buf: Buffer): Promise<Buffer> {
  const kind = detectCompression(buf);
  switch (kind) {
    case 'gzip':
      return zlib.gunzipSync(buf);
    case 'bzip2':
      return decompressBzip2(buf);
    case 'xz':
      return decompressXz(buf);
    case 'none':
      return buf;
  }
}
