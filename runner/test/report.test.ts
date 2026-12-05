import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Answer, Expected } from '../lib/answers.ts';
import type { QueryRow } from '../lib/report.ts';
import {
  askReachPruning, checkSelection, compareQueries, experiments, geometricMean, median, queryRow, summarize,
} from '../lib/report.ts';

const A: Answer = { x: '<http://a>' };
const B: Answer = { x: '<http://b>' };
const SELECT = 'SELECT * WHERE { ?x ?p ?o }';

/** The output of a query process with two measured runs, the first with the answers of the warmup, not the second. */
function output(answers: Answer[], statistics: Record<string, unknown> | null = null): Record<string, unknown> {
  const run = (executionTime: number, first: number | null, requests: Record<string, number>, digest: string): unknown =>
    ({ executionTime, firstAnswerTime: first, answerTimes: first === null ? [] : [ first, first + 1 ],
      results: answers.length, answersDigest: digest, requests, statistics });
  return {
    peakMemory: 123_456_789,
    answers,
    warmup: run(9, 1, { e1: 9 }, 'd0'),
    runs: [ run(10, 2, { e1: 2, e2: 1 }, 'd0'), run(30, null, { e1: 4, e2: 1 }, 'd1') ],
  };
}

const NOTHING = {
  results: null, expected: null, reference: null, correct: null, missing: null, extra: null, sameBagAsStock: null,
  soundSelection: null, missingSources: [], executionTime: null, firstAnswerTime: null, requests: null,
  requestsPerEndpoint: null, planningTime: null, summaryLoadTime: null, warmupTime: null,
  peakMemory: null, runs: [], assignments: null, patternSources: null, askQueries: null, stages: {}, pruning: null,
};
/** The measures of `output`, whose runs have the planning time `planningTime`. */
function measures(planningTime: number | null): Record<string, unknown> {
  return {
    executionTime: 20, firstAnswerTime: 2, requests: 4, requestsPerEndpoint: { e1: 2, e2: 1 }, planningTime,
    warmupTime: 9, peakMemory: 123_456_789,
    runs: [
      { executionTime: 10, firstAnswerTime: 2, answerTimes: [ 2, 3 ], requests: 3, planningTime, sameAnswersAsWarmup: true },
      { executionTime: 30, firstAnswerTime: null, answerTimes: [], requests: 5, planningTime, sameAnswersAsWarmup: false },
    ],
  };
}

describe('statistics helpers', () => {
  it('takes medians and geometric means', () => {
    expect(median([])).toBeNull();
    expect(median([ 3, 1, 2 ])).toBe(2);
    expect(median([ 4, 1, 2, 3 ])).toBe(2.5);
    expect(geometricMean([ 0 ])).toBeNull();
    expect(geometricMean([ 1, 0, 100 ])).toBeCloseTo(10, 12);
  });

  it('orders the queries simple, complex, large, then edge, by number', () => {
    expect([ 'E1', 'B2', 'C10', 'S2', 'C2', 'S1', 'X1', 'Sa', 'Sb' ].sort(compareQueries))
      .toEqual([ 'Sa', 'Sb', 'S1', 'S2', 'C2', 'C10', 'B2', 'E1', 'X1' ]);
    expect([ compareQueries('S1', 'S1'), compareQueries('Sa', 'Sb'), compareQueries('Sb', 'Sa') ]).toEqual([ 0, -1, 1 ]);
  });

  it('checks that every relevant source is selected', () => {
    const relevant = { '?x <p> ?y': [ 'e1', 'e2' ], '?y <q> ?z': [] };
    expect(checkSelection({ '?x <p> ?y': [ 'e1', 'e2', 'e3' ], '?y <q> ?z': [] }, relevant))
      .toEqual({ sound: true, missing: [] });
    expect(checkSelection({ '?x <p> ?y': [ 'e1' ], '?y <q> ?z': [ 'e1' ] }, relevant))
      .toEqual({ sound: false, missing: [ '?x <p> ?y -> e2' ] });
    expect(checkSelection({ '?x <p> ?y': [ 'e1', 'e2' ] }, relevant))
      .toEqual({ sound: null, missing: [ 'unmatched pattern ?y <q> ?z' ] });
    expect(checkSelection(undefined, relevant)).toEqual({ sound: null, missing: [] });
  });
});

