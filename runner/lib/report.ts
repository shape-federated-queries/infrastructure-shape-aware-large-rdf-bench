/**
 * The report of the runs, in JSON: the answers of every engine checked against the expected answers, and the
 * measures and the source selection of the runs.
 *
 * The results folder holds experiments, the folders with a `run.json` (`fedbench run --out`), each with one folder
 * per engine holding `<query>.json`. Stock Comunica is the reference of the queries without expected answers: the
 * `stock` engine of the experiment, or of the experiment named `reference` when it was run once for all.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Answer, Expected } from './answers.ts';
import { compare, expectedCount, hasLimit, loadExpected, sameBag } from './answers.ts';

export const REFERENCE_EXPERIMENT = 'reference';

/** How the answers of a query were checked. */
export type Reference = 'official' | 'ground-truth' | 'stock' | 'stock-count';

export interface QueryRow {
  readonly query: string;
  readonly status: 'ok' | 'timeout' | 'error' | 'not run';
  readonly error: string | null;
  readonly results: number | null;
  /** The number of expected answers, or of stock answers for a stock reference. */
  readonly expected: number | null;
  readonly reference: Reference | null;
  readonly correct: boolean | null;
  readonly missing: number | null;
  readonly extra: number | null;
  readonly sameBagAsStock: boolean | null;
  /** Whether every source contributing to an answer through a pattern is selected for it (ground truth only). */
  readonly soundSelection: boolean | null;
  readonly missingSources: readonly string[];
  /** The median execution time of the measured runs, in milliseconds (as every time of the report). */
  readonly executionTime: number | null;
  /** The median time to the first answer of the measured runs. */
  readonly firstAnswerTime: number | null;
  /** The median number of HTTP requests of the measured runs. */
  readonly requests: number | null;
  /** The HTTP requests per endpoint of the first measured run. */
  readonly requestsPerEndpoint: Readonly<Record<string, number>> | null;
  /** The median planning time (the source selection) of the measured runs. */
  readonly planningTime: number | null;
  /** The time of loading the summary, in the warmup (for a shape index, building the LCGs). */
  readonly summaryLoadTime: number | null;
  /** The execution time of the warmup, which loads the summary and is not measured. */
  readonly warmupTime: number | null;
  /** The peak memory of the query process, in bytes; for a failed run, at the end of its source selection. */
  readonly peakMemory: number | null;
  /** Every measured run, in order. */
  readonly runs: readonly RunMeasure[];
  readonly assignments: number | null;
  readonly patternSources: number | null;
  readonly askQueries: number | null;
  /** The counters of the stages of the source selection. */
  readonly stages: Readonly<Record<string, unknown>>;
  /** What each stage pruned, when the runs were traced. */
  readonly pruning: PruningTrace | null;
}

/** The measures of one measured run. */
export interface RunMeasure {
  readonly executionTime: number;
  readonly firstAnswerTime: number | null;
  /** The time of every answer, from the start of the run, in order. */
  readonly answerTimes: readonly number[];
  readonly requests: number;
  readonly planningTime: number | null;
  /** Whether the run gave the same multiset of answers as the warmup (by digest), or null without digests. */
  readonly sameAnswersAsWarmup: boolean | null;
}

interface PruningStage {
  readonly stage: string;
  readonly pairsIn: number;
  readonly pairsOut: number;
  readonly removedPairs: readonly string[];
  readonly causes: Readonly<Record<string, number>>;
}

interface PruningTrace {
  readonly patterns: readonly string[];
  readonly exhaustivePairs: number;
  readonly stages: readonly PruningStage[];
}

interface Statistics {
  readonly planningTime?: number;
  readonly summaryLoadTime?: number;
  readonly assignments?: number;
  readonly patternSources?: number;
  readonly askQueries?: number;
  readonly selectedSources?: Readonly<Record<string, readonly string[]>>;
  readonly pruning?: PruningTrace;
  readonly [key: string]: unknown;
}

interface Measured {
  readonly executionTime: number;
  readonly firstAnswerTime: number | null;
  readonly answerTimes: readonly number[];
  readonly answersDigest?: string;
  readonly requests: Readonly<Record<string, number>>;
  readonly statistics: Statistics | null;
}

