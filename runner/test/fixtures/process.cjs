// A query process that behaves as its config argument says:
// - sleep, silent, garbage: hangs, crashes without output, or prints garbage; the first two also after reporting
//   its source selection (selection-sleep, selection-silent);
// - slow-run: ends its warmup and first run, then hangs in its second run;
// - steady: runs a warmup and two runs of 300 ms each, then ends.
const fs = require('node:fs');

const emit = object => fs.writeSync(1, `${JSON.stringify(object)}\n`);
const RUN = { executionTime: 300, firstAnswerTime: 100, answerTimes: [ 100 ], results: 1, requests: { e1: 2 }, statistics: null };
const [ , , , config ] = process.argv;
if (config.startsWith('selection-')) {
  emit({ selection: { assignments: 1296, patternSources: 25, s1Assignments: 1296 }, peakMemory: 1_500_000_000 });
}
if (config === 'slow-run') {
  emit({ start: 'warmup' });
  emit({ warmup: { ...RUN, answers: [{ x: '<http://a>' }] } });
  emit({ start: 1 });
  emit({ run: RUN });
  emit({ start: 2 });
  setTimeout(() => undefined, 60_000);
} else if (config === 'steady') {
  const sleep = () => new Promise(resolve => setTimeout(resolve, 300));
  (async() => {
    emit({ start: 'warmup' });
    await sleep();
    emit({ warmup: { ...RUN, answers: [{ x: '<http://a>' }] } });
    for (const index of [ 1, 2 ]) {
      emit({ start: index });
      await sleep();
      emit({ run: RUN });
    }
    emit({ done: { engineCreationTime: 7, peakMemory: 42 } });
  })();
} else if (config.endsWith('sleep')) {
  setTimeout(() => undefined, 60_000);
} else if (config.endsWith('silent')) {
  process.stderr.write('crashed');
  process.exit(3);
} else {
  // Without a final newline: the last line is read when the process ends.
  process.stdout.write('not json');
}