describe('queryRow', () => {
  it('reports a query not run, a timeout and an error', () => {
    expect(queryRow('S1', SELECT, undefined, undefined, undefined))
      .toEqual({ query: 'S1', status: 'not run', error: null, ...NOTHING });
    expect(queryRow('S1', SELECT, { error: 'timeout after 600 s' }, undefined, undefined))
      .toEqual({ query: 'S1', status: 'timeout', error: 'timeout after 600 s', ...NOTHING });
    expect(queryRow('S1', SELECT, { error: `Error: ${'x'.repeat(3000)}` }, undefined, undefined))
      .toEqual({ query: 'S1', status: 'error', error: `Error: ${'x'.repeat(1993)}`, ...NOTHING });
  });

  it('keeps the source selection and the peak memory of a run that timed out', () => {
    const selection = { strategy: 'sass', planningTime: 957, assignments: 1296, patternSources: 25, s1Assignments: 1296 };
    const failed = { error: 'timeout after 600 s', selection, peakMemory: 1_500_000_000 };
    expect(queryRow('B6', SELECT, failed, undefined, undefined)).toEqual({
      query: 'B6',
      status: 'timeout',
      error: 'timeout after 600 s',
      ...NOTHING,
      assignments: 1296,
      patternSources: 25,
      stages: { s1Assignments: 1296 },
      peakMemory: 1_500_000_000,
    });
  });

  it('keeps the warmup and the runs that ended before an execution timed out, without medians nor check', () => {
    const ended = output([ A ], { planningTime: 6 });
    const failed = {
      error: 'timeout after 1200 s', timedOutExecution: 2, answers: [ A ], warmup: ended.warmup,
      runs: [ (ended.runs as unknown[])[0] ], peakMemory: 2_000_000,
    };
    expect(queryRow('B6', SELECT, failed, undefined, [ A ])).toEqual({
      query: 'B6',
      status: 'timeout',
      error: 'timeout after 1200 s',
      ...NOTHING,
      peakMemory: 2_000_000,
      warmupTime: 9,
      runs: [{ executionTime: 10, firstAnswerTime: 2, answerTimes: [ 2, 3 ], requests: 3, planningTime: 6, sameAnswersAsWarmup: true }],
    });
  });

  it('compares the answers of a run with the warmup only when both have a digest', () => {
    const run = { executionTime: 10, firstAnswerTime: null, answerTimes: [], requests: {}, statistics: null };
    const row = queryRow('S1', SELECT, {
      peakMemory: 1, answers: [], warmup: run, runs: [ run, { ...run, answersDigest: 'd0' }],
    }, undefined, undefined);
    expect(row.runs.map(measure => measure.sameAnswersAsWarmup)).toEqual([ null, null ]);
  });

  it('does not compare the answers of the runs of a query with a LIMIT, which may differ', () => {
    const limited = queryRow('C4', `${SELECT} LIMIT 1`, output([ A ]), undefined, undefined);
    expect(limited.runs.map(measure => measure.sameAnswersAsWarmup)).toEqual([ null, null ]);
  });

  it('checks the answers against an official result, and reads the statistics of the warmup', () => {
    const expected: Expected = { kind: 'official', rows: [{ x: { type: 'uri', value: 'http://a' } }] };
    const statistics = {
      strategy: 'sass', planningTime: 3, assignments: 2, patternSources: 5, askQueries: 4, s1Solutions: 7,
      s2Assignments: 1, summaryQuads: 3, fallback: undefined, selectedSources: {}, summaryLoadTime: 120,
    };
    expect(queryRow('S1', SELECT, output([ A, B ], statistics), expected, [ A, B ])).toEqual({
      query: 'S1',
      status: 'ok',
      error: null,
      results: 2,
      expected: 1,
      reference: 'official',
      correct: false,
      missing: 0,
      extra: 1,
      sameBagAsStock: true,
      soundSelection: null,
      missingSources: [],
      ...measures(3),
      summaryLoadTime: 120,
      assignments: 2,
      patternSources: 5,
      askQueries: 4,
      // The counters of the stages: FedUP's ASK queries, SASS's stages, and the summary (its load time apart).
      stages: { askQueries: 4, s1Solutions: 7, s2Assignments: 1, summaryQuads: 3 },
      pruning: null,
    });
  });

  it('checks the selection against the relevant sources of a ground truth', () => {
    const expected: Expected = { kind: 'ground-truth', truth: {
      has_limit: false, answers: [ A ], relevant_sources: { '?x ?p ?o': [ 'e1', 'e2' ] },
    }};
    const pruning = { patterns: [ '?x ?p ?o' ], exhaustivePairs: 2, stages: [] };
    const row = queryRow('E1', SELECT, output([ A ], { selectedSources: { '?x ?p ?o': [ 'e1' ] }, pruning }), expected, undefined);
    expect(row).toEqual({
      query: 'E1', status: 'ok', error: null, results: 1, expected: 1, reference: 'ground-truth', correct: true,
      missing: 0, extra: 0, sameBagAsStock: null, soundSelection: false, missingSources: [ '?x ?p ?o -> e2' ],
      ...measures(null), summaryLoadTime: null, assignments: null, patternSources: null,
      askQueries: null, stages: {},
      pruning,
    });
  });

  it('falls back on the stock answers, by count for a LIMIT, and checks nothing without them', () => {
    const stockRow = queryRow('C1', SELECT, output([ B ]), undefined, [ A ]);
    expect([ stockRow.reference, stockRow.expected, stockRow.correct, stockRow.sameBagAsStock ])
      .toEqual([ 'stock', 1, false, false ]);
    const limited = queryRow('C1', `${SELECT} LIMIT 1`, output([ B ]), undefined, [ A ]);
    expect([ limited.reference, limited.expected, limited.correct, limited.sameBagAsStock ])
      .toEqual([ 'stock-count', 1, true, null ]);
    const alone = queryRow('C1', SELECT, output([ B ]), undefined, undefined);
    expect([ alone.reference, alone.expected, alone.correct, alone.sameBagAsStock ]).toEqual([ null, null, null, null ]);
  });

  it('has no per-endpoint requests without measured runs', () => {
    const row = queryRow('S1', SELECT, { ...output([ A ]), runs: [] }, undefined, undefined);
    expect([ row.executionTime, row.requests, row.requestsPerEndpoint, row.runs ]).toEqual([ null, null, null, []]);
  });
});

