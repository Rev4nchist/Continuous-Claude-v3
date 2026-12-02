import 'server-only';

import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { createCachedProbe } from '@/lib/cached-probe';
import { autoStartWord, type AutoStartWord } from '@/lib/health-strip';

/**
 * Card agentic-os-app-health: is the app set to start by itself. READ ONLY (seat ruling 2026-12-02): `schtasks /Query` of one named task
 * and a look at the startup folder. It registers nothing and writes nothing. The answer is cached for 5 minutes, so a refresh never spawns.
 * The spawn is non-detached with windowsHide, so no console window opens. A timeout or an error reads "not checked".
 * Test seam: with AGENTIC_OS_E2E=1, AGENTIC_OS_AUTOSTART_WORD set to one of the three words skips both reads (the browser specs use it).
 */

export const AUTOSTART_TTL_MS = 5 * 60_000;
const TASK_NAME = process.env.AGENTIC_OS_AUTOSTART_TASK?.trim() || 'AgenticOS';
const ENTRY = /^agentic[ _-]?os/i;

function taskExit(): Promise<number | null> {
  return new Promise((resolve) => {
    try {
      execFile('schtasks', ['/Query', '/TN', TASK_NAME], { windowsHide: true, timeout: 5000 }, (error) => {
        if (error === null) return resolve(0);
        const code = (error as { code?: unknown }).code;
        resolve(typeof code === 'number' ? code : null);
      });
    } catch {
      resolve(null);
    }
  });
}

async function startupEntry(): Promise<boolean | null> {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  try {
    const names = await readdir(join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'));
    return names.some((name) => ENTRY.test(name));
  } catch {
    return null;
  }
}

async function probe(): Promise<AutoStartWord> {
  const [exit, entry] = await Promise.all([taskExit(), startupEntry()]);
  return autoStartWord({ taskExit: exit, startupEntry: entry });
}

// One shared probe: overlapping cold polls run it once (CLI run 1 minor). A failed probe reads "not checked" for the TTL.
const cachedProbe = createCachedProbe<AutoStartWord>(probe, AUTOSTART_TTL_MS, 'not checked');

export async function readAutoStart(nowMs: number = Date.now()): Promise<AutoStartWord> {
  const forced = process.env.AGENTIC_OS_AUTOSTART_WORD;
  if (process.env.AGENTIC_OS_E2E === '1' && (forced === 'set' || forced === 'not set' || forced === 'not checked')) return forced;
  return cachedProbe(nowMs);
}
