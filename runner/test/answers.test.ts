import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Row } from '../lib/answers.ts';
import {
  answerKey, canonicalTerm, compare, compareGroundTruth, compareOfficial, expectedCount, hasLimit, loadExpected,
  officialTermKey, parseTerm, sameBag, unescape,
} from '../lib/answers.ts';

const XSD = 'http://www.w3.org/2001/XMLSchema#';

describe('terms', () => {
  it('canonicalizes integer-derived literals by value, and nothing else', () => {
    expect(canonicalTerm(`"028"^^<${XSD}int>`)).toBe(`"28"^^<${XSD}integer>`);
    expect(canonicalTerm(`"-0"^^<${XSD}unsignedByte>`)).toBe(`"0"^^<${XSD}integer>`);
    expect(canonicalTerm(`"2.5"^^<${XSD}decimal>`)).toBe(`"2.5"^^<${XSD}decimal>`);
    expect(canonicalTerm('"28"')).toBe('"28"');
    expect(canonicalTerm(`"28"^^<${XSD.replace('.', 'x')}int>`)).toBe(`"28"^^<${XSD.replace('.', 'x')}int>`);
  });

  it('keys an answer by its sorted variables', () => {
    expect(answerKey({ y: `"1"^^<${XSD}int>`, x: '<http://a>' })).toBe(`x=<http://a>\ty="1"^^<${XSD}integer>`);
  });

  it('unescapes the N-Triples escapes', () => {
    expect(unescape(String.raw`a\tb\n\"c\\ é\U0001F600\'`)).toBe('a\tb\n"c\\ é😀\'');
  });

  it('parses IRIs, blank nodes, and plain, tagged and typed literals', () => {
    expect(parseTerm('<http://a/b>')).toEqual({ type: 'uri', value: 'http://a/b' });
    expect(parseTerm('_:b')).toEqual({ type: 'bnode', value: 'b' });
    expect(parseTerm(String.raw`"say \"hi\""`)).toEqual({ type: 'literal', value: 'say "hi"' });
    expect(parseTerm('"chat"@fr')).toEqual({ type: 'literal', value: 'chat', 'xml:lang': 'fr' });
    expect(parseTerm(`"1.5"^^<${XSD}double>`)).toEqual({ type: 'literal', value: '1.5', datatype: `${XSD}double` });
  });

  it('keys official terms as result_analysis_large_rdf_bench does', () => {
    expect(officialTermKey(undefined)).toBe('∅');
    expect(officialTermKey({ type: 'uri', value: 'http://a' })).toBe('uri|http://a');
    expect(officialTermKey({ type: 'literal', value: ' a \n b ' })).toBe(`L||${XSD}string|a b`);
    expect(officialTermKey({ type: 'literal', value: 'a', 'xml:lang': 'EN' })).toBe('L|en||a');
    expect(officialTermKey({ type: 'typed-literal', value: '21.7331436896185', datatype: `${XSD}double` }))
      .toBe('NUM|21.7331');
    expect(officialTermKey({ type: 'literal', value: '1234565', datatype: `${XSD}int` })).toBe('NUM|1.23457e+6');
    expect(officialTermKey({ type: 'literal', value: 'NaN', datatype: `${XSD}float` })).toBe(`L||${XSD}float|NaN`);
    expect(officialTermKey({ type: 'literal', value: '5', datatype: `${XSD}gYear` })).toBe(`L||${XSD}gYear|5`);
  });
});

