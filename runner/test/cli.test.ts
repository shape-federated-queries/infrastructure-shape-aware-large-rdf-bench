import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv } from 'ajv';
import { describe, expect, it, vi } from 'vitest';
import { main } from '../lib/cli.ts';
import type { Report } from '../lib/report.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const COMUNICA = join(FIXTURES, 'comunica');
const QUERIES = join(FIXTURES, 'queries');
const XSD = 'http://www.w3.org/2001/XMLSchema#';

/** Runs the command line, collecting what it prints. */
async function cli(...args: string[]): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await main(args, line => lines.push(line));
  return { code, lines };
}

describe('fedbench run and report', () => {
  it('runs a matrix of experiments and reports it, valid against the schema', async() => {
    const root = mkdtempSync(join(tmpdir(), 'fedbench-'));
    const index = join(root, 'index');
    mkdirSync(join(index, 'shapes'), { recursive: true });
    writeFileSync(join(index, 'shapes', 'a.shexj'), '{}');
    writeFileSync(join(index, 'shape-index.ttl'), 'without reach');
    writeFileSync(join(index, 'shape-index-reach.ttl'), 'with reach');
    const expected = join(root, 'expected');
    mkdirSync(expected);
    writeFileSync(join(expected, 'S1.srj'), JSON.stringify({ head: { vars: [ 'x', 'n' ] }, results: { bindings: [
      { x: { type: 'uri', value: 'http://a' }, n: { type: 'literal', value: '1', datatype: `${XSD}integer` } },
      { x: { type: 'bnode', value: 'b' }, n: { type: 'literal', value: 'chat', 'xml:lang': 'fr' } },
      { x: { type: 'uri', value: 'http://b' }, n: { type: 'literal', value: 'say "hi"' } },
    ]}}));
    const common = [ '--comunica', COMUNICA, '--endpoints', join(FIXTURES, 'endpoints.json'), '--queries', QUERIES,
      '--repetitions', '1' ];
    const reference = await cli('run', ...common, '--out', join(root, 'results', 'reference'), '--engines', 'stock');
    expect(reference).toEqual({ code: 0, lines: [
      'stock S1: 3 answers',
      'stock S2: 3 answers',
      'stock C1: 0 answers',
      expect.stringMatching(/^stock B1: Error: boom\n/u) as string,
    ]});
    const experiment = join(root, 'results', 'authority', 'iri_regex');
    const sass = await cli('run', ...common, '--out', experiment, '--engines', 'sass,sass-noask', '--only', 'S1,S2,C1',
      '--shape-index', join(index, 'shape-index-reach.ttl'), '--shape-index-noask', join(index, 'shape-index.ttl'), '--trace');
    expect(sass.code).toBe(0);
    expect(sass.lines.map(line => line.split('\n')[0])).toEqual([
      'sass S1: 3 answers',
      'sass S2: Error: fallback to the exhaustive assignment: no summary',
      'sass C1: 0 answers',
      'sass-noask S1: 3 answers',
      'sass-noask S2: Error: fallback to the exhaustive assignment: no summary',
      'sass-noask C1: 0 answers',
    ]);
    const run = JSON.parse(readFileSync(join(experiment, 'run.json'), 'utf8')) as Record<string, unknown>;
    expect(run).toEqual({
      started: expect.any(String) as string,
      comunica: expect.any(String) as string,
      // The fake Comunica has no shex-to-summary submodule.
      'shex-to-summary': null,
      fedbench: expect.any(String) as string,
      node: process.version,
      endpoints: [ 'data:' ],
      queries: QUERIES,
      repetitions: 1,
      timeoutSeconds: 1200,
      trace: true,
      afterTimeout: null,
      engines: [ 'sass', 'sass-noask' ].map(name => ({
        name,
        config: join(COMUNICA, 'packages/actor-optimize-query-operation-result-aware-source-selection/config/config-sass.json'),
        summary: join(index, name === 'sass' ? 'shape-index-reach.ttl' : 'shape-index.ttl'),
        digests: {
          summary: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
          shapes: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
        },
      })),
    });

    const out = join(root, 'report.json');
    const report = await cli('report', '--results', join(root, 'results'), '--queries', QUERIES, '--expected', expected,
      '--out', out);
    expect(report).toEqual({ code: 0, lines: [
      // B1 was not run for SASS (--only), which is neither an error nor a timeout.
      'authority/iri_regex sass: 2 correct, 0 incorrect, 0 unchecked, 0 timeouts, 1 errors',
      'authority/iri_regex sass-noask: 2 correct, 0 incorrect, 0 unchecked, 0 timeouts, 1 errors',
      'reference stock: 1 correct, 0 incorrect, 2 unchecked, 0 timeouts, 1 errors',
    ]});
    const written = JSON.parse(readFileSync(out, 'utf8')) as Report;
    const schema = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'schema', 'report.schema.json'), 'utf8')) as object;
    const validate = new Ajv({ allErrors: true, validateFormats: false }).compile(schema);
    expect(validate(written) ? [] : validate.errors).toEqual([]);
    expect(written.meta.runs['authority/iri_regex']).toEqual(run);
    expect(written.experiments.map(entry => [ entry.experiment, entry.engine, entry.queries.map(row =>
      [ row.query, row.status, row.reference, row.correct, row.sameBagAsStock ]) ])).toEqual([
      [ 'authority/iri_regex', 'sass', [
        [ 'S1', 'ok', 'official', true, true ],
        [ 'S2', 'error', null, null, null ],
        [ 'C1', 'ok', 'stock-count', true, null ],
        [ 'B1', 'not run', null, null, null ],
      ]],
      [ 'authority/iri_regex', 'sass-noask', [
        [ 'S1', 'ok', 'official', true, true ],
        [ 'S2', 'error', null, null, null ],
        [ 'C1', 'ok', 'stock-count', true, null ],
        [ 'B1', 'not run', null, null, null ],
      ]],
      [ 'reference', 'stock', [
        [ 'S1', 'ok', 'official', true, null ],
        [ 'S2', 'ok', null, null, null ],
        [ 'C1', 'ok', null, null, null ],
        [ 'B1', 'error', null, null, null ],
      ]],
    ]);
    expect(written.summary.map(entry => [ entry.experiment, entry.engine, entry.commonQueries, entry.requestsTotal,
      entry.patternSourcesTotal ])).toEqual([
      [ 'authority/iri_regex', 'sass', 2, 2, 4 ],
      [ 'authority/iri_regex', 'sass-noask', 2, 2, 4 ],
      [ 'reference', 'stock', 3, 3, 4 ],
    ]);
    expect(written.askReach).toEqual([{ experiment: 'authority/iri_regex', queries: [], prunedPairsTotal: 0 }]);
  }, 60_000);

  it.each([
    [ [] ],
    [ [ 'run', '--comunica', 'c' ] ],
    [ [ 'report', '--results', 'r' ] ],
  ])('prints the usage for %o', async(args) => {
    const { code, lines } = await cli(...args);
    expect(code).toBe(2);
    expect(lines[0]!.split('\n')[0]).toBe('usage:');
  });

  it('rejects an unknown engine, and an engine without its summary', async() => {
    const common = [ 'run', '--comunica', COMUNICA, '--endpoints', 'e.json', '--queries', QUERIES, '--out', 'o' ];
    expect(await cli(...common, '--engines', 'stock,fast')).toEqual({ code: 2, lines: [ 'unknown engines fast' ] });
    // Without --engines, every engine runs, and FedUP needs its summary first.
    expect(await cli(...common)).toEqual({ code: 2, lines: [ 'the engine fedup needs --fedup-summary' ] });
  });

  it('prints to the standard output by default, and records no commit outside git', async() => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const out = mkdtempSync(join(tmpdir(), 'fedbench-'));
    const comunica = join(out, 'comunica');
    cpSync(COMUNICA, comunica, { recursive: true });
    expect(await main([ 'run', '--comunica', comunica, '--endpoints', join(FIXTURES, 'endpoints.json'), '--queries', QUERIES,
      '--out', join(out, 'results'), '--engines', 'stock', '--only', 'C1', '--repetitions', '0' ])).toBe(0);
    const calls = [ ...write.mock.calls ];
    write.mockRestore();
    expect(calls).toEqual([ [ 'stock C1: 0 answers\n' ] ]);
    expect((JSON.parse(readFileSync(join(out, 'results', 'run.json'), 'utf8')) as { comunica: unknown }).comunica).toBeNull();
  });

  describe('after a query that timed out', () => {
    /** A run of S1, which never ends, then C1, with a timeout of 0.5 s and the given options. */
    async function timedOut(...options: string[]): Promise<{ code: number; lines: string[]; out: string }> {
      const root = mkdtempSync(join(tmpdir(), 'fedbench-'));
      const queries = join(root, 'queries');
      mkdirSync(queries);
      writeFileSync(join(queries, 'S1.sparql'), 'SELECT * WHERE { ?x ?p ?n } # HANG');
      writeFileSync(join(queries, 'C1.sparql'), readFileSync(join(QUERIES, 'S1.sparql'), 'utf8'));
      const out = join(root, 'results');
      const { code, lines } = await cli('run', '--comunica', COMUNICA, '--endpoints', join(FIXTURES, 'endpoints.json'),
        '--queries', queries, '--out', out, '--engines', 'stock', '--repetitions', '0', '--timeout', '0.5', ...options);
      return { code, lines, out };
    }
    const read = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

    it('runs the command, records it, and goes on with the next query', async() => {
      const marker = join(mkdtempSync(join(tmpdir(), 'fedbench-')), 'marker');
      const command = `printf restarted > '${marker}'`;
      const { code, lines, out } = await timedOut('--after-timeout', command);
      expect({ code, lines }).toEqual({ code: 0, lines: [
        'stock S1: timeout after 0.5 s',
        expect.stringMatching(/^after timeout: exit 0 in \d+\.\d s$/u) as string,
        'stock C1: 3 answers',
      ]});
      expect(readFileSync(marker, 'utf8')).toBe('restarted');
      expect(read(join(out, 'stock', 'S1.json'))).toEqual({
        error: 'timeout after 0.5 s',
        timedOutExecution: 'warmup',
        // The query hangs before its source selection, so the process reported nothing.
        afterTimeout: { command, exit: 0, time: expect.any(Number) as number },
      });
      expect(read(join(out, 'stock', 'C1.json')).afterTimeout).toBeUndefined();
      expect(read(join(out, 'run.json')).afterTimeout).toBe(command);
    }, 30_000);

    it('stops the run when the command fails', async() => {
      const { code, lines, out } = await timedOut('--after-timeout', 'exit 3');
      expect({ code, lines }).toEqual({ code: 1, lines: [
        'stock S1: timeout after 0.5 s',
        expect.stringMatching(/^after timeout: exit 3 in \d+\.\d s$/u) as string,
        'the command after the timeout failed: the run stops',
      ]});
      expect((read(join(out, 'stock', 'S1.json')).afterTimeout as Record<string, unknown>).exit).toBe(3);
      expect(existsSync(join(out, 'stock', 'C1.json'))).toBe(false);
    }, 30_000);

    it('runs nothing without the option', async() => {
      const { code, lines, out } = await timedOut();
      expect({ code, lines }).toEqual({ code: 0, lines: [ 'stock S1: timeout after 0.5 s', 'stock C1: 3 answers' ]});
      expect(read(join(out, 'stock', 'S1.json')).afterTimeout).toBeUndefined();
      expect(read(join(out, 'run.json')).afterTimeout).toBeNull();
    }, 30_000);
  });

  it('runs as a process, exiting with the code of the command', () => {
    const child = spawnSync(process.execPath, [ join(import.meta.dirname, '..', 'lib', 'cli.ts'), 'run' ], { encoding: 'utf8' });
    expect([ child.status, child.stdout.split('\n')[0] ]).toEqual([ 2, 'usage:' ]);
  });
});