/** A row with a first stage keeping `pairs` pairs. */
function traced(query: string, pairs: number, status: QueryRow['status'] = 'ok'): QueryRow {
  const stage = (name: string, removed: string[], causes: Record<string, number>): unknown =>
    ({ stage: name, pairsIn: 9, pairsOut: pairs, removedPairs: removed, causes, removed: [], removedTotal: removed.length });
  return {
    ...queryRow(query, SELECT, status === 'ok' ?
      output([ A ], { patternSources: pairs, planningTime: 4, summaryLoadTime: pairs * 10 }) :
      undefined,
      { kind: 'ground-truth', truth: { has_limit: false, answers: [ A ] }}, undefined),
    pruning: { patterns: [], exhaustivePairs: 9, stages: [
      stage('s1', [ '0 e1', '0 e2' ], { summary: 2 }),
      stage('s3', [ '1 e1' ], { 's3:filter (?a > 200)': 1 }),
    ] as never },
  };
}

describe('summaries', () => {
  it('counts the outcomes, totals over the common queries, and adds the pruning of every stage', () => {
    // S4 completed without measured runs (no repetition), so it adds no requests and no time.
    const unmeasured = queryRow('S4', SELECT, { ...output([ A ]), runs: [] }, undefined, undefined);
    const rows = [ traced('S1', 3), traced('S2', 5), queryRow('S3', SELECT, { error: 'timeout after 1 s' }, undefined, undefined), unmeasured ];
    expect(summarize('authority/iri_regex', 'sass', rows, new Set([ 'S1', 'S4' ]))).toEqual({
      experiment: 'authority/iri_regex',
      engine: 'sass',
      queries: 4,
      ok: 3,
      timeouts: 1,
      errors: 0,
      correct: 2,
      incorrect: 0,
      unchecked: 1,
      sameBagAsStock: 0,
      differentBagFromStock: 0,
      // The second run of S1 and of S2; S3 timed out and S4 has no measured run.
      runsWithDifferentAnswers: 2,
      unsoundSelections: 0,
      commonQueries: 2,
      requestsTotal: 4,
      executionTimeGeometricMean: expect.closeTo(20, 12) as number,
      planningTimeGeometricMean: expect.closeTo(4, 12) as number,
      // Over every query that loaded a summary, S1 and S2, not only the common ones.
      summaryLoadTimeMedian: 40,
      patternSourcesTotal: 3,
      pruning: {
        s1: { removedPairs: 4, causes: { summary: 4 }},
        s3: { removedPairs: 2, causes: { 's3:filter (?a > 200)': 2 }},
      },
    });
  });

  it('attributes to the ASK reach the first-stage pairs that SASS without it keeps', () => {
    const untraced = { ...traced('S3', 1), pruning: null };
    expect(askReachPruning('authority/baseline', [ traced('S1', 3), traced('S2', 5), untraced ],
      [ traced('S1', 7), traced('S2', 5), traced('S3', 9) ])).toEqual({
      experiment: 'authority/baseline',
      queries: [{ query: 'S1', prunedPairs: 4 }, { query: 'S2', prunedPairs: 0 }],
      prunedPairsTotal: 4,
    });
  });

  it('finds the experiments of a results folder, the folder itself included', () => {
    const root = mkdtempSync(join(tmpdir(), 'results-'));
    for (const folder of [ '', 'reference', 'authority/iri_regex', 'authority/iri_regex/sass' ]) {
      mkdirSync(join(root, folder), { recursive: true });
    }
    for (const folder of [ '', 'reference', 'authority/iri_regex' ]) {
      writeFileSync(join(root, folder, 'run.json'), '{}');
    }
    expect(experiments(root)).toEqual([ '.', 'authority/iri_regex', 'reference' ]);
  });
});