describe('comparisons', () => {
  it('compares with an official result as multisets over the bound variables, numbers by value', () => {
    const expected: Row[] = [
      { x: { type: 'uri', value: 'http://a' }, n: { type: 'literal', value: '1.0', datatype: `${XSD}decimal` } },
      { x: { type: 'uri', value: 'http://a' }, n: { type: 'literal', value: '1.0', datatype: `${XSD}decimal` } },
      { x: { type: 'uri', value: 'http://b' } },
    ];
    expect(compareOfficial([
      { x: '<http://a>', n: `"1"^^<${XSD}double>` },
      { x: '<http://a>', n: `"1"^^<${XSD}integer>` },
      { x: '<http://b>' },
    ], expected)).toEqual({ correct: true, missing: 0, extra: 0 });
    expect(compareOfficial([
      { x: '<http://a>', n: `"1"^^<${XSD}double>` },
      { x: '<http://b>' },
      { x: '<http://c>' },
    ], expected)).toEqual({ correct: false, missing: 1, extra: 1 });
  });

  it('compares with a ground truth as sets, and with a LIMIT as a subset of the expected size', () => {
    const truth = { has_limit: false, answers: [{ x: `"1"^^<${XSD}integer>` }, { x: '<http://a>' }] };
    expect(compareGroundTruth([{ x: '<http://a>' }, { x: `"1"^^<${XSD}int>` }, { x: '<http://a>' }], truth))
      .toEqual({ correct: true, missing: 0, extra: 0 });
    expect(compareGroundTruth([{ x: '<http://a>' }, { x: '<http://b>' }], truth))
      .toEqual({ correct: false, missing: 1, extra: 1 });
    const limited = { has_limit: true, answers: [{ x: '<http://a>' }], answers_without_limit: truth.answers };
    expect(compareGroundTruth([{ x: `"1"^^<${XSD}short>` }], limited)).toEqual({ correct: true, missing: 0, extra: 0 });
    expect(compareGroundTruth([{ x: '<http://b>' }], limited)).toEqual({ correct: false, missing: 0, extra: 1 });
    expect(compareGroundTruth([], limited)).toEqual({ correct: false, missing: 0, extra: 0 });
    expect(compareGroundTruth([], { has_limit: true, answers: [] })).toEqual({ correct: true, missing: 0, extra: 0 });
  });

  it('compares bags with multiplicity', () => {
    expect(sameBag([{ x: '<http://a>' }, { x: '<http://a>' }], [{ x: '<http://a>' }, { x: '<http://a>' }])).toBe(true);
    expect(sameBag([{ x: '<http://a>' }, { x: '<http://a>' }], [{ x: '<http://a>' }])).toBe(false);
    expect(sameBag([{ x: '<http://a>' }], [{ x: '<http://a>' }, { x: '<http://a>' }])).toBe(false);
  });

  it('detects a LIMIT clause', () => {
    expect(hasLimit('SELECT * WHERE { ?s ?p ?o } limit 10')).toBe(true);
    expect(hasLimit('SELECT ?limit WHERE { ?s ?p ?limit }')).toBe(false);
  });
});

describe('loadExpected', () => {
  it('loads an official result before a ground truth, and nothing for an unknown query', () => {
    const folder = mkdtempSync(join(tmpdir(), 'expected-'));
    const rows = [{ x: { type: 'uri', value: 'http://a' } }];
    writeFileSync(join(folder, 'S1.srj'), JSON.stringify({ head: { vars: [ 'x' ] }, results: { bindings: rows } }));
    writeFileSync(join(folder, 'S1.json'), JSON.stringify({ has_limit: false, answers: [] }));
    const truth = { has_limit: false, answers: [{ x: '<http://a>' }], relevant_sources: { '?x <p> ?y': [ 'e1' ] } };
    writeFileSync(join(folder, 'E1.json'), JSON.stringify(truth));
    const official = loadExpected(folder, 'S1')!;
    expect(official).toEqual({ kind: 'official', rows });
    expect(expectedCount(official)).toBe(1);
    expect(compare([{ x: '<http://a>' }], official)).toEqual({ correct: true, missing: 0, extra: 0 });
    const groundTruth = loadExpected(folder, 'E1')!;
    expect(groundTruth).toEqual({ kind: 'ground-truth', truth });
    expect(expectedCount(groundTruth)).toBe(1);
    expect(compare([], groundTruth)).toEqual({ correct: false, missing: 1, extra: 0 });
    expect(loadExpected(folder, 'C1')).toBeUndefined();
  });
});
