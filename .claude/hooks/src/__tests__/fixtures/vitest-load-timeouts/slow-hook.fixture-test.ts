// A setup step that takes 11 s: the esbuild bundle of destructive-command-guard.test.ts (R1) on a loaded machine.
import { beforeAll, expect, it } from 'vitest';

beforeAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 11_000));
});

it('a slow setup step finishes', () => {
  expect(1).toBe(1);
});
