// Semgrep test fixture. This code is wrong on purpose: it holds the generic call that the CI
// p/default scan cannot parse, next to the forms rule ccv3-importoriginal-typeof-import must accept.
// Each annotation sits on the line above the matched line.
import { vi } from 'vitest';

vi.mock('fs', async (importOriginal) => {
  // ruleid: ccv3-importoriginal-typeof-import
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual };
});

vi.mock('path', async (importOriginal) => {
  // ruleid: ccv3-importoriginal-typeof-import
  const actual = await importOriginal< typeof import('path') >();
  return { ...actual };
});

vi.mock('os', async (importOriginal) => {
  // ok: ccv3-importoriginal-typeof-import
  const actual = (await importOriginal()) as typeof import('os');
  return { ...actual };
});

vi.mock('url', async (importOriginal) => {
  // ok: ccv3-importoriginal-typeof-import
  const actual = await importOriginal<typeof urlModule>();
  return { ...actual };
});

// A comment may name the form: the parser does not read it.
// ok: ccv3-importoriginal-typeof-import
// A cast, not importOriginal<typeof import('x')>().
export const NOTE = 1;
