/**
 * t3-brief-lib -- the names and checks that t3-brief-ask.mjs and t3-brief-accept.mjs share (card t3-guard-send-flow, step 1;
 * design note E3 revision 2). One place, so the two scripts cannot drift: the decision step, the two option labels, the terminal
 * entry, the carrier-path rule and the path of the seat-owned disposition file.
 */
import { basename, join } from 'node:path';

/** The decision step of Dave's tap on a T3 brief at the seat (scripts/github/lib/decisions.mjs STEPS). */
export const STEP = 't3-brief';
export const APPROVE_LABEL = 'Approve this brief (Recommended)';
export const NOT_YET_LABEL = 'Not yet';
/**
 * The CLAUDE_CODE_ENTRYPOINT values of a tap that counts: the terminal Claude Code of the seat. A T3 thread runs Claude through the SDK, so its
 * entry differs. The value of a real seat tap is read again in the live canary (V3, control C) before the rollout reaches the guard.
 */
export const TERMINAL_ENTRIES = Object.freeze(['cli']);
export const KINDS = Object.freeze(['premortem', 'redteam', 'plan']);
export const SHA256_RE = /^[0-9a-f]{64}$/;
/** The only form of a carrier path: one flat .md file name in the carrier folder, forward slashes, no control character. */
const CARRIER_RE = /^\.claudedocs\/adversarial\/[^/\\\u0000-\u001f]+\.md$/;

/** A refusal with an exit code. The message holds no text of the brief. `legacy` marks a DM of the old flow (no sha256). */
export class BriefStop extends Error {
  constructor(code, message, { legacy = false } = {}) {
    super(message);
    this.exitCode = code;
    this.legacy = legacy;
  }
}

/** True when `file` is a carrier path of the exact form `.claudedocs/adversarial/<name>.md`. */
export const isCarrierPath = (file) => typeof file === 'string' && CARRIER_RE.test(file);

/**
 * The seat-owned disposition file of one brief: <primary>/.claudedocs/coordination/t3-dispositions/<carrier name>-<first twelve hex of the sha256>.md.
 * It lies outside .claudedocs/adversarial/, the only place the T3 guard lets the T3 seat write.
 */
export function dispositionPath(primary, file, sha256) {
  const stem = basename(file).replace(/\.md$/, '');
  return join(primary, '.claudedocs', 'coordination', 't3-dispositions', `${stem}-${String(sha256).slice(0, 12)}.md`);
}
