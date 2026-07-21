// Discriminated union representing a parsed R value (SEXP), based on R's
// serialization format (see src/main/serialize.c in the R source tree).

export type RAttributes = Map<string, RValue>;

export interface RValueBase {
  attributes?: RAttributes;
}

export interface RNull extends RValueBase {
  kind: 'null';
}

export interface RLogical extends RValueBase {
  kind: 'logical';
  // true / false / null (NA)
  values: (boolean | null)[];
}

export interface RInteger extends RValueBase {
  kind: 'integer';
  // null represents NA_INTEGER
  values: (number | null)[];
}

export interface RDouble extends RValueBase {
  kind: 'double';
  // null represents NA_REAL
  values: (number | null)[];
}

export interface RComplex extends RValueBase {
  kind: 'complex';
  values: ({ re: number; im: number } | null)[];
}

export interface RCharacter extends RValueBase {
  kind: 'character';
  // null represents NA_STRING
  values: (string | null)[];
}

export interface RRaw extends RValueBase {
  kind: 'raw';
  values: Uint8Array;
}

export interface RList extends RValueBase {
  // VECSXP - a generic vector / R "list"
  kind: 'list';
  values: RValue[];
}

export interface RExprList extends RValueBase {
  // EXPRSXP
  kind: 'expression';
  values: RValue[];
}

export interface RSymbol extends RValueBase {
  kind: 'symbol';
  name: string;
}

export interface RPairlistEntry {
  tag: string | null;
  value: RValue;
}

export interface RPairlist extends RValueBase {
  // LISTSXP / LANGSXP - kept for objects that are not vectors (e.g. calls,
  // formals). Top-level RDA "multi object" pairlists are unwrapped before
  // reaching the UI, but nested pairlists (e.g. formals of a closure) use
  // this representation.
  kind: 'pairlist';
  language: boolean; // true if originally LANGSXP
  entries: RPairlistEntry[];
}

export interface REnvironment extends RValueBase {
  kind: 'environment';
  name?: string; // e.g. package/namespace name if known
}

export interface RClosure extends RValueBase {
  kind: 'closure';
  formals?: RValue;
  bodyText?: string;
}

export interface RS4 extends RValueBase {
  // OBJSXP / S4 objects that are not a simple vector type
  kind: 's4';
}

export interface RUnsupported extends RValueBase {
  // Fallback for types we intentionally do not fully decode
  // (ALTREP payloads we can't interpret, bytecode, external pointers, ...).
  kind: 'unsupported';
  typeName: string;
  detail?: string;
}

export type RValue =
  | RNull
  | RLogical
  | RInteger
  | RDouble
  | RComplex
  | RCharacter
  | RRaw
  | RList
  | RExprList
  | RSymbol
  | RPairlist
  | REnvironment
  | RClosure
  | RS4
  | RUnsupported;

/** One named top-level object as found in an RDA/RData file (or the single
 *  object of an RDS file, with name === null). */
export interface RNamedObject {
  name: string | null;
  value: RValue;
}
