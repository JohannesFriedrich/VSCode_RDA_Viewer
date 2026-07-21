// Classifies a parsed RValue for display purposes (data.frame, factor,
// matrix, or generic) and converts it into a plain JSON-serializable view
// model that the webview can render without needing to know about our
// internal RValue/Map/Uint8Array representations.

import { RAttributes, RValue } from '../parser/types';

function getAttr(value: RValue, name: string): RValue | undefined {
  return value.attributes?.get(name);
}

function characterValues(value: RValue | undefined): (string | null)[] | undefined {
  if (!value) return undefined;
  if (value.kind === 'character') return value.values;
  return undefined;
}

function classNames(value: RValue): string[] {
  const cls = getAttr(value, 'class');
  const values = characterValues(cls);
  return values ? values.filter((v): v is string => v !== null) : [];
}

function isDataFrame(value: RValue): boolean {
  return value.kind === 'list' && classNames(value).includes('data.frame');
}

function isFactor(value: RValue): boolean {
  return value.kind === 'integer' && classNames(value).includes('factor');
}

function vectorLength(value: RValue): number {
  switch (value.kind) {
    case 'logical':
    case 'integer':
    case 'double':
    case 'complex':
    case 'character':
      return value.values.length;
    case 'raw':
      return value.values.length;
    case 'list':
    case 'expression':
      return value.values.length;
    default:
      return 0;
  }
}

/** Resolves a data.frame / matrix row.names attribute, including R's compact
 *  representation: an integer vector `c(NA, -n)` meaning `1:n`. */
function resolveRowNames(value: RValue, fallbackCount: number): string[] {
  const rn = getAttr(value, 'row.names');
  if (rn) {
    if (rn.kind === 'integer' && rn.values.length === 2 && rn.values[0] === null) {
      const n = Math.abs(rn.values[1] ?? fallbackCount);
      return Array.from({ length: n }, (_, i) => String(i + 1));
    }
    if (rn.kind === 'integer' || rn.kind === 'double') {
      return rn.values.map((v) => (v === null ? 'NA' : String(v)));
    }
    if (rn.kind === 'character') {
      return rn.values.map((v) => v ?? 'NA');
    }
  }
  return Array.from({ length: fallbackCount }, (_, i) => String(i + 1));
}

function factorToStrings(value: RValue): (string | null)[] {
  if (value.kind !== 'integer') return [];
  const levels = characterValues(getAttr(value, 'levels')) ?? [];
  return value.values.map((code) => {
    if (code === null) return null;
    const label = levels[code - 1];
    return label ?? `<NA level ${code}>`;
  });
}

/** Converts an atomic vector RValue to a flat array of display-ready cell
 *  values (string | number | boolean | null). */
export function vectorToCells(value: RValue): (string | number | boolean | null)[] {
  if (isFactor(value)) return factorToStrings(value);
  switch (value.kind) {
    case 'logical':
      return value.values;
    case 'integer':
    case 'double':
      return value.values;
    case 'character':
      return value.values;
    case 'complex':
      return value.values.map((c) => (c === null ? null : `${c.re}${c.im >= 0 ? '+' : ''}${c.im}i`));
    case 'raw':
      return Array.from(value.values).map((b) => b.toString(16).padStart(2, '0'));
    default:
      return [];
  }
}

export interface NestedCell {
  kind: 'nested';
  preview: string;
  node: ViewModel;
}

export type CellValue = string | number | boolean | null | NestedCell;

export interface DataFrameModel {
  type: 'dataframe';
  nrow: number;
  rowNames: string[];
  columns: { name: string; values: CellValue[] }[];
}

export interface MatrixModel {
  type: 'matrix';
  dim: number[];
  rowNames?: string[];
  colNames?: string[];
  values: (string | number | boolean | null)[];
}

export interface VectorModel {
  type: 'vector';
  rKind: string;
  length: number;
  names?: (string | null)[];
  values: (string | number | boolean | null)[];
}

export interface TreeNode {
  type: 'tree';
  label: string;
  children: { key: string; node: ViewModel }[];
}

export interface ScalarModel {
  type: 'scalar';
  label: string;
}

export type ViewModel = DataFrameModel | MatrixModel | VectorModel | TreeNode | ScalarModel;

/** Human-readable one-line preview shown on a collapsed nested cell, e.g. for
 *  a list-column holding a nested tibble/data.frame per row (as produced by
 *  `tibble(x = list(tibble(...)))`). */
function previewForNode(node: ViewModel): string {
  switch (node.type) {
    case 'dataframe':
      return `data.frame: ${node.nrow} \u00d7 ${node.columns.length}`;
    case 'matrix':
      return `matrix: ${node.dim.join(' \u00d7 ')}`;
    case 'vector':
      return `${node.rKind}[${node.length}]`;
    case 'tree':
      return node.label;
    case 'scalar':
      return node.label;
    default:
      return 'value';
  }
}

