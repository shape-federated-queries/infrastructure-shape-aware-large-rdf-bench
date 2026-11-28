#!/usr/bin/env node
/*
 * Runs one query with one Comunica configuration over the endpoints of the federation, and prints one JSON
 * object: the answers of the first run, and per run its time, its number of HTTP requests per endpoint, and the
 * statistics of the source selection.
 *
 * Usage: node run-query.cjs <comunica folder> <config file> <summary path or -> <query file> <endpoints json>
 *          <repetitions> [trace]
 *
 * A first run warms up the engine (loading the summary, compiling the plan of the parser) and is not measured.
 * With `trace`, the statistics hold what each stage of the source selection pruned. Given a summary, a run whose
 * source selection fell back to the exhaustive assignment fails: it would measure the stock engine instead.
 */
const fs = require('node:fs');
const path = require('node:path');

const [ comunica, configPath, summary, queryFile, endpointsFile, repetitions, trace ] = process.argv.slice(2);
const { QueryEngineFactory } = require(path.join(comunica, 'engines/query-sparql'));

const SUMMARY = '@comunica/actor-optimize-query-operation-result-aware-source-selection:summary';
const STATISTICS = '@comunica/actor-optimize-query-operation-result-aware-source-selection:statistics';
const TRACE = '@comunica/actor-optimize-query-operation-result-aware-source-selection:trace';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

/** A term in N-Triples syntax, with blank nodes renamed to _:b, as the ground truth writes them. */
function term(value) {
  switch (value.termType) {
    case 'NamedNode':
      return `<${value.value}>`;
    case 'BlankNode':
      return '_:b';
    default: {
      const lexical = JSON.stringify(value.value);
      if (value.language) {
        return `${lexical}@${value.language}`;
      }
      return value.datatype.value === XSD_STRING ? lexical : `${lexical}^^<${value.datatype.value}>`;
    }
  }
}

async function run(engine, query, endpoints) {
  const statistics = [];
  const requests = {};
  const context = {
    sources: endpoints.map(value => ({ type: 'sparql', value })),
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      const endpoint = endpoints.find(candidate => url.startsWith(candidate)) ?? url;
      requests[endpoint] = (requests[endpoint] ?? 0) + 1;
      return fetch(input, init);
    },
    [STATISTICS]: statistics,
  };
  if (summary !== '-') {
    context[SUMMARY] = summary;
    context[TRACE] = trace === 'trace';
  }
  await engine.invalidateHttpCache();
  const start = performance.now();
  const stream = await engine.queryBindings(query, context);
  const answers = [];
  let first;
  for await (const bindings of stream) {
    first ??= performance.now() - start;
    const answer = {};
    for (const [ variable, value ] of bindings) {
      answer[variable.value] = term(value);
    }
    answers.push(answer);
  }
  const record = statistics.at(-1) ?? null;
  if (summary !== '-' && record?.fallback !== undefined) {
    throw new Error(`fallback to the exhaustive assignment: ${record.fallback}`);
  }
  return {
    milliseconds: performance.now() - start,
    firstMilliseconds: first ?? null,
    results: answers.length,
    requests,
    statistics: record,
    answers,
  };
}

(async() => {
  const created = performance.now();
  const engine = await new QueryEngineFactory().create({
    configPath,
    mainModulePath: path.join(comunica, 'engines/query-sparql'),
  });
  const engineMilliseconds = performance.now() - created;
  const query = fs.readFileSync(queryFile, 'utf8');
  const endpoints = JSON.parse(fs.readFileSync(endpointsFile, 'utf8'));
  const warmup = await run(engine, query, endpoints);
  const runs = [];
  for (let index = 0; index < Number(repetitions); index++) {
    const { answers: _answers, ...measured } = await run(engine, query, endpoints);
    runs.push(measured);
  }
  // Exit once the output is flushed: a pipe is written asynchronously, and exiting earlier truncates it.
  process.stdout.write(`${JSON.stringify({ engineMilliseconds, answers: warmup.answers, warmup: { ...warmup, answers: undefined }, runs })}\n`, () => process.exit(0));
})().catch((error) => {
  process.stdout.write(`${JSON.stringify({ error: String(error?.stack ?? error) })}\n`, () => process.exit(1));
});
