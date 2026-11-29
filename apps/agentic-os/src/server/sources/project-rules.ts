import 'server-only';

import { join } from 'node:path';

import { compileProjectRules, type ProjectRules } from '@/lib/work-cards';

import { readSmallFile } from './small-file';

/**
 * The project rules of the Work tab (card aos-tracker, step aos-tracker-a): scripts/coordination/lane-projects.json, read only. next dev and
 * next start run in apps/agentic-os, so the repo root is two levels up. A test points AGENTIC_OS_PROJECT_RULES_FILE at a fixture.
 * A missing, unreadable or bad file is not an error page: every card then reads "No project", and the page says why in one line.
 */

const MAX_BYTES = 256 * 1024;

export function projectRulesPath(): string {
  return process.env.AGENTIC_OS_PROJECT_RULES_FILE || join(process.cwd(), '..', '..', 'scripts', 'coordination', 'lane-projects.json');
}

export type ProjectRulesRead = { rules: ProjectRules | null; problem: string | null };

export async function readProjectRules(): Promise<ProjectRulesRead> {
  const file = await readSmallFile(projectRulesPath(), MAX_BYTES);
  if (file.text === null) return { rules: null, problem: 'The project rules file was not found.' };
  if (file.text === '') return { rules: null, problem: 'The project rules file could not be read.' };
  try {
    return { rules: compileProjectRules(JSON.parse(file.text)), problem: null };
  } catch {
    return { rules: null, problem: 'The project rules file is not valid.' };
  }
}
