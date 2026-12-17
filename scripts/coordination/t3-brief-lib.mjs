/**
 * t3-brief-lib -- the names and checks that t3-brief-ask.mjs and t3-brief-accept.mjs share (card t3-guard-send-flow, step 1;
 * design note E3 revision 2). One place, so the two scripts cannot drift: the decision step, the two option labels, the terminal
 * entry, the carrier-path rule and the path of the seat-owned disposition file.
 */
import { existsSync, readFileSync } from 'node:fs';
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
/**
 * The only form of a carrier path: one flat .md file name in the carrier folder, forward slashes. The name uses letters, digits, underscore, dot and dash
 * only, and starts with a letter, a digit or an underscore (counsel T3): the name goes into Dave's question, so a space, a colon (an NTFS stream), a bidi
 * or zero-width mark, a line separator, an option word with punctuation or a leading dot or dash can never reach it.
 */
const CARRIER_RE = /^\.claudedocs\/adversarial\/[A-Za-z0-9_][A-Za-z0-9_.-]*\.md$/;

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

const HEADING_RE = /^## Seat Disposition[ \t]*$/m;
/** A Markdown table separator line: cells of dashes with optional colons, with or without the edge pipes. */
const SEPARATOR_RE = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;
/** A table separator has a pipe (step 2, item 6). A line of only dashes is a Markdown horizontal rule: it is no ruling, and it does not make the line above a header. */
const isSeparator = (line) => typeof line === 'string' && line.includes('|') && SEPARATOR_RE.test(line);
const isRule = (line) => /^(?:-{3,}|\*{3,}|_{3,}|(?:- ){2,}-|(?:\* ){2,}\*)$/.test(line);

/**
 * 'empty' when nothing but white space follows the `## Seat Disposition` heading of a stub (the seat has not ruled yet), or when the heading is missing;
 * 'filled' when any text follows it (the seat ruled: the brief is finished). A stub that cannot be read counts as empty, so the brief stays visible.
 */
export function tableState(text) {
  const m = HEADING_RE.exec(String(text ?? ''));
  if (!m) return 'empty';
  const lines = String(text).slice(m.index + m[0].length).split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  // Table scaffolding is no ruling (CLI minor): a separator line, and the header line right above one. Any other line is the seat's text.
  const ruled = lines.some((line, i) => !isRule(line) && !isSeparator(line) && !(line.includes('|') && isSeparator(lines[i + 1])));
  return ruled ? 'filled' : 'empty';
}

/** True when the stub carries the header lines `File: <file>` and `SHA256: <sha256>`, each exactly once, as written by the accept script. */
export function stubMatches(text, file, sha256) {
  const lines = String(text ?? '').split(/\r?\n/);
  const count = (line) => lines.filter((l) => l === line).length;
  return count(`File: ${file}`) === 1 && count(`SHA256: ${sha256}`) === 1;
}

/** 'empty', 'filled' or null (no stub) for the stub of one brief. */
export function readDisposition(primary, file, sha256) {
  const stub = dispositionPath(primary, file, sha256);
  if (!existsSync(stub)) return null;
  try { return tableState(readFileSync(stub, 'utf8')); } catch { return 'empty'; }
}

/**
 * The seat-owned disposition file of one brief: <primary>/.claudedocs/coordination/t3-dispositions/<carrier name>-<first twelve hex of the sha256>.md.
 * It lies outside .claudedocs/adversarial/, the only place the T3 guard lets the T3 seat write.
 */
export function dispositionPath(primary, file, sha256) {
  const stem = basename(file).replace(/\.md$/, '');
  return join(primary, '.claudedocs', 'coordination', 't3-dispositions', `${stem}-${String(sha256).slice(0, 12)}.md`);
}