/** The output of a query process that succeeded. */
interface Output {
  readonly peakMemory: number;
  readonly answers: readonly Answer[];
  readonly warmup: Measured;
  readonly runs: readonly Measured[];
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [ ...values ].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function geometricMean(values: readonly number[]): number | null {
  const positive = values.filter(value => value > 0);
  return positive.length === 0 ?
    null :
    Math.exp(positive.reduce((sum, value) => sum + Math.log(value), 0) / positive.length);
}

/** The order of the LargeRDFBench queries: simple, complex, large, then the edge cases. */
export function compareQueries(left: string, right: string): number {
  const family = (name: string): number => ({ S: 0, C: 1, B: 2, E: 3 })[name[0]!] ?? 9;
  const number = (name: string): number => /^\d+$/u.test(name.slice(1)) ? Number(name.slice(1)) : 0;
  return family(left) - family(right) || number(left) - number(right) || (left < right ? -1 : left > right ? 1 : 0);
}

/** Whether every relevant source of a pattern is selected for it, and the missing (pattern, source) pairs. */
export function checkSelection(
  selected: Readonly<Record<string, readonly string[]>> | undefined,
  relevant: Readonly<Record<string, readonly string[]>>,
): { sound: boolean | null; missing: string[] } {
  if (selected === undefined) {
    return { sound: null, missing: [] };
  }
  const unmatched = Object.keys(relevant).filter(pattern => selected[pattern] === undefined);
  if (unmatched.length > 0) {
    return { sound: null, missing: unmatched.map(pattern => `unmatched pattern ${pattern}`) };
  }
  const missing = Object.entries(relevant).flatMap(([ pattern, sources ]) => sources
    .filter(source => !selected[pattern]!.includes(source))
    .map(source => `${pattern} -> ${source}`));
  return { sound: missing.length === 0, missing };
}

function load(path: string): Readonly<Record<string, unknown>> | undefined {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> : undefined;
}

function succeeded(output: Readonly<Record<string, unknown>> | undefined): output is Output & Record<string, unknown> {
  return output !== undefined && output.error === undefined && Array.isArray(output.answers);
}

const STAGE_PREFIXES = [ 's1', 's2', 's3', 'summary', 'ask' ];

/**
 * The fields of a row that come from the statistics of a source selection, with the soundness of the selection
 * when the ground truth has the relevant sources.
 */
function selectionFields(statistics: Statistics, expected: Expected | undefined): Pick<QueryRow, 'soundSelection' |
  'missingSources' | 'summaryLoadTime' | 'assignments' | 'patternSources' | 'askQueries' | 'stages' |
  'pruning'> {
  const relevant = expected?.kind === 'ground-truth' ? expected.truth.relevant_sources : undefined;
  const selection = relevant === undefined ?
      { sound: null, missing: [] } :
    checkSelection(statistics.selectedSources, relevant);
  return {
    soundSelection: selection.sound,
    missingSources: selection.missing,
    summaryLoadTime: statistics.summaryLoadTime ?? null,
    assignments: statistics.assignments ?? null,
    patternSources: statistics.patternSources ?? null,
    askQueries: statistics.askQueries ?? null,
    stages: Object.fromEntries(Object.keys(statistics).sort()
      .filter(key => key !== 'summaryLoadTime' && STAGE_PREFIXES.some(prefix => key.startsWith(prefix)))
      .map(key => [ key, statistics[key] ])),
    pruning: statistics.pruning ?? null,
  };
}

/**
 * The measures of measured runs, their answers compared with those of the warmup; not for a query with a LIMIT,
 * whose runs may return different answers among the same complete set.
 */
function measuresOf(runs: readonly Measured[], warmup: Measured | undefined, limited: boolean): RunMeasure[] {
  return runs.map(run => ({
    executionTime: run.executionTime,
    firstAnswerTime: run.firstAnswerTime,
    answerTimes: run.answerTimes,
    requests: Object.values(run.requests).reduce((sum, count) => sum + count, 0),
    planningTime: run.statistics?.planningTime ?? null,
    sameAnswersAsWarmup: limited || run.answersDigest === undefined || warmup?.answersDigest === undefined ?
      null :
      run.answersDigest === warmup.answersDigest,
  }));
}

/**
 * The row of one query of one engine. A query that failed (an execution exceeding the timeout, which skips the
 * remaining ones, or a crash) keeps what its process reported before failing, as raw data: the fields of its
 * source selection, its peak memory, the time of its warmup and its completed measured runs. It has no medians
 * and no check.
 */
export function queryRow(
  query: string,
  queryText: string,
  output: Readonly<Record<string, unknown>> | undefined,
  expected: Expected | undefined,
  stock: readonly Answer[] | undefined,
): QueryRow {
  const empty = {
    results: null, expected: null, reference: null, correct: null, missing: null, extra: null, sameBagAsStock: null,
    soundSelection: null, missingSources: [], executionTime: null, firstAnswerTime: null, requests: null,
    requestsPerEndpoint: null, planningTime: null, summaryLoadTime: null,
    warmupTime: null, peakMemory: null, runs: [], assignments: null,
    patternSources: null, askQueries: null, stages: {}, pruning: null,
  };
  if (!succeeded(output)) {
    const message = output === undefined ? null : String(output.error);
    const status = output === undefined ? 'not run' : message!.startsWith('timeout') ? 'timeout' : 'error';
    const selection = output?.selection as Statistics | undefined;
    const warmup = output?.warmup as Measured | undefined;
    return {
      query,
      status,
      error: message === null ? null : message.slice(0, 2000),
      ...empty,
      ...selection === undefined ? {} : selectionFields(selection, expected),
      peakMemory: typeof output?.peakMemory === 'number' ? output.peakMemory : null,
      warmupTime: warmup?.executionTime ?? null,
      runs: measuresOf((output?.runs ?? []) as Measured[], warmup, hasLimit(queryText)),
    };
  }
  const { answers, runs, warmup } = output;
  const statistics = warmup.statistics ?? {};
  let check: Pick<QueryRow, 'expected' | 'reference' | 'correct' | 'missing' | 'extra'> =
    { expected: null, reference: null, correct: null, missing: null, extra: null };
  if (expected !== undefined) {
    check = { expected: expectedCount(expected), reference: expected.kind, ...compare(answers, expected) };
  } else if (stock !== undefined) {
    // With a LIMIT, stock and the engine may return different answers among the same complete set.
    check = hasLimit(queryText) ?
        { expected: stock.length, reference: 'stock-count', correct: answers.length === stock.length, missing: null, extra: null } :
        { expected: stock.length, reference: 'stock', correct: sameBag(answers, stock), missing: null, extra: null };
  }
  const limited = hasLimit(queryText);
  const measures = measuresOf(runs, warmup, limited);
  return {
    query,
    status: 'ok',
    error: null,
    results: answers.length,
    ...check,
    sameBagAsStock: stock === undefined || limited ? null : sameBag(answers, stock),
    executionTime: median(measures.map(run => run.executionTime)),
    firstAnswerTime: median(measures.flatMap(run => run.firstAnswerTime === null ? [] : [ run.firstAnswerTime ])),
    requests: median(measures.map(run => run.requests)),
    requestsPerEndpoint: runs[0]?.requests ?? null,
    planningTime: median(measures.flatMap(run => run.planningTime === null ? [] : [ run.planningTime ])),
    ...selectionFields(statistics, expected),
    warmupTime: warmup.executionTime,
    peakMemory: output.peakMemory,
    runs: measures,
  };
}

/** The experiments of a results folder: the folders holding a `run.json`, by path relative to it. */
export function experiments(results: string): string[] {
  const found: string[] = [];
  const walk = (folder: string): void => {
    if (existsSync(join(folder, 'run.json'))) {
      found.push(relative(results, folder).split('\\').join('/') || '.');
    }
    for (const entry of readdirSync(folder).sort()) {
      if (statSync(join(folder, entry)).isDirectory()) {
        walk(join(folder, entry));
      }
    }
  };
  walk(results);
  return found;
}

export interface EngineSummary {
  readonly experiment: string;
  readonly engine: string;
  readonly queries: number;
  readonly ok: number;
  readonly timeouts: number;
  readonly errors: number;
  readonly correct: number;
  readonly incorrect: number;
  readonly unchecked: number;
  readonly sameBagAsStock: number;
  readonly differentBagFromStock: number;
  /** The measured runs whose answers differ from those of the warmup of their query. */
  readonly runsWithDifferentAnswers: number;
  readonly unsoundSelections: number;
  /** The queries every engine of the experiment completed, over which the totals and means are taken. */
  readonly commonQueries: number;
  readonly requestsTotal: number;
  readonly executionTimeGeometricMean: number | null;
  readonly planningTimeGeometricMean: number | null;
  /** The median time of loading the summary, over the queries (every query process loads it once). */
  readonly summaryLoadTimeMedian: number | null;
  readonly patternSourcesTotal: number;
  /** The pairs each stage removed over all queries, in total and by cause. */
  readonly pruning: Readonly<Record<string, { removedPairs: number; causes: Record<string, number> }>>;
}

export function summarize(experiment: string, engine: string, rows: readonly QueryRow[], common: ReadonlySet<string>):
EngineSummary {
  const shared = rows.filter(row => common.has(row.query));
  const pruning: Record<string, { removedPairs: number; causes: Record<string, number> }> = {};
  for (const stage of rows.flatMap(row => row.pruning?.stages ?? [])) {
    const total = pruning[stage.stage] ?? { removedPairs: 0, causes: {}};
    total.removedPairs += stage.removedPairs.length;
    for (const [ cause, count ] of Object.entries(stage.causes)) {
      total.causes[cause] = (total.causes[cause] ?? 0) + count;
    }
    pruning[stage.stage] = total;
  }
  return {
    experiment,
    engine,
    queries: rows.length,
    ok: rows.filter(row => row.status === 'ok').length,
    timeouts: rows.filter(row => row.status === 'timeout').length,
    errors: rows.filter(row => row.status === 'error').length,
    correct: rows.filter(row => row.correct === true).length,
    incorrect: rows.filter(row => row.correct === false).length,
    unchecked: rows.filter(row => row.status === 'ok' && row.correct === null).length,
    sameBagAsStock: rows.filter(row => row.sameBagAsStock === true).length,
    differentBagFromStock: rows.filter(row => row.sameBagAsStock === false).length,
    runsWithDifferentAnswers: rows.reduce((sum, row) => sum + row.runs.filter(run => run.sameAnswersAsWarmup === false).length, 0),
    unsoundSelections: rows.filter(row => row.soundSelection === false).length,
    commonQueries: shared.length,
    requestsTotal: shared.reduce((sum, row) => sum + (row.requests ?? 0), 0),
    executionTimeGeometricMean: geometricMean(shared.map(row => row.executionTime ?? 0)),
    planningTimeGeometricMean: geometricMean(shared.map(row => row.planningTime ?? 0)),
    summaryLoadTimeMedian: median(rows.flatMap(row => row.summaryLoadTime === null ? [] : [ row.summaryLoadTime ])),
    patternSourcesTotal: shared.reduce((sum, row) => sum + (row.patternSources ?? 0), 0),
    pruning,
  };
}

/** The (pattern, source) pairs that the ASK reach pruned in the first stage: those of SASS without it, minus
 * those of SASS with it. */
export interface AskReachPruning {
  readonly experiment: string;
  readonly queries: readonly { query: string; prunedPairs: number }[];
  readonly prunedPairsTotal: number;
}

function firstStagePairs(row: QueryRow | undefined): number | undefined {
  return row?.pruning?.stages.find(stage => stage.stage === 's1')?.pairsOut;
}

export function askReachPruning(experiment: string, sass: readonly QueryRow[], noAsk: readonly QueryRow[]): AskReachPruning {
  const queries = sass.flatMap((row) => {
    const [ withReach, without ] = [ firstStagePairs(row), firstStagePairs(noAsk.find(other => other.query === row.query)) ];
    return withReach === undefined || without === undefined ? [] : [{ query: row.query, prunedPairs: without - withReach }];
  });
  return { experiment, queries, prunedPairsTotal: queries.reduce((sum, entry) => sum + entry.prunedPairs, 0) };
}

export interface Report {
  readonly meta: {
    readonly generated: string;
    readonly results: string;
    readonly queries: string;
    readonly expected: string;
    readonly runs: Readonly<Record<string, unknown>>;
  };
  readonly experiments: readonly { experiment: string; engine: string; queries: readonly QueryRow[] }[];
  readonly summary: readonly EngineSummary[];
  readonly askReach: readonly AskReachPruning[];
}

/** The report of the runs of `results`, over the queries of `queries`, with the expected answers of `expected`. */
export function buildReport(results: string, queries: string, expected: string, now: () => Date = () => new Date()): Report {
  const names = readdirSync(queries).filter(file => file.endsWith('.sparql')).map(file => file.slice(0, -7))
    .sort(compareQueries);
  const texts = new Map(names.map(name => [ name, readFileSync(join(queries, `${name}.sparql`), 'utf8') ]));
  const expectations = new Map(names.map(name => [ name, loadExpected(expected, name) ]));
  const runs: Record<string, unknown> = {};
  const report: Report['experiments'][number][] = [];
  const summary: EngineSummary[] = [];
  const askReach: AskReachPruning[] = [];
  for (const experiment of experiments(results)) {
    const folder = join(results, experiment);
    const run = load(join(folder, 'run.json'))!;
    runs[experiment] = run;
    const engineNames = (run.engines as { name: string }[]).map(engine => engine.name);
    const stockFolder = engineNames.includes('stock') ?
      join(folder, 'stock') :
      join(results, REFERENCE_EXPERIMENT, 'stock');
    const stock = new Map(names.map((name) => {
      const output = load(join(stockFolder, `${name}.json`));
      return [ name, succeeded(output) ? output.answers : undefined ];
    }));
    const rows = new Map(engineNames.map(engine => [ engine, names.map(name => queryRow(
      name,
      texts.get(name)!,
      load(join(folder, engine, `${name}.json`)),
      expectations.get(name),
      engine === 'stock' ? undefined : stock.get(name),
    )) ]));
    const common = new Set(names.filter(name => [ ...rows.values() ]
      .every(engineRows => engineRows.find(row => row.query === name)!.status === 'ok')));
    for (const [ engine, engineRows ] of rows) {
      report.push({ experiment, engine, queries: engineRows });
      summary.push(summarize(experiment, engine, engineRows, common));
    }
    if (rows.has('sass') && rows.has('sass-noask')) {
      askReach.push(askReachPruning(experiment, rows.get('sass')!, rows.get('sass-noask')!));
    }
  }
  return {
    meta: { generated: now().toISOString(), results, queries, expected, runs },
    experiments: report,
    summary,
    askReach,
  };
}
