// A query process that misbehaves as its config argument says: sleep, silent, or garbage.
const [ , , , config ] = process.argv;
if (config === 'sleep') {
  setTimeout(() => undefined, 60_000);
} else if (config === 'silent') {
  process.stderr.write('crashed');
  process.exit(3);
} else {
  process.stdout.write('not json\n');
}
