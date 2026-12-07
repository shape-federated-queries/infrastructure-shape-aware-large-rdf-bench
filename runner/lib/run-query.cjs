#!/usr/bin/env node
/*
 * Runs one query with one Comunica configuration over the endpoints of the federation: the answers of the first
 * run, and per run its execution time, the time of every answer, its number of HTTP requests per endpoint, and the
 * statistics of the source selection; and the peak memory of the process. Every time is in milliseconds, from the
 * start of the run; the peak memory is in bytes (resident set size).
 *
 * It prints one JSON object per line, as soon as each is known and synchronously, so that the runner keeps what
 * finished before it kills a run that exceeds its timeout:
 *   {"selection": <statistics>, "peakMemory": n}  the first source selection, as soon as it ends;
 *   {"start": "warmup" | k}                       an execution starts (the runner times each one);
 *   {"warmup": <run, with its answers>}           the warmup ended;
 *   {"run": <run>}                                the k-th measured run ended;
 *   {"done": {"peakMemory"}} or {"error", "peakMemory"}  the process ends.
 *
 * Every execution records the digest of its answers (`answersDigest`, the SHA-256 of their sorted canonical form),
 * so that the runs, whose answers are not kept, can be compared with the warmup, whose answers are.
 *
 * Usage: node run-query.cjs <comunica folder> <config file> <summary path or -> <query file> <endpoints json>
 *          <repetitions> [trace]
 *
 * A first run warms up the engine (loading the summary, compiling the plan of the parser) and is not measured.
 * With `trace`, the statistics of the warmup hold what each stage of the source selection pruned; the measured
 * runs are never traced, so that the tracing does not slow them down. Given a summary, a run whose
 * source selection fell back to the exhaustive assignment fails: it would measure the stock engine instead.
 *
 */
const { Buffer } = require('node:buffer');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Agent, setGlobalDispatcher } = require('undici');

// The fetch of Node gives up on a request whose response headers take more than 300 s to come, or whose body is silent
// for more than 300 s (undici's headersTimeout and bodyTimeout): a query whose execution passes 300 s could then fail
// with "fetch failed" well before the timeout of the runner. Both limits are removed, so that the timeout of the
// runner is the only one; every other setting of the dispatcher keeps its default. undici is pinned to the version
// that the fetch of Node 24.17 bundles (process.versions.undici), so that only these two limits differ.
setGlobalDispatcher(new Agent({ headersTimeout: 0, bodyTimeout: 0 }));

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

/**
 * Prints one line of output, synchronously, so that a later kill cannot lose it. A write to a full pipe can write
 * only part of the line, or fail with EAGAIN until the runner reads: it is repeated until the whole line is written.
 */
function emit(object) {
  const line = Buffer.from(`${JSON.stringify(object)}\n`);
  let written = 0;
  while (written < line.length) {
    try {
      written += fs.writeSync(1, line, written);
    } catch (error) {
      if (error.code !== 'EAGAIN') {
        throw error;
      }
    }
  }
}

let selectionReported = false;

/** The peak resident set size of the process so far, in bytes. */
function peakMemory() {
  return process.resourceUsage().maxRSS * 1024;
}

/** Prints the first statistics pushed to an array at once, synchronously, so that a later kill cannot lose them. */
function reportFirstSelection(statistics) {
  const push = statistics.push.bind(statistics);
  statistics.push = (...records) => {
    if (!selectionReported && records.length > 0) {
      selectionReported = true;
      emit({ selection: records[0], peakMemory: peakMemory() });
    }
    return push(...records);
  };
  return statistics;
}

/** The SHA-256 of a multiset of answers: of each answer with its variables sorted, the answers sorted. */
function answersDigest(answers) {
  const lines = answers.map(answer => JSON.stringify(Object.keys(answer).sort().map(name => [ name, answer[name] ])));
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex');
}

async function run(engine, query, endpoints, traced) {
  const statistics = reportFirstSelection([]);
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
    context[TRACE] = traced;
  }
  await engine.invalidateHttpCache();
  const start = performance.now();
  const stream = await engine.queryBindings(query, context);
  const answers = [];
  const answerTimes = [];
  for await (const bindings of stream) {
    answerTimes.push(performance.now() - start);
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
    executionTime: performance.now() - start,
    firstAnswerTime: answerTimes[0] ?? null,
    answerTimes,
    results: answers.length,
    answersDigest: answersDigest(answers),
    requests,
    statistics: record,
    answers,
  };
}

(async() => {
  const engine = await new QueryEngineFactory().create({
    configPath,
    mainModulePath: path.join(comunica, 'engines/query-sparql'),
  });
  const query = fs.readFileSync(queryFile, 'utf8');
  const endpoints = JSON.parse(fs.readFileSync(endpointsFile, 'utf8'));
  emit({ start: 'warmup' });
  emit({ warmup: await run(engine, query, endpoints, trace === 'trace') });
  for (let index = 1; index <= Number(repetitions); index++) {
    emit({ start: index });
    const { answers: _answers, ...measured } = await run(engine, query, endpoints, false);
    emit({ run: measured });
  }
  emit({ done: { peakMemory: peakMemory() } });
  process.exit(0);
})().catch((error) => {
  emit({ error: describe(error), peakMemory: peakMemory() });
  process.exit(1);
});

/**
 * An error, then the chain of its causes, one per line ("caused by: <code> <message>"), then its stack: the message
 * of a failed fetch ("fetch failed") says nothing of why; its cause does (UND_ERR_HEADERS_TIMEOUT, ECONNRESET, ...).
 * The causes come before the stack, which the report cuts after 2000 characters. At most 10 causes are followed, so
 * that a cyclic chain ends.
 */
function describe(error) {
  const lines = [ String(error) ];
  let cause = error?.cause;
  for (let depth = 0; depth < 10 && cause !== undefined && cause !== null; depth++) {
    lines.push(`caused by: ${cause.code === undefined ? '' : `${cause.code} `}${cause.message ?? String(cause)}`);
    cause = cause.cause;
  }
  if (error?.stack !== undefined) {
    lines.push(error.stack);
  }
  return lines.join('\n');
}
