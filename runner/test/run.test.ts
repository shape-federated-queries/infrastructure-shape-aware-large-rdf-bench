import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunSettings } from '../lib/run.ts';
import { digest, engines, gitCommit, QUERY_PROCESS, runQuery, summaryDigests } from '../lib/run.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const COMUNICA = join(FIXTURES, 'comunica');
const ACTOR = join(COMUNICA, 'packages/actor-optimize-query-operation-result-aware-source-selection/config');
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const SETTINGS: RunSettings = {
  comunica: COMUNICA,
  endpoints: join(FIXTURES, 'endpoints.json'),
  repetitions: 2,
  timeoutSeconds: 30,
  trace: false,
};
const ANSWERS = [
  { x: '<http://a>', n: `"1"^^<${XSD}int>` },
  { x: '_:b', n: '"chat"@fr' },
  { x: '<http://b>', n: String.raw`"say \"hi\""` },
];
const measured = (statistics: unknown): unknown => ({
  executionTime: expect.any(Number) as number,
  firstAnswerTime: expect.any(Number) as number,
  answerTimes: [ expect.any(Number), expect.any(Number), expect.any(Number) ] as number[],
  results: 3,
  // The SHA-256 of the three answers, each with its variables sorted, the answers sorted and joined by newlines.
  answersDigest: '624a7f7c2ceb770b6ffeefdf4765c786e4a8d1a90f9b9d3b5416006ea86488f8',
  requests: { 'data:': 1 },
  statistics,
});

describe('engines', () => {
  it('gives every engine its config and summary', () => {
    const selected = engines(COMUNICA, { fedup: 'f.nq', shapeIndex: 'reach.ttl', shapeIndexNoAsk: 'noask.ttl' },
      [ 'stock', 'fedup', 'fedup-noqask', 'sass-s1', 'sass-s12', 'sass', 'sass-noask', 'sass-qask' ]);
    expect(selected).toEqual({ value: [
      { name: 'stock', config: join(COMUNICA, 'engines/config-query-sparql/config/config-default.json') },
      { name: 'fedup', config: join(ACTOR, 'config-fedup.json'), summary: 'f.nq' },
      { name: 'fedup-noqask', config: join(ACTOR, 'config-fedup-noqask.json'), summary: 'f.nq' },
      { name: 'sass-s1', config: join(ACTOR, 'config-sass-s1.json'), summary: 'reach.ttl' },
      { name: 'sass-s12', config: join(ACTOR, 'config-sass-s12.json'), summary: 'reach.ttl' },
      { name: 'sass', config: join(ACTOR, 'config-sass.json'), summary: 'reach.ttl' },
      { name: 'sass-noask', config: join(ACTOR, 'config-sass.json'), summary: 'noask.ttl' },
      { name: 'sass-qask', config: join(ACTOR, 'config-sass-qask.json'), summary: 'reach.ttl' },
    ]});
  });

  it('selects engines by name, and names the summary an engine lacks', () => {
    expect(engines(COMUNICA, {}, [ 'stock' ])).toEqual({ value: [
      { name: 'stock', config: join(COMUNICA, 'engines/config-query-sparql/config/config-default.json') },
    ]});
    expect(engines(COMUNICA, {}, [ 'stock', 'sass-noask' ]))
      .toEqual({ error: new Error('the engine sass-noask needs --shape-index-noask') });
  });
});

