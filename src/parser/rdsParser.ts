// Core recursive parser for R's "version 2/3" serialization format
// (the format written by save()/saveRDS()), modeled closely on the
// `ReadItem` function in R's src/main/serialize.c and the SEXPTYPE table
// documented in the "R Internals" manual.
//
// Notes / known limitations (documented, not silently wrong):
//  - ALTREP payloads (introduced in R 3.5 "version 3" format) are not
//    decoded; encountering one raises a clear error for that subtree.
//  - Byte-compiled closures (BCODESXP) are not decoded.
//  - Only the binary XDR stream format is supported (see header.ts).

import { ByteReader } from './byteReader';
import {
  RAttributes,
  RNamedObject,
  RPairlistEntry,
  RValue,
} from './types';

// Standard SEXPTYPEs (see R-Internals, "SEXPTYPEs" table).
const NILSXP = 0;
const SYMSXP = 1;
const LISTSXP = 2;
const CLOSXP = 3;
const ENVSXP = 4;
const PROMSXP = 5;
const LANGSXP = 6;
const SPECIALSXP = 7;
const BUILTINSXP = 8;
const CHARSXP = 9;
const LGLSXP = 10;
const INTSXP = 13;
const REALSXP = 14;
const CPLXSXP = 15;
const STRSXP = 16;
const DOTSXP = 17;
const VECSXP = 19;
const EXPRSXP = 20;
const BCODESXP = 21;
const EXTPTRSXP = 22;
const WEAKREFSXP = 23;
const RAWSXP = 24;
const S4SXP = 25;

// Reserved pseudo-SEXPTYPEs used only in the serialization stream (241-255).
const BASEENV_SXP = 241;
const EMPTYENV_SXP = 242;
const BCREPREF = 243;
const BCREPDEF = 244;
const GENERICREFSXP = 245;
const CLASSREFSXP = 246;
const PERSISTSXP = 247;
const PACKAGESXP = 248;
const NAMESPACESXP = 249;
const BASENAMESPACE_SXP = 250;
const MISSINGARG_SXP = 251;
const UNBOUNDVALUE_SXP = 252;
const GLOBALENV_SXP = 253;
const NILVALUE_SXP = 254;
const REFSXP = 255;
const ALTREP_SXP = 238;

const NA_INTEGER = -2147483648; // INT_MIN, R's NA_INTEGER sentinel
const NA_REAL_BYTES = Buffer.from([0x7f, 0xf0, 0x00, 0x00, 0x00, 0x00, 0x07, 0xa2]);

const MAX_VECTOR_LENGTH = 50_000_000;

interface Flags {
  type: number;
  levs: number;
  isObject: boolean;
  hasAttr: boolean;
  hasTag: boolean;
}

function unpackFlags(raw: number): Flags {
  return {
    type: raw & 0xff,
    levs: raw >>> 12,
    isObject: (raw & (1 << 8)) !== 0,
    hasAttr: (raw & (1 << 9)) !== 0,
    hasTag: (raw & (1 << 10)) !== 0,
  };
}

export class RdsParser {
  private readonly refs: RValue[] = [];

  constructor(private readonly reader: ByteReader) {}

  /** Parses the top-level object and returns it as a list of named objects:
   *  a single unnamed entry for RDS files, or the unwrapped pairlist entries
   *  for RDA/RData files saved with save(x, y, z, ...). */
  parseTopLevel(): RNamedObject[] {
    const top = this.readItem();
    if (top.kind === 'pairlist' && !top.language) {
      return top.entries.map((e) => ({ name: e.tag, value: e.value }));
    }
    if (top.kind === 'null') {
      return [];
    }
    return [{ name: null, value: top }];
  }

  private addRef(value: RValue): void {
    this.refs.push(value);
  }

  private getRef(index: number): RValue {
    const value = this.refs[index - 1];
    if (!value) {
      throw new Error(`Invalid back-reference index ${index} in serialized data.`);
    }
    return value;
  }

  private checkVectorLength(len: number): void {
    if (len < 0 || len > MAX_VECTOR_LENGTH) {
      throw new Error(`Unreasonable vector length ${len} encountered; aborting parse.`);
    }
  }