/** Builds the display cells for one data.frame column. List-columns (each
 *  element being an arbitrary R object, e.g. a nested tibble) are kept as
 *  structured `NestedCell`s instead of being flattened to NA, so the UI can
 *  render them as expandable/clickable cells. */
function buildColumnCells(col: RValue): CellValue[] {
  if (col.kind === 'list' || col.kind === 'expression') {
    return col.values.map((element) => {
      const node = classifyAndBuild(element);
      return { kind: 'nested', preview: previewForNode(node), node };
    });
  }
  return vectorToCells(col);
}

function buildDataFrame(value: RValue): DataFrameModel {
  if (value.kind !== 'list') throw new Error('Expected list for data.frame');
  const names = characterValues(getAttr(value, 'names')) ?? value.values.map((_, i) => `V${i + 1}`);
  const nrow = value.values.length > 0 ? vectorLength(value.values[0]) : 0;
  const columns = value.values.map((col, i) => ({
    name: names[i] ?? `V${i + 1}`,
    values: buildColumnCells(col),
  }));
  return { type: 'dataframe', nrow, rowNames: resolveRowNames(value, nrow), columns };
}

function buildMatrix(value: RValue): MatrixModel {
  const dimAttr = getAttr(value, 'dim');
  const dim =
    dimAttr && (dimAttr.kind === 'integer' || dimAttr.kind === 'double')
      ? (dimAttr.values.filter((v): v is number => v !== null) as number[])
      : [vectorLength(value), 1];
  const dimnames = getAttr(value, 'dimnames');
  let rowNames: string[] | undefined;
  let colNames: string[] | undefined;
  if (dimnames && dimnames.kind === 'list') {
    rowNames = characterValues(dimnames.values[0])?.map((v) => v ?? '') ?? undefined;
    colNames = characterValues(dimnames.values[1])?.map((v) => v ?? '') ?? undefined;
  }
  return { type: 'matrix', dim, rowNames, colNames, values: vectorToCells(value) };
}

const MAX_TREE_CHILDREN = 500;

function describeScalar(value: RValue): string {
  switch (value.kind) {
    case 'null':
      return 'NULL';
    case 'symbol':
      return `symbol: ${value.name}`;
    case 'environment':
      return `<environment${value.name ? `: ${value.name}` : ''}>`;
    case 'closure':
      return '<function>';
    case 's4':
      return `<S4 object${classNames(value).length ? ` of class ${classNames(value).join(', ')}` : ''}>`;
    case 'unsupported':
      return `<unsupported: ${value.typeName}${value.detail ? ` (${value.detail})` : ''}>`;
    default:
      return `<${value.kind}>`;
  }
}

/** Builds a JSON-safe view model for a parsed RValue, choosing a table
 *  rendering for data.frame/matrix/atomic-vector and a generic tree view
 *  for everything else (lists, S4 objects, closures, environments, ...). */
export function classifyAndBuild(value: RValue): ViewModel {
  if (isDataFrame(value)) {
    return buildDataFrame(value);
  }
  const dim = getAttr(value, 'dim');
  if (dim && (value.kind === 'logical' || value.kind === 'integer' || value.kind === 'double' || value.kind === 'character')) {
    return buildMatrix(value);
  }
  switch (value.kind) {
    case 'logical':
    case 'integer':
    case 'double':
    case 'character':
    case 'complex':
    case 'raw': {
      const namesAttr = characterValues(getAttr(value, 'names'));
      return {
        type: 'vector',
        rKind: isFactor(value) ? 'factor' : value.kind,
        length: vectorLength(value),
        names: namesAttr,
        values: vectorToCells(value),
      };
    }
    case 'null':
    case 'symbol':
    case 'environment':
    case 'closure':
    case 's4':
    case 'unsupported':
      return { type: 'scalar', label: describeScalar(value) };
    case 'list':
    case 'expression': {
      const names = characterValues(getAttr(value, 'names'));
      const children = value.values.slice(0, MAX_TREE_CHILDREN).map((child, i) => ({
        key: names?.[i] ?? `[[${i + 1}]]`,
        node: classifyAndBuild(child),
      }));
      return { type: 'tree', label: `list (${value.values.length} elements)`, children };
    }
    case 'pairlist': {
      const children = value.entries.slice(0, MAX_TREE_CHILDREN).map((entry, i) => ({
        key: entry.tag ?? `[[${i + 1}]]`,
        node: classifyAndBuild(entry.value),
      }));
      return { type: 'tree', label: `pairlist (${value.entries.length} entries)`, children };
    }
    default:
      return { type: 'scalar', label: '<unknown>' };
  }
}
