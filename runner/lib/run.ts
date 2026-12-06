/**
 * Runs the queries with the Comunica configurations, one Node process per (engine, query), so that no state is
 * shared between runs beyond what the process measures itself.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Result } from 'result-interface';
import { error, result } from 'result-interface';

const ACTOR = 'packages/actor-optimize-query-operation-result-aware-source-selection';
export const QUERY_PROCESS = join(dirname(fileURLToPath(import.meta.url)), 'run-query.cjs');

/**
 * The compared engines: stock Comunica, FedUP, SASS with its stages, and SASS without the ASK reach of its shape index,
 * all with the plan of FedUP; FedUP and SASS with the plan of FedX (`-fedx`). Every engine but stock sends the
 * query-time ASK queries of FedUP.
 */
export const ENGINE_NAMES = [
  'stock',
  'fedup',
  'fedup-fedx',
  'sass-s1',
  'sass-s12',
  'sass',
  'sass-noask',
  'sass-fedx',
] as const;
export type EngineName = typeof ENGINE_NAMES[number];

export interface Engine {
  readonly name: EngineName;
  readonly config: string;
  readonly summary?: string;
}

/** The summaries of an experiment. */
export interface Summaries {
  /** The FedUP summary (N-Quads). */
  readonly fedup?: string;
  /** The shape index with its ASK reach. */
  readonly shapeIndex?: string;
  /** The shape index without ASK reach. */
  readonly shapeIndexNoAsk?: string;
}

const SUMMARY_OPTION: Record<keyof Summaries, string> = {
  fedup: '--fedup-summary',
  shapeIndex: '--shape-index',
  shapeIndexNoAsk: '--shape-index-noask',
};

/** The engines of `names`, or an error naming the summary an engine lacks. */
export function engines(comunica: string, summaries: Summaries, names: readonly EngineName[]): Result<Engine[]> {
  const actor = join(comunica, ACTOR, 'config');
  const all: { name: EngineName; config: string; summary?: keyof Summaries }[] = [
    { name: 'stock', config: join(comunica, 'engines/config-query-sparql/config/config-default.json') },
    { name: 'fedup', config: join(actor, 'config-fedup.json'), summary: 'fedup' },
    { name: 'fedup-fedx', config: join(actor, 'config-fedup-fedx.json'), summary: 'fedup' },
    { name: 'sass-s1', config: join(actor, 'config-sass-s1.json'), summary: 'shapeIndex' },
    { name: 'sass-s12', config: join(actor, 'config-sass-s12.json'), summary: 'shapeIndex' },
    { name: 'sass', config: join(actor, 'config-sass.json'), summary: 'shapeIndex' },
    { name: 'sass-noask', config: join(actor, 'config-sass.json'), summary: 'shapeIndexNoAsk' },
    { name: 'sass-fedx', config: join(actor, 'config-sass-fedx.json'), summary: 'shapeIndex' },
  ];
  const selected: Engine[] = [];
  for (const engine of all.filter(candidate => names.includes(candidate.name))) {
    if (engine.summary === undefined) {
      selected.push({ name: engine.name, config: engine.config });
      continue;
    }
    const summary = summaries[engine.summary];
    if (summary === undefined) {
      return error(new Error(`the engine ${engine.name} needs ${SUMMARY_OPTION[engine.summary]}`));
    }
    selected.push({ name: engine.name, config: engine.config, summary });
  }
  return result(selected);
}

/** The settings of a query process. */
export interface RunSettings {
  readonly comunica: string;
  readonly endpoints: string;
  readonly repetitions: number;
  readonly timeoutSeconds: number;
  readonly trace: boolean;
  /** The query process, `run-query.cjs` by default. */
  readonly process?: string;
}

/** The output of a query process: its JSON, or the error or timeout of the process. */
export type QueryOutput = Readonly<Record<string, unknown>>;

