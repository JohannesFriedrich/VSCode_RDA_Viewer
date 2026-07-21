// High-level entry point: given raw file bytes, decompress, parse the
// header, and parse the body into a list of named R objects.

import { ByteReader } from './byteReader';
import { decompress } from './decompress';
import { parseHeader } from './header';
import { parseRdsBody } from './rdsParser';
import { RNamedObject } from './types';

export interface ParsedRdaFile {
  objects: RNamedObject[];
  formatVersion: number;
}

export async function loadRdaFile(raw: Buffer): Promise<ParsedRdaFile> {
  const decompressed = await decompress(raw);
  const reader = new ByteReader(decompressed);
  const header = parseHeader(reader);
  const objects = parseRdsBody(reader);
  return { objects, formatVersion: header.formatVersion };
}
