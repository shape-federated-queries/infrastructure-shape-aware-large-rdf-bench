/**
 * The answers of the engines, the expected answers, and their comparison.
 *
 * The query process writes a term in N-Triples syntax, with blank nodes renamed to `_:b`. Two expected forms exist:
 * - a ground truth (`<query>.json`) computed over the same data, compared as sets, with numeric literals by value
 *   whatever their numeric datatype (Oxigraph, which computes it, stores integer-derived literals as `xsd:integer`,
 *   while QLever keeps the generated datatype, and writes an `xsd:double` as an `xsd:decimal`);
 * - the official LargeRDFBench results (`<query>.srj`), compared as `result_analysis_large_rdf_bench` does: as
 *   multisets of rows over the variables bound in some row on either side, with whitespace flattened in literals,
 *   and numeric literals compared by value at 6 significant digits whatever their numeric datatype. When the
 *   official result of a query is incomplete, `<query>_complete.srj` replaces it: the multiset of the answers over the
 *   union of the sources, where a triple held by two sources matches twice (S7, C8).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const XSD_STRING = `${XSD}string`;
const INTEGER_TYPES = [
  'integer', 'int', 'long', 'short', 'byte', 'nonNegativeInteger', 'positiveInteger', 'nonPositiveInteger',
  'negativeInteger', 'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte',
];
const INTEGER_LITERAL = new RegExp(`^"([+-]?\\d+)"\\^\\^<${XSD.replaceAll('.', '\\.')}(?:${INTEGER_TYPES.join('|')})>$`, 'u');
const NUMERIC = new Set([ 'double', 'float', 'decimal', ...INTEGER_TYPES ]);
const SIGNIFICANT_DIGITS = 6;
const LIMIT = /\bLIMIT\s+\d+/iu;
const ESCAPES: Record<string, string> = { t: '\t', b: '\b', n: '\n', r: '\r', f: '\f', '"': '"', "'": "'", '\\': '\\' };

/** An answer: the N-Triples term of each bound variable. */
export type Answer = Readonly<Record<string, string>>;

/** A term of the SPARQL JSON results. */
export interface Term {
  readonly type: string;
  readonly value: string;
  readonly datatype?: string;
  readonly 'xml:lang'?: string;
}

export type Row = Readonly<Record<string, Term>>;

/**
 * An N-Triples term with numeric literals as their value, whatever their numeric datatype: integer-derived literals
 * exactly, the others as a double, so that `"10000"^^xsd:double` (the data), `"10000.0"^^xsd:decimal` (QLever writes
 * a double so) and `"10000"^^xsd:integer` are one term.
 */
export function canonicalTerm(term: string): string {
  const integer = INTEGER_LITERAL.exec(term);
  if (integer !== null) {
    return `NUM|${BigInt(integer[1]!).toString()}`;
  }
  const parsed = term.startsWith('"') ? parseTerm(term) : undefined;
  if (parsed?.datatype?.startsWith(XSD) === true && NUMERIC.has(parsed.datatype.slice(XSD.length))) {
    const number = Number(parsed.value);
    if (Number.isFinite(number)) {
      return `NUM|${Number.isSafeInteger(number) ? BigInt(number).toString() : String(number)}`;
    }
  }
  return term;
}

/** The key of an answer for the exact comparison. */
export function answerKey(answer: Answer): string {
  return Object.keys(answer).sort().map(variable => `${variable}=${canonicalTerm(answer[variable]!)}`).join('\t');
}

/** The value of the lexical form of an N-Triples literal; JSON string escapes are a subset of its escapes. */
export function unescape(lexical: string): string {
  return lexical.replaceAll(/\\(?:u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|(.))/gu, (_, short?: string, long?: string, code?: string) =>
    short !== undefined || long !== undefined ?
      String.fromCodePoint(Number.parseInt((short ?? long)!, 16)) :
      ESCAPES[code!]!);
}

/** An N-Triples term as a term of the SPARQL JSON results. */
export function parseTerm(text: string): Term {
  if (text.startsWith('<')) {
    return { type: 'uri', value: text.slice(1, -1) };
  }
  if (text.startsWith('_:')) {
    return { type: 'bnode', value: text.slice(2) };
  }
  const end = text.lastIndexOf('"');
  const value = unescape(text.slice(1, end));
  const suffix = text.slice(end + 1);
  if (suffix.startsWith('@')) {
    return { type: 'literal', value, 'xml:lang': suffix.slice(1) };
  }
  return suffix.startsWith('^^') ? { type: 'literal', value, datatype: suffix.slice(3, -1) } : { type: 'literal', value };
}