/** Runs one query with one engine in its own Node process; it never rejects. */
export function runQuery(engine: Engine, query: string, settings: RunSettings): Promise<QueryOutput> {
  const command = [
    settings.process ?? QUERY_PROCESS,
    settings.comunica,
    engine.config,
    engine.summary ?? '-',
    query,
    settings.endpoints,
    String(settings.repetitions),
    ...settings.trace ? [ 'trace' ] : [],
  ];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, command, { stdio: [ 'ignore', 'pipe', 'pipe' ] });
    const stderr: Buffer[] = [];
    // What the process reported so far (see run-query.cjs): kept when it fails or is killed.
    let selection: Record<string, unknown> = {};
    let warmup: Record<string, unknown> | undefined;
    const runs: unknown[] = [];
    let ending: Record<string, unknown> | undefined;
    let invalid: string | undefined;
    let execution: string | number = 'warmup';
    let timedOut = false;
    let pending = '';
    // Every execution has its own timeout; the warmup's also covers creating the engine.
    let timer: NodeJS.Timeout | undefined;
    const arm = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, settings.timeoutSeconds * 1000);
    };
    arm();
    const read = (line: string): void => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        invalid ??= line;
        return;
      }
      if ('selection' in parsed) {
        selection = parsed;
      } else if ('start' in parsed) {
        execution = parsed.start as string | number;
        if (execution !== 'warmup') {
          arm();
        }
      } else if ('warmup' in parsed) {
        warmup = parsed.warmup as Record<string, unknown>;
      } else if ('run' in parsed) {
        runs.push(parsed.run);
      } else {
        ending = parsed;
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = (pending + chunk.toString('utf8')).split('\n');
      pending = lines.pop()!;
      for (const line of lines.filter(text => text.length > 0)) {
        read(line);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (pending.length > 0) {
        read(pending);
      }
      const done = ending?.done as Record<string, unknown> | undefined;
      if (done !== undefined && warmup !== undefined && !timedOut) {
        const { answers, ...rest } = warmup;
        resolve({ ...done, answers, warmup: rest, runs });
        return;
      }
      const partial: Record<string, unknown> = { ...selection };
      if (warmup !== undefined) {
        const { answers, ...rest } = warmup;
        Object.assign(partial, { answers, warmup: rest });
      }
      if (runs.length > 0) {
        partial.runs = runs;
      }
      if (timedOut) {
        resolve({ error: `timeout after ${settings.timeoutSeconds} s`, timedOutExecution: execution, ...partial });
      } else if (ending?.error !== undefined) {
        resolve({ ...partial, ...ending });
      } else if (invalid !== undefined) {
        resolve({ error: `invalid output (exit ${code}): ${invalid.slice(0, 2000)}`, ...partial });
      } else {
        resolve({ error: `no output (exit ${code}): ${Buffer.concat(stderr).toString('utf8').slice(-2000)}`, ...partial });
      }
    });
  });
}

/** What the command run before a query did: its exit code (null when killed by a signal) and its time. */
export interface BeforeEach {
  readonly command: string;
  readonly exit: number | null;
  readonly time: number;
}

/**
 * Runs `command` in a shell before a query with an engine, and waits for it: the previous query may have left the
 * endpoints evaluating its requests, or overloaded, so the command makes them ready again (restarts them and checks
 * that they answer). Its output goes to the output of fedbench. It never rejects.
 */
export function beforeEach(command: string): Promise<BeforeEach> {
  const start = performance.now();
  return new Promise((resolve) => {
    spawn(command, { shell: true, stdio: [ 'ignore', 'inherit', 'inherit' ]})
      .on('close', code => resolve({ command, exit: code, time: performance.now() - start }));
  });
}

/** The commit of a git folder, marked when it has uncommitted changes, or null outside git. */
export function gitCommit(folder: string): string | null {
  const head = spawnSync('git', [ '-C', folder, 'rev-parse', 'HEAD' ], { encoding: 'utf8' });
  if (head.status !== 0) {
    return null;
  }
  const status = spawnSync('git', [ '-C', folder, 'status', '--porcelain' ], { encoding: 'utf8' });
  return `${head.stdout.trim()}${status.stdout.trim() === '' ? '' : '+uncommitted changes'}`;
}

/** The SHA-256 of a file, or of a folder: of its files' relative paths and digests, in order. */
export function digest(path: string): string {
  if (!statSync(path).isDirectory()) {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  const files = readdirSync(path, { recursive: true, encoding: 'utf8' })
    .filter(file => !statSync(join(path, file)).isDirectory())
    .sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(`${relative(path, join(path, file)).split('\\').join('/')}\0${digest(join(path, file))}\n`);
  }
  return hash.digest('hex');
}

/** The digests of a summary; for a shape index, also of the shape and target documents next to it. */
export function summaryDigests(summary: string): Record<string, string> {
  const digests: Record<string, string> = { summary: digest(summary) };
  if (summary.endsWith('.ttl')) {
    for (const folder of [ 'shapes', 'targets' ]) {
      const documents = join(dirname(summary), folder);
      if (existsSync(documents)) {
        digests[folder] = digest(documents);
      }
    }
  }
  return digests;
}