describe('runQuery', () => {
  const stock = { name: 'stock' as const, config: 'stock.json' };
  const sass = { name: 'sass' as const, config: 'sass.json', summary: '/index/shape-index.ttl' };

  it('runs the query process with the stock engine: the answers of the warmup, and the measured runs', async() => {
    const output = await runQuery(stock, join(FIXTURES, 'queries/S1.sparql'), SETTINGS);
    const statistics = { strategy: 'sass', planningTime: 2, assignments: 1, patternSources: 2 };
    expect(output).toEqual({
      peakMemory: expect.any(Number) as number,
      answers: ANSWERS,
      warmup: measured(statistics),
      runs: [ measured(statistics), measured(statistics) ],
    });
    // The time of every answer, from the start of the run, in order; the first is the time to the first answer.
    const warmup = output.warmup as { answerTimes: number[]; firstAnswerTime: number; executionTime: number };
    expect(warmup.answerTimes[0]).toBe(warmup.firstAnswerTime);
    expect([ ...warmup.answerTimes ].sort((left, right) => left - right)).toEqual(warmup.answerTimes);
    expect(warmup.answerTimes[2]! <= warmup.executionTime).toBe(true);
    // The peak resident memory of the process, in bytes: more than the 10 MB of an empty Node.js process.
    expect(output.peakMemory as number > 10_000_000).toBe(true);
  });

  it('gives a summary to the engine, and the trace switch to its warmup only', async() => {
    const output = await runQuery(sass, join(FIXTURES, 'queries/S1.sparql'), { ...SETTINGS, trace: true, repetitions: 1 });
    const statistics = { strategy: 'sass', planningTime: 2, assignments: 1, patternSources: 2, summary: sass.summary };
    expect(output.warmup).toEqual(measured({ ...statistics, trace: true }));
    expect(output.runs).toEqual([ measured({ ...statistics, trace: false }) ]);
    const untraced = await runQuery(sass, join(FIXTURES, 'queries/S1.sparql'), { ...SETTINGS, repetitions: 0 });
    expect((untraced.warmup as { statistics: { trace: boolean } }).statistics.trace).toBe(false);
  });

  it('reads lines of output larger than a pipe holds, whole', async() => {
    const query = join(mkdtempSync(join(tmpdir(), 'fedbench-many-')), 'many.sparql');
    writeFileSync(query, '# MANY\nSELECT * WHERE { ?x ?p ?n }');
    const output = await runQuery(stock, query, { ...SETTINGS, repetitions: 1 });
    expect(output.answers).toEqual(Array.from({ length: 30_000 }, () => ANSWERS[0]));
    expect((output.runs as { answerTimes: number[]; results: number }[]).map(run => [ run.answerTimes.length, run.results ]))
      .toEqual([[ 30_000, 30_000 ]]);
  });

  it('fails a run that fell back to the exhaustive assignment, but not a stock run', async() => {
    const fallback = await runQuery(sass, join(FIXTURES, 'queries/S2.sparql'), SETTINGS);
    expect(String(fallback.error)).toMatch(/^Error: fallback to the exhaustive assignment: no summary\n/u);
    const output = await runQuery(stock, join(FIXTURES, 'queries/S2.sparql'), { ...SETTINGS, repetitions: 0 });
    expect(output.answers).toEqual(ANSWERS);
  });

  it('reports an engine error, and a run without answers', async() => {
    const failed = await runQuery(stock, join(FIXTURES, 'queries/B1.sparql'), SETTINGS);
    expect(String(failed.error)).toMatch(/^Error: boom\n/u);
    const empty = await runQuery(stock, join(FIXTURES, 'queries/C1.sparql'), { ...SETTINGS, repetitions: 0 });
    expect(empty.answers).toEqual([]);
    expect((empty.warmup as { firstAnswerTime: unknown }).firstAnswerTime).toBeNull();
    expect((empty.warmup as { answerTimes: unknown }).answerTimes).toEqual([]);
  });

  it('reports a timeout, a process without output, and an invalid output', async() => {
    const process_ = join(FIXTURES, 'process.cjs');
    const run = (config: string, timeoutSeconds = 30): ReturnType<typeof runQuery> =>
      runQuery({ name: 'stock', config }, 'q.sparql', { ...SETTINGS, process: process_, timeoutSeconds });
    expect(await run('sleep', 0.5)).toEqual({ error: 'timeout after 0.5 s', timedOutExecution: 'warmup' });
    expect(await run('silent')).toEqual({ error: 'no output (exit 3): crashed' });
    expect(await run('garbage')).toEqual({ error: 'invalid output (exit 0): not json' });
  });

  it('times every execution apart, and stops at the first that exceeds the timeout, keeping the ended ones', async() => {
    const process_ = join(FIXTURES, 'process.cjs');
    const run = (config: string, timeoutSeconds: number): ReturnType<typeof runQuery> =>
      runQuery({ name: 'sass', config }, 'q.sparql', { ...SETTINGS, process: process_, timeoutSeconds });
    const measure = { executionTime: 300, firstAnswerTime: 100, answerTimes: [ 100 ], results: 1, requests: { e1: 2 }, statistics: null };
    const answers = [{ x: '<http://a>' }];
    // Three executions of 300 ms: 900 ms in all, but none exceeds the timeout of 500 ms.
    expect(await run('steady', 0.5))
      .toEqual({ peakMemory: 42, answers, warmup: measure, runs: [ measure, measure ] });
    expect(await run('slow-run', 0.5)).toEqual({
      error: 'timeout after 0.5 s', timedOutExecution: 2, answers, warmup: measure, runs: [ measure ],
    });
  });

  it('keeps the source selection and peak memory a failed run reported before failing', async() => {
    const process_ = join(FIXTURES, 'process.cjs');
    const run = (config: string, timeoutSeconds = 30): ReturnType<typeof runQuery> =>
      runQuery({ name: 'sass', config }, 'q.sparql', { ...SETTINGS, process: process_, timeoutSeconds });
    const selection = { assignments: 1296, patternSources: 25, s1Assignments: 1296 };
    const peakMemory = 1_500_000_000;
    expect(await run('selection-sleep', 0.5))
      .toEqual({ error: 'timeout after 0.5 s', timedOutExecution: 'warmup', selection, peakMemory });
    expect(await run('selection-silent')).toEqual({ error: 'no output (exit 3): crashed', selection, peakMemory });
  });

  it('defaults to the query process next to the module', () => {
    expect(QUERY_PROCESS).toBe(join(import.meta.dirname, '..', 'lib', 'run-query.cjs'));
  });
});