  private readAttributesIfPresent(hasAttr: boolean): RAttributes | undefined {
    if (!hasAttr) return undefined;
    const raw = this.readItem();
    const map: RAttributes = new Map();
    if (raw.kind === 'pairlist') {
      for (const entry of raw.entries) {
        if (entry.tag) map.set(entry.tag, entry.value);
      }
    }
    return map;
  }

  private readItem(): RValue {
    const rawFlags = this.reader.readInt32();
    const type = rawFlags & 0xff;

    switch (type) {
      case NILVALUE_SXP:
        return { kind: 'null' };
      case EMPTYENV_SXP:
        return { kind: 'environment', name: 'R_EmptyEnv' };
      case BASEENV_SXP:
        return { kind: 'environment', name: 'R_BaseEnv' };
      case GLOBALENV_SXP:
        return { kind: 'environment', name: 'R_GlobalEnv' };
      case BASENAMESPACE_SXP:
        return { kind: 'environment', name: 'R_BaseNamespace' };
      case UNBOUNDVALUE_SXP:
        return { kind: 'unsupported', typeName: 'UnboundValue' };
      case MISSINGARG_SXP:
        return { kind: 'unsupported', typeName: 'MissingArg' };
      case REFSXP: {
        let idx = rawFlags >>> 8;
        if (idx === 0) idx = this.reader.readInt32();
        return this.getRef(idx);
      }
      default:
        break;
    }

    const { levs, isObject, hasAttr, hasTag } = unpackFlags(rawFlags);

    switch (type) {
      case PERSISTSXP: {
        // Persistent (hook-based) references are not supported; the payload
        // is a character vector we can at least skip past correctly.
        const strs = this.readItem();
        const detail = strs.kind === 'character' ? strs.values.join(', ') : undefined;
        const result: RValue = { kind: 'unsupported', typeName: 'PersistentReference', detail };
        this.addRef(result);
        return result;
      }
      case SYMSXP: {
        const printName = this.readItem();
        const name = printName.kind === 'character' ? printName.values[0] ?? '' : '';
        const sym: RValue = { kind: 'symbol', name };
        this.addRef(sym);
        return sym;
      }
      case PACKAGESXP:
      case NAMESPACESXP: {
        const info = this.readItem();
        let name = type === PACKAGESXP ? 'package' : 'namespace';
        if (info.kind === 'character' && info.values[0]) name = info.values[0]!;
        else if (info.kind === 'list' && info.values[0]?.kind === 'character') {
          name = (info.values[0] as any).values[0] ?? name;
        }
        const env: RValue = { kind: 'environment', name };
        this.addRef(env);
        return env;
      }
      case ENVSXP: {
        this.reader.readInt32(); // locked flag, not needed for display
        const env: RValue = { kind: 'environment' };
        this.addRef(env);
        this.readItem(); // enclosure - consumed for stream correctness, not retained
        this.readItem(); // frame
        this.readItem(); // hash table
        const attrs = this.readAttributesIfPresent(hasAttr);
        if (attrs) env.attributes = attrs;
        return env;
      }
      case LISTSXP:
      case LANGSXP:
      case DOTSXP: {
        const attrs = this.readAttributesIfPresent(hasAttr);
        const entries: RPairlistEntry[] = [];
        let tag: string | null = null;
        if (hasTag) {
          const t = this.readItem();
          tag = t.kind === 'symbol' ? t.name : null;
        }
        const car = this.readItem();
        entries.push({ tag, value: car });
        const cdr = this.readItem();
        if (cdr.kind === 'pairlist' && cdr.language === (type === LANGSXP)) {
          entries.push(...cdr.entries);
        } else if (cdr.kind !== 'null') {
          entries.push({ tag: null, value: cdr });
        }
        return { kind: 'pairlist', language: type === LANGSXP, entries, attributes: attrs };
      }
      case CLOSXP: {
        const attrs = this.readAttributesIfPresent(hasAttr);
        if (hasTag) this.readItem(); // closure environment - not retained
        const formals = this.readItem();
        this.readItem(); // body - not decompiled/deparsed
        return { kind: 'closure', formals, attributes: attrs };
      }
      case PROMSXP: {
        const attrs = this.readAttributesIfPresent(hasAttr);
        if (hasTag) this.readItem(); // environment
        this.readItem(); // value
        this.readItem(); // expression
        return { kind: 'unsupported', typeName: 'Promise', attributes: attrs };
      }
      case EXTPTRSXP: {
        const ptr: RValue = { kind: 'unsupported', typeName: 'ExternalPointer' };
        this.addRef(ptr);
        this.readItem(); // protected
        this.readItem(); // tag
        const attrs = this.readAttributesIfPresent(hasAttr);
        if (attrs) ptr.attributes = attrs;
        return ptr;
      }
      case WEAKREFSXP: {
        const wr: RValue = { kind: 'unsupported', typeName: 'WeakReference' };
        this.addRef(wr);
        const attrs = this.readAttributesIfPresent(hasAttr);
        if (attrs) wr.attributes = attrs;
        return wr;
      }
      case SPECIALSXP:
      case BUILTINSXP: {
        const nameLen = this.reader.readInt32();
        const name = this.reader.readBytes(nameLen).toString('ascii');
        const attrs = this.readAttributesIfPresent(hasAttr);
        return { kind: 'unsupported', typeName: 'Primitive', detail: name, attributes: attrs };
      }
      case CHARSXP: {
        const len = this.reader.readInt32();
        if (len === -1) {
          // NA_STRING: attributes are still (rarely) present in old formats,
          // but per R-Internals they are read-and-ignored for CHARSXP.
          if (hasAttr) this.readItem();
          return { kind: 'character', values: [null] };
        }
        this.checkVectorLength(len);
        const bytes = this.reader.readBytes(len);
        const utf8 = (levs & (1 << 3)) !== 0;
        const latin1 = (levs & (1 << 2)) !== 0;
        const text = latin1 && !utf8 ? bytes.toString('latin1') : bytes.toString('utf8');
        if (hasAttr) this.readItem(); // ignored for CHARSXP, per R-Internals
        return { kind: 'character', values: [text] };
      }
      case LGLSXP:
      case INTSXP: {
        const len = this.reader.readLength();
        this.checkVectorLength(len);
        const values: (number | null)[] = new Array(len);
        for (let i = 0; i < len; i++) {
          const v = this.reader.readInt32();
          values[i] = v === NA_INTEGER ? null : v;
        }
        const attrs = this.readAttributesIfPresent(hasAttr);
        if (type === LGLSXP) {
          return {
            kind: 'logical',
            values: values.map((v) => (v === null ? null : v !== 0)),
            attributes: attrs,
          };
        }
        return { kind: 'integer', values, attributes: attrs };
      }
      case REALSXP: {
        const len = this.reader.readLength();
        this.checkVectorLength(len);
        const values: (number | null)[] = new Array(len);
        for (let i = 0; i < len; i++) {
          values[i] = this.readDoubleForR();
        }
        const attrs = this.readAttributesIfPresent(hasAttr);
        return { kind: 'double', values, attributes: attrs };
      }
      case CPLXSXP: {
        const len = this.reader.readLength();
        this.checkVectorLength(len);
        const values: ({ re: number; im: number } | null)[] = new Array(len);
        for (let i = 0; i < len; i++) {
          const re = this.readDoubleForR();
          const im = this.readDoubleForR();
          values[i] = re === null ? null : { re, im: im ?? NaN };
        }
        const attrs = this.readAttributesIfPresent(hasAttr);
        return { kind: 'complex', values, attributes: attrs };
      }
      case STRSXP: {
        const len = this.reader.readLength();
        this.checkVectorLength(len);
        const values: (string | null)[] = new Array(len);
        for (let i = 0; i < len; i++) {
          const item = this.readItem();
          values[i] = item.kind === 'character' ? item.values[0] : null;
        }
        const attrs = this.readAttributesIfPresent(hasAttr);
        return { kind: 'character', values, attributes: attrs };
      }
      case VECSXP:
      case EXPRSXP: {
        const len = this.reader.readLength();
        this.checkVectorLength(len);
        const values: RValue[] = new Array(len);
        for (let i = 0; i < len; i++) {
          values[i] = this.readItem();
        }
        const attrs = this.readAttributesIfPresent(hasAttr);
        if (type === EXPRSXP) {
          return { kind: 'expression', values, attributes: attrs };
        }
        return { kind: 'list', values, attributes: attrs };
      }
      case RAWSXP: {
        const len = this.reader.readLength();
        this.checkVectorLength(len);
        const values = new Uint8Array(this.reader.readBytes(len));
        const attrs = this.readAttributesIfPresent(hasAttr);
        return { kind: 'raw', values, attributes: attrs };
      }
      case S4SXP: {
        const attrs = this.readAttributesIfPresent(hasAttr);
        return { kind: 's4', attributes: attrs };
      }
      case BCODESXP:
        throw new Error('Byte-compiled objects (BCODESXP) are not supported by this viewer.');
      case CLASSREFSXP:
        throw new Error('Class references (CLASSREFSXP) are not supported by this viewer.');
      case GENERICREFSXP:
        throw new Error('Generic function references (GENERICREFSXP) are not supported by this viewer.');
      case BCREPDEF:
      case BCREPREF:
        throw new Error('Byte-code repeat markers are not supported by this viewer.');
      case ALTREP_SXP: {
        const info = this.readItem();
        const state = this.readItem();
        const attrs = this.readItem(); // ALTREP always writes attributes unconditionally
        if (process.env.RDA_DEBUG_ALTREP) {
          // eslint-disable-next-line no-console
          console.error('ALTREP info:', JSON.stringify(info, null, 2));
          // eslint-disable-next-line no-console
          console.error('ALTREP state:', JSON.stringify(state, null, 2));
        }
        return this.expandAltrep(info, state, attrs);
      }
      default:
        throw new Error(
          `Unrecognized or unsupported SEXPTYPE ${type} encountered (possibly an ALTREP payload from R >= 3.5, which this viewer does not decode).`
        );
    }
  }

