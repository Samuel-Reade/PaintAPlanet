import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { digest, EDITED_WORLD, simulateFull } from '../support/worldDigest.ts';
import { record } from '../support/record.ts';

test('the same seed and edits give bit-identical results', async () => {
  const script = fileURLToPath(new URL('../support/worldDigest.ts', import.meta.url));
  const freshProcess = async (): Promise<string> =>
    (await promisify(execFile)(process.execPath, [script])).stdout.trim();

  const separate = Promise.all([freshProcess(), freshProcess()]);
  const first = digest(simulateFull(EDITED_WORLD));
  // An unrelated world in between would expose any state left behind.
  const other = digest(simulateFull({ ...EDITED_WORLD, seed: 7 }));
  const second = digest(simulateFull(EDITED_WORLD));
  const digests = [first, second, ...(await separate)];

  const identical = new Set(digests).size === 1;
  record('6-determinism', {
    test: 6,
    title: 'Determinism',
    target: 'identical results on the same machine and runtime',
    measured: `${digests.length} runs in 3 Node processes, ${new Set(digests).size} distinct digest of all output fields `
      + '(browser check comes with the browser tests)',
    passed: identical,
  });
  expect(identical).toBe(true);
  expect(other).not.toBe(first);
});