/** The key of a term, `termKey` of `result_analysis_large_rdf_bench`. */
export function officialTermKey(term: Term | undefined): string {
  if (term === undefined) {
    return '∅';
  }
  if (!term.type.includes('literal')) {
    return `${term.type}|${term.value}`;
  }
  const language = (term['xml:lang'] ?? '').toLowerCase();
  const datatype = language ? '' : term.datatype ?? XSD_STRING;
  if (!language && NUMERIC.has(datatype.split('#').pop()!)) {
    const number = Number(term.value);
    if (Number.isFinite(number)) {
      return `NUM|${number.toPrecision(SIGNIFICANT_DIGITS)}`;
    }
  }
  return `L|${language}|${datatype}|${term.value.replaceAll(/\s+/gu, ' ').trim()}`;
}

/** How answers compare with the expected answers: the rows missing and in excess. */
export interface Comparison {
  readonly correct: boolean;
  readonly missing: number;
  readonly extra: number;
}

function counts(keys: readonly string[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const key of keys) {
    found.set(key, (found.get(key) ?? 0) + 1);
  }
  return found;
}

/** The number of keys of `left` in excess of `right`, with multiplicity. */
function excess(left: Map<string, number>, right: Map<string, number>): number {
  let total = 0;
  for (const [ key, count ] of left) {
    total += Math.max(count - (right.get(key) ?? 0), 0);
  }
  return total;
}

/** The multiset comparison with an official result, over the variables bound in some row on either side. */
export function compareOfficial(answers: readonly Answer[], expected: readonly Row[]): Comparison {
  const found: Row[] = answers.map(answer => Object.fromEntries(Object.entries(answer)
    .map(([ variable, term ]) => [ variable, parseTerm(term) ])));
  const variables = [ ...new Set([ ...found, ...expected ].flatMap(row => Object.keys(row))) ].sort();
  const keys = (rows: readonly Row[]): Map<string, number> => counts(rows.map(row => variables
    .map(variable => `${variable}=${officialTermKey(row[variable])}`).join('\t')));
  const [ got, reference ] = [ keys(found), keys(expected) ];
  const missing = excess(reference, got);
  const extra = excess(got, reference);
  return { correct: missing === 0 && extra === 0, missing, extra };
}

/** A ground truth of the mini benchmark. */
export interface GroundTruth {
  readonly answers: readonly Answer[];
  readonly has_limit: boolean;
  readonly answers_without_limit?: readonly Answer[];
  readonly relevant_sources?: Readonly<Record<string, readonly string[]>>;
}

/** Set equality with a ground truth; with a LIMIT, the answers are some of the expected number of answers. */
export function compareGroundTruth(answers: readonly Answer[], truth: GroundTruth): Comparison {
  const found = new Set(answers.map(answerKey));
  if (truth.has_limit) {
    const complete = new Set((truth.answers_without_limit ?? []).map(answerKey));
    const extra = [ ...found ].filter(key => !complete.has(key)).length;
    return { correct: extra === 0 && answers.length === truth.answers.length, missing: 0, extra };
  }
  const expected = new Set(truth.answers.map(answerKey));
  const missing = [ ...expected ].filter(key => !found.has(key)).length;
  const extra = [ ...found ].filter(key => !expected.has(key)).length;
  return { correct: missing === 0 && extra === 0, missing, extra };
}

/** Whether two answer lists are the same multiset, for the exact comparison. */
export function sameBag(answers: readonly Answer[], other: readonly Answer[]): boolean {
  const [ left, right ] = [ counts(answers.map(answerKey)), counts(other.map(answerKey)) ];
  return excess(left, right) === 0 && excess(right, left) === 0;
}

/** The expected answers of a query. */
export type Expected =
  | { readonly kind: 'official'; readonly rows: readonly Row[] } |
  { readonly kind: 'ground-truth'; readonly truth: GroundTruth };

export function expectedCount(expected: Expected): number {
  return expected.kind === 'official' ? expected.rows.length : expected.truth.answers.length;
}

export function compare(answers: readonly Answer[], expected: Expected): Comparison {
  return expected.kind === 'official' ? compareOfficial(answers, expected.rows) : compareGroundTruth(answers, expected.truth);
}

/**
 * The expected answers of a query in `folder`: `<query>_complete.srj` or else `<query>.srj` (official), or
 * `<query>.json` (ground truth).
 */
export function loadExpected(folder: string, query: string): Expected | undefined {
  const complete = join(folder, `${query}_complete.srj`);
  const official = existsSync(complete) ? complete : join(folder, `${query}.srj`);
  if (existsSync(official)) {
    const results = JSON.parse(readFileSync(official, 'utf8')) as { results: { bindings: Row[] } };
    return { kind: 'official', rows: results.results.bindings };
  }
  const truth = join(folder, `${query}.json`);
  if (existsSync(truth)) {
    return { kind: 'ground-truth', truth: JSON.parse(readFileSync(truth, 'utf8')) as GroundTruth };
  }
  return undefined;
}

export function hasLimit(query: string): boolean {
  return LIMIT.test(query);
}