  private readDoubleForR(): number | null {
    const peek = this.reader.peekBytes(8);
    const isNA = peek.equals(NA_REAL_BYTES);
    const value = this.reader.readDouble();
    return isNA ? null : value;
  }

  /** Best-effort expansion of the most common ALTREP classes (compact
   *  integer/real sequences produced by `:`/`seq_len`, and the mutable
   *  "wrapper" classes used for materialized-on-write vectors). Anything
   *  else degrades to an RUnsupported placeholder rather than failing the
   *  whole parse, since we've already consumed exactly the right number of
   *  bytes (info + state + attributes). */
  private expandAltrep(info: RValue, state: RValue, attrs: RValue): RValue {
    const className = this.altrepClassName(info);
    const attributes = this.pairlistToAttributesValue(attrs);

    if ((className === 'compact_intseq' || className === 'compact_realseq') && state.kind === 'double') {
      const [n, start, step] = state.values.map((v) => v ?? 0);
      const count = Math.trunc(n);
      const values: (number | null)[] = new Array(count);
      for (let i = 0; i < count; i++) values[i] = start + i * step;
      if (className === 'compact_intseq') {
        return { kind: 'integer', values: values.map((v) => (v === null ? null : Math.trunc(v))), attributes };
      }
      return { kind: 'double', values, attributes };
    }

    if (className && className.startsWith('wrap_') && (state.kind === 'list' || state.kind === 'pairlist')) {
      const inner = state.kind === 'list' ? state.values[0] : state.entries[0]?.value;
      if (inner) {
        if (attributes && inner.attributes) {
          for (const [k, v] of attributes) inner.attributes.set(k, v);
        } else if (attributes) {
          inner.attributes = attributes;
        }
        return inner;
      }
    }

    return {
      kind: 'unsupported',
      typeName: 'ALTREP',
      detail: className ?? 'unknown class',
      attributes,
    };
  }

  private altrepClassName(info: RValue): string | undefined {
    if (info.kind === 'pairlist' && info.entries.length > 0) {
      const first = info.entries[0].value;
      if (first.kind === 'symbol') return first.name;
    }
    if (info.kind === 'symbol') return info.name;
    return undefined;
  }

  private pairlistToAttributesValue(attrs: RValue): RAttributes | undefined {
    if (attrs.kind === 'null') return undefined;
    if (attrs.kind !== 'pairlist') return undefined;
    const map: RAttributes = new Map();
    for (const entry of attrs.entries) {
      if (entry.tag) map.set(entry.tag, entry.value);
    }
    return map;
  }
}

export function parseRdsBody(reader: ByteReader): RNamedObject[] {
  const parser = new RdsParser(reader);
  return parser.parseTopLevel();
}