describe('provenance', () => {
  it('gives the commit of a git folder, marked when it has changes, and nothing outside git', () => {
    const folder = mkdtempSync(join(tmpdir(), 'git-'));
    expect(gitCommit(folder)).toBeNull();
    const git = (...args: string[]): string => spawnSync('git', [ '-C', folder, ...args ], { encoding: 'utf8' }).stdout.trim();
    git('init', '-q');
    writeFileSync(join(folder, 'a'), 'a');
    git('add', 'a');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a');
    const head = git('rev-parse', 'HEAD');
    expect(gitCommit(folder)).toBe(head);
    writeFileSync(join(folder, 'a'), 'b');
    expect(gitCommit(folder)).toBe(`${head}+uncommitted changes`);
  });

  it('digests a file, a folder by its relative paths and contents, and a shape index with its documents', () => {
    const folder = mkdtempSync(join(tmpdir(), 'digest-'));
    mkdirSync(join(folder, 'shapes', 'nested'), { recursive: true });
    writeFileSync(join(folder, 'shapes', 'nested', 'a.shexj'), 'a');
    writeFileSync(join(folder, 'shape-index.ttl'), 'index');
    writeFileSync(join(folder, 'fedup.nq'), 'index');
    const sha = (text: string): string => spawnSync('sha256sum', { input: text, encoding: 'utf8' }).stdout.split(' ')[0]!;
    expect(digest(join(folder, 'shape-index.ttl'))).toBe(sha('index'));
    expect(digest(join(folder, 'shapes'))).toBe(sha(`nested/a.shexj\0${sha('a')}\n`));
    expect(summaryDigests(join(folder, 'shape-index.ttl'))).toEqual({ summary: sha('index'), shapes: digest(join(folder, 'shapes')) });
    expect(summaryDigests(join(folder, 'fedup.nq'))).toEqual({ summary: sha('index') });
  });
});
