import 'server-only';

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { handoffCandidates, pickNewestHandoff, type HandoffFile, type HandoffInfo } from '@/lib/handoff-parse';

import { readSmallFile } from './small-file';

/**
 * The handoff folder (card agentic-os-redesign, Phase D card 3). Handoff files are thoughts/shared/handoffs/<workstream>/<time>_<sid8>_<topic>.yaml
 * under the repo root. Read only. Only files whose NAME holds the sid8 of the seat session are opened, and the parser then checks that the
 * session_id inside equals the full id. Caps keep the read small: sub folders, files per folder and bytes per file. Only the outcome and the
 * time leave this file, never the body.
 */

const MAX_FOLDERS = 60;
const MAX_FILES_PER_FOLDER = 400;
const MAX_FILE_BYTES = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** next dev and next start run in apps/agentic-os: the repo root is two levels up. A test points the env at a fixture. */
export function handoffsDir(): string {
  return process.env.AGENTIC_OS_HANDOFFS_DIR || join(process.cwd(), '..', '..', 'thoughts', 'shared', 'handoffs');
}

async function names(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/** The newest handoff of the session, or null when there is none, the folder is missing, or the id is not a uuid. */
export async function readSeatHandoff(sessionId: string): Promise<HandoffInfo | null> {
  if (!UUID.test(sessionId)) return null;
  const sid8 = sessionId.slice(0, 8).toLowerCase();
  const root = handoffsDir();
  const files: HandoffFile[] = [];
  for (const folder of (await names(root)).slice(0, MAX_FOLDERS)) {
    for (const name of handoffCandidates(await names(join(root, folder)), sid8, MAX_FILES_PER_FOLDER)) {
      const file = await readSmallFile(join(root, folder, name), MAX_FILE_BYTES);
      if (file.text) files.push({ name, text: file.text });
    }
  }
  return pickNewestHandoff(files, sessionId);
}
