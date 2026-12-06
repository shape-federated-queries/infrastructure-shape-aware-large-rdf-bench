#!/usr/bin/env node
/**
 * Command line of fedbench.
 *
 *   fedbench run --comunica <folder> --endpoints <endpoints.json> --queries <folder> --out <folder>
 *       [--engines stock,fedup,...] [--fedup-summary <nq>] [--shape-index <ttl|lcg>] [--shape-index-noask <ttl|lcg>]
 *       [--only S1,C2,...] [--repetitions 5] [--timeout 1200] [--trace] [--before-each <command>]
 *     runs every query with every engine; writes <out>/<engine>/<query>.json and <out>/run.json; before each query with
 *     an engine, runs <command>, and records the query as failed without running it when the command fails
 *   fedbench report --results <folder> --queries <folder> --expected <folder> --out <report.json>
 *     checks the answers and writes the report
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isError } from 'result-interface';
import { buildReport, compareQueries } from './report.ts';
import type { EngineName, RunSettings } from './run.ts';
import { beforeEach, ENGINE_NAMES, engines, gitCommit, runQuery, summaryDigests } from './run.ts';

const USAGE = `usage:
  fedbench run --comunica <folder> --endpoints <endpoints.json> --queries <folder> --out <folder>
      [--engines ${ENGINE_NAMES.join(',')}] [--fedup-summary <nq>] [--shape-index <ttl|lcg>] [--shape-index-noask <ttl|lcg>]
      [--only <query>,...] [--repetitions 5] [--timeout 1200] [--trace] [--before-each <command>]
  fedbench report --results <folder> --queries <folder> --expected <folder> --out <report.json>
`;

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Runs the command; the exit code is 0 on success, 2 on a usage error. */
export async function main(argv: readonly string[], log: (line: string) => void = line => process.stdout.write(`${line}\n`)):
Promise<number> {
  const [ command, ...rest ] = argv;
  const { values } = parseArgs({
    args: [ ...rest ],
    options: {
      'comunica': { type: 'string' },
      'endpoints': { type: 'string' },
      'queries': { type: 'string' },
      'out': { type: 'string' },
      'engines': { type: 'string' },
      'fedup-summary': { type: 'string' },
      'shape-index': { type: 'string' },
      'shape-index-noask': { type: 'string' },
      'only': { type: 'string' },
      'repetitions': { type: 'string', default: '5' },
      'timeout': { type: 'string', default: '1200' },
      'trace': { type: 'boolean', default: false },
      'before-each': { type: 'string' },
      'results': { type: 'string' },
      'expected': { type: 'string' },
    },
  });
  if (command === 'run' && values.comunica !== undefined && values.endpoints !== undefined &&
    values.queries !== undefined && values.out !== undefined) {
    const names = (values.engines?.split(',') ?? [ ...ENGINE_NAMES ]) as EngineName[];
    const unknown = names.filter(name => !(ENGINE_NAMES as readonly string[]).includes(name));
    if (unknown.length > 0) {
      log(`unknown engines ${unknown.join(', ')}`);
      return 2;
    }
    const resolved = (path: string | undefined): string | undefined => path === undefined ? undefined : resolve(path);
    const comunica = resolve(values.comunica);
    const selected = engines(comunica, {
      fedup: resolved(values['fedup-summary']),
      shapeIndex: resolved(values['shape-index']),
      shapeIndexNoAsk: resolved(values['shape-index-noask']),
    }, names);
    if (isError(selected)) {
      log(selected.error.message);
      return 2;
    }
    const only = values.only?.split(',');
    const queries = readdirSync(values.queries).filter(file => file.endsWith('.sparql')).map(file => file.slice(0, -7))
      .filter(name => only === undefined || only.includes(name))
      .sort(compareQueries);
    const settings: RunSettings = {
      comunica,
      endpoints: resolve(values.endpoints),
      repetitions: Number(values.repetitions),
      timeoutSeconds: Number(values.timeout),
      trace: values.trace,
    };
    writeJson(join(values.out, 'run.json'), {
      started: new Date().toISOString(),
      comunica: gitCommit(comunica),
      'shex-to-summary': gitCommit(join(comunica, 'external', 'shex-to-summary')),
      fedbench: gitCommit(import.meta.dirname),
      node: process.version,
      endpoints: JSON.parse(readFileSync(settings.endpoints, 'utf8')) as unknown,
      queries: resolve(values.queries),
      repetitions: settings.repetitions,
      timeoutSeconds: settings.timeoutSeconds,
      trace: settings.trace,
      beforeEach: values['before-each'] ?? null,
      engines: selected.value.map(engine => ({
        name: engine.name,
        config: engine.config,
        summary: engine.summary ?? null,
        digests: engine.summary === undefined ? null : summaryDigests(engine.summary),
      })),
    });
    for (const engine of selected.value) {
      for (const query of queries) {
        const path = join(values.out, engine.name, `${query}.json`);
        const before = values['before-each'] === undefined ? undefined : await beforeEach(values['before-each']);
        if (before !== undefined && before.exit !== 0) {
          const error = `before each failed: exit ${before.exit}`;
          writeJson(path, { error, beforeEach: before });
          log(`${engine.name} ${query}: ${error}`);
          continue;
        }
        const output = await runQuery(engine, resolve(values.queries, `${query}.sparql`), settings);
        const status = output.error === undefined ?
          `${(output.answers as unknown[]).length} answers` :
          (output.error as string).slice(0, 200);
        log(`${engine.name} ${query}: ${status}`);
        writeJson(path, before === undefined ? output : { ...output, beforeEach: before });
      }
    }
    return 0;
  }
  if (command === 'report' && values.results !== undefined && values.queries !== undefined &&
    values.expected !== undefined && values.out !== undefined) {
    const report = buildReport(values.results, values.queries, values.expected);
    writeJson(values.out, report);
    for (const entry of report.summary) {
      log(`${entry.experiment} ${entry.engine}: ${entry.correct} correct, ${entry.incorrect} incorrect, ` +
        `${entry.unchecked} unchecked, ${entry.timeouts} timeouts, ${entry.errors} errors`);
    }
    return 0;
  }
  log(USAGE);
  return 2;
}

// The process entry point, run by the command-line test in a child process, where coverage is not measured.
/* v8 ignore start */
if (import.meta.main) {
  main(process.argv.slice(2)).then(code => process.exit(code), (cause: unknown) => {
    process.stderr.write(`${String(cause)}\n`);
    process.exit(1);
  });
}
/* v8 ignore stop */
