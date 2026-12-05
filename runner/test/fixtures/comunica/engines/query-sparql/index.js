/*
 * A stand-in for Comunica's engine: the query text chooses the behaviour. Every query fetches one data: URL, which
 * the runner counts, and records statistics with the trace switch it was given.
 */
const ACTOR = '@comunica/actor-optimize-query-operation-result-aware-source-selection';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

const term = (termType, value, extra = {}) => ({ termType, value, ...extra });
const ROWS = [
  [ [ 'x', term('NamedNode', 'http://a') ], [ 'n', term('Literal', '1', { datatype: term('NamedNode', `${XSD}int`) }) ] ],
  [ [ 'x', term('BlankNode', 'b0') ], [ 'n', term('Literal', 'chat', { language: 'fr', datatype: term('NamedNode', '') }) ] ],
  [ [ 'x', term('NamedNode', 'http://b') ], [ 'n', term('Literal', 'say "hi"', { datatype: term('NamedNode', `${XSD}string`) }) ] ],
];

class QueryEngineFactory {
  async create() {
    // As Comunica does (its logger): opening process.stdout makes the pipe of the query process non-blocking, so
    // that a synchronous write to a full pipe writes only part of a line.
    void process.stdout;
    return {
      invalidateHttpCache: async() => undefined,
      queryBindings: async(query, context) => {
        await context.fetch('data:text/plain,x');
        if (query.includes('THROW')) {
          throw new Error('boom');
        }
        // HANG: a query that never ends, as one that exceeds the timeout.
        if (query.includes('HANG')) {
          await new Promise(() => require('node:timers').setInterval(() => undefined, 1000));
        }
        context[`${ACTOR}:statistics`]?.push(query.includes('FALLBACK') ?
          { strategy: 'sass', fallback: 'no summary' } :
          {
            strategy: 'sass',
            planningTime: 2,
            assignments: 1,
            patternSources: 2,
            summary: context[`${ACTOR}:summary`],
            trace: context[`${ACTOR}:trace`],
          });
        // MANY: enough answers for lines of output larger than a pipe holds.
        const rows = query.includes('EMPTY') ? [] : query.includes('MANY') ? Array.from({ length: 30_000 }, () => ROWS[0]) : ROWS;
        return (async function* () {
          for (const row of rows) {
            yield row.map(([ name, value ]) => [ { value: name }, value ]);
          }
        })();
      },
    };
  }
}

module.exports = { QueryEngineFactory };
