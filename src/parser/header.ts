// Parses the (optional) outer "save()" file magic and the inner R
// serialization stream header (format char + version integers), per
// R-Internals "Serialization Formats" and src/main/serialize.c / saveload.c.
//
// Layout summary:
//   [optional 5-byte outer magic, only present for save()-written RDA/RData
//    files: "RDX2\n" (binary/XDR), "RDA2\n" (ascii), "RDB2\n" (native binary)]
//   1 byte format char: 'X' (XDR/binary, the default), 'A' (ascii), 'B' (native binary)
//   1 byte: '\n'
//   int32: serialization format version (2 or 3)
//   int32: packed R version that wrote the file
//   int32: packed minimum R version required to read it
//   [format version 3 only: int32 length + that many bytes: native encoding name]

import { ByteReader } from './byteReader';

export type StreamFormat = 'xdr' | 'ascii' | 'binary';

export interface RdsHeader {
  hasOuterMagic: boolean;
  streamFormat: StreamFormat;
  formatVersion: number;
  writerVersion: number;
  minReaderVersion: number;
  nativeEncoding?: string;
}

const OUTER_MAGICS: Record<string, true> = {
  'RDX2\n': true,
  'RDA2\n': true,
  'RDB2\n': true,
  'RDX3\n': true,
  'RDA3\n': true,
  'RDB3\n': true,
};

const LEGACY_OUTER_MAGICS: Record<string, true> = {
  'RDX1\n': true,
  'RDA1\n': true,
  'RDB1\n': true,
};

export function parseHeader(reader: ByteReader): RdsHeader {
  let hasOuterMagic = false;

  if (reader.remaining >= 5) {
    const first5 = reader.peekBytes(5).toString('ascii');
    if (OUTER_MAGICS[first5]) {
      reader.readBytes(5);
      hasOuterMagic = true;
    } else if (LEGACY_OUTER_MAGICS[first5]) {
      throw new Error(
        'This file uses the legacy R "version 1" save format (pre R 1.4.0), which is not supported.'
      );
    }
  }

  const typeChar = String.fromCharCode(reader.readBytes(1)[0]);
  const newline = reader.readBytes(1)[0];
  if (newline !== 0x0a) {
    throw new Error('Malformed R serialization header (expected newline after format character).');
  }

  let streamFormat: StreamFormat;
  switch (typeChar) {
    case 'X':
      streamFormat = 'xdr';
      break;
    case 'A':
      streamFormat = 'ascii';
      break;
    case 'B':
      streamFormat = 'binary';
      break;
    default:
      throw new Error(`Unrecognized R serialization stream format character '${typeChar}'.`);
  }

  if (streamFormat !== 'xdr') {
    throw new Error(
      `Only the binary XDR serialization format is currently supported (found "${streamFormat}").`
    );
  }

  const formatVersion = reader.readInt32();
  const writerVersion = reader.readInt32();
  const minReaderVersion = reader.readInt32();

  let nativeEncoding: string | undefined;
  if (formatVersion === 3) {
    const len = reader.readInt32();
    nativeEncoding = reader.readBytes(len).toString('utf8');
  } else if (formatVersion !== 2) {
    throw new Error(`Unsupported R serialization format version ${formatVersion}.`);
  }

  return { hasOuterMagic, streamFormat, formatVersion, writerVersion, minReaderVersion, nativeEncoding };
}
