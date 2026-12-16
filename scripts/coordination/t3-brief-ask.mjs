#!/usr/bin/env node
/**
 * t3-brief-ask -- the seat's ask script for a T3 brief (card t3-guard-send-flow, step 1; design note E3 revision 2, flow step 3).
 *
 *   node scripts/coordination/t3-brief-ask.mjs --event <lane_event id>   write the offer and print the question JSON
 *   node scripts/coordination/t3-brief-ask.mjs --list                    list the briefs that wait for Dave's tap or for the accept run
 *
 * The question is built from the DM metadata ONLY (the lane_event row). This script never opens the brief file, so a prompt injected into a
 * brief body cannot steer the question (design counsel T5). The Summary line is cleaned and cut at the ship-ask limit. The offer is bound to
 * the step t3-brief, the key = the carrier path and the head = the sha256 of the file bytes that the sender hashed: Dave's tap names those bytes.
 * The seat passes the printed JSON to AskUserQuestion word for word. The decision-ledger hook records the tap. t3-brief-accept.mjs then
 * checks the bytes again and is the only place where the body is printed.
 *
 * Exit: 0 ok, 1 a refusal (the message holds no brief text), 2 not the seat, 3 a database or other error.
 */
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { decisionRead, offerRead, offerWrite } from '../github/lib/decisions.mjs';
import { repoPath } from './canon-home.mjs';
import { DEFAULT_BOARD, resolveBoard } from './lane-board.mjs';
import { APPROVE_LABEL, BriefStop, KINDS, NOT_YET_LABEL, SHA256_RE, STEP, dispositionPath, isCarrierPath } from './t3-brief-lib.mjs';

export { APPROVE_LABEL, NOT_YET_LABEL };
export const SENDER = 't3-advisor';
export const MASTER_CARD_ID = 're-program';
/** The same limit as the Summary field of ship-ask.mjs (SUMMARY_MAX). */
export const SUMMARY_MAX = 200;

// Control, format, private-use and lone surrogate characters, and the line and paragraph separators (the same set as ship-ask.mjs).
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu;
const OPTION_WORDS = Object.freeze(['approve this brief', NOT_YET_LABEL.toLowerCase()]);
const WITHHELD = 'text withheld (it reads like an option). The brief text is not shown before your tap.';
const NO_SUMMARY = 'no summary was sent.';

const plainOf = (text) => String(text ?? '').normalize('NFKC').replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim();
/** Cut by code point: a cut never leaves half a character (the ledger needs the question word for word). */
function clipPoints(text, n) {
  const points = [...text];
  return points.length > n ? `${points.slice(0, n - 1).join('')}…` : text;
}

/** The Summary as one clean line of at most SUMMARY_MAX characters. A text that holds an option word is withheld: it must not pose as an answer. */
export function summaryLine(text) {
  const t = plainOf(text);
  if (t === '') return NO_SUMMARY;
  const low = t.toLowerCase();
  return OPTION_WORDS.some((w) => low.includes(w)) ? WITHHELD : clipPoints(t, SUMMARY_MAX);
}

/**
 * The brief of one lane_event row of the sender t3-advisor: { eventId, file, sha256, kind, summary }. It reads the row only, never the file.
 * A row of another sender, a carrier path of another form, a kind that is not allowed or a sha256 that is not 64 lowercase hex characters is refused.
 * A DM with no sha256 is a legacy DM (the old flow, no hash): the refusal says so and carries `legacy`.
 */
export function briefOfEvent(row) {
  const detail = typeof row?.detail === 'string' ? safeJson(row.detail) : row?.detail;
  if (row?.session_id !== SENDER || detail?.source !== SENDER) throw new BriefStop(1, 'REFUSED: this row is not a DM of the sender t3-advisor; no offer written');
  if (!isCarrierPath(detail.file)) throw new BriefStop(1, 'REFUSED: the DM names no carrier file of the form .claudedocs/adversarial/<name>.md; no offer written');
  if (!KINDS.includes(detail.kind)) throw new BriefStop(1, 'REFUSED: the DM kind is not premortem, redteam or plan; no offer written');
  if (detail.sha256 === undefined || detail.sha256 === null) {
    throw new BriefStop(1, 'REFUSED: this is a legacy DM (it has no sha256): the old rule applies until the rollout ends; no offer written', { legacy: true });
  }
  if (typeof detail.sha256 !== 'string' || !SHA256_RE.test(detail.sha256)) throw new BriefStop(1, 'REFUSED: the DM sha256 is not 64 lowercase hex characters; no offer written');
  return { eventId: row.id, file: detail.file, sha256: detail.sha256, kind: detail.kind, summary: typeof detail.summary === 'string' ? detail.summary : '' };
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** The question for Dave: header, one line of text and the two exact labels. The question names the file, the kind, the whole sha256 and the cleaned Summary. */
export function askSpec(brief) {
  return {
    header: 'T3 brief',
    question: `Approve the T3 brief ${brief.file} (${brief.kind}, sha256 ${brief.sha256}) for the seat? Summary: ${summaryLine(brief.summary)}`,
    options: [
      { label: APPROVE_LABEL, description: 'Opens exactly this file, with this sha256, for the seat. The seat reads the body only after this tap. A change to the file voids the tap.' },
      { label: NOT_YET_LABEL, description: 'Nothing opens. The brief stays unread.' },
    ],
  };
}

/** Writes the offer for the brief (step t3-brief, key = the carrier path, head = the sha256). A new sha256 of the same file closes the older offer. */
export function writeBriefOffer(brief) {
  return offerWrite({ step: STEP, key: brief.file, head: brief.sha256, spec: askSpec(brief), tree: null, cwd: process.cwd() });
}

/**
 * The briefs that are not finished, from lane_event rows and three questions about the stores: [{ id, file, sha256, kind, state }] in row order.
 * state: `ask` (no offer yet), `asked` (an offer is open), `accept` (Dave tapped, the accept run is not done), `legacy` (a DM with no sha256).
 * A brief whose disposition file exists is finished and is not listed. The unread marker of the inbox is never read (design counsel E2).
 */
export function listPending({ events, offerOpen, decisionPresent, dispositionExists }) {
  const out = [];
  for (const row of events) {
    try {
      const b = briefOfEvent(row);
      if (dispositionExists(b.file, b.sha256)) continue;
      const state = decisionPresent(b.file, b.sha256) ? 'accept' : offerOpen(b.file, b.sha256) ? 'asked' : 'ask';
      out.push({ id: row.id, file: b.file, sha256: b.sha256, kind: b.kind, state });
    } catch (e) {
      if (e instanceof BriefStop && e.legacy) {
        const detail = typeof row.detail === 'string' ? safeJson(row.detail) : row.detail;
        out.push({ id: row.id, file: detail?.file ?? null, sha256: null, kind: detail?.kind ?? null, state: 'legacy' });
      }
    }
  }
  return out;
}

function connString() {
  return process.env.CONTINUOUS_CLAUDE_DB_URL
    || process.env.DATABASE_URL
    || process.env.OPC_POSTGRES_URL
    || 'postgresql://claude:claude_dev@localhost:5432/continuous_claude';
}

async function withDb(fn) {
  const { Client } = requireDep('pg', { repoRoot: repoPath() });
  const client = new Client({ connectionString: connString(), connectionTimeoutMillis: 4000, query_timeout: 8000 });
  await client.connect();
  try { return await fn(client); } finally { await client.end().catch(() => {}); }
}

/** The session id that holds re-program on the board, or null. */
export async function seatHolder(client, board) {
  const { rows } = await client.query('SELECT owner_session_id FROM agentic_os.lane WHERE id = $1 AND project_key = $2', [MASTER_CARD_ID, board]);
  return rows[0]?.owner_session_id ?? null;
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--list') flags.list = true;
    else if (argv[i] === '--event' && argv[i + 1] !== undefined) flags.event = argv[++i];
    else throw new BriefStop(1, 'usage: t3-brief-ask.mjs --event <lane_event id> | --list');
  }
  if (flags.list === true && flags.event !== undefined) throw new BriefStop(1, 'usage: pass --event or --list, not both');
  if (flags.list !== true && !/^\d{1,12}$/.test(flags.event ?? '')) throw new BriefStop(1, 'usage: t3-brief-ask.mjs --event <lane_event id> | --list');
  return flags;
}

export async function main(argv, out = (s) => process.stdout.write(`${s}\n`)) {
  const flags = parseArgs(argv);
  const primary = repoPath();
  const board = resolveBoard(process.cwd(), { cli: true })?.key ?? DEFAULT_BOARD;
  await withDb(async (c) => {
    const owner = await seatHolder(c, board);
    if (!owner || process.env.CLAUDE_CODE_SESSION_ID !== owner) throw new BriefStop(2, `REFUSED: only the session that holds ${MASTER_CARD_ID} on board ${board} may ask; nothing written`);
    if (flags.list === true) {
      const { rows } = await c.query(
        `SELECT id, session_id, to_session_id, body, detail FROM agentic_os.lane_event WHERE session_id = $1 AND to_session_id = $2 AND project_key = $3 ORDER BY id DESC LIMIT 200`,
        [SENDER, owner, board],
      );
      const found = listPending({
        events: rows.reverse(),
        offerOpen: (f, s) => offerRead({ step: STEP, key: f, head: s })?.open === true,
        decisionPresent: (f, s) => decisionRead({ step: STEP, key: f, head: s }) !== null,
        dispositionExists: (f, s) => existsSync(dispositionPath(primary, f, s)),
      });
      out(found.length === 0 ? 'No T3 brief waits.' : found.map((r) => `${r.state}\tevent ${r.id}\t${r.kind ?? '-'}\t${r.file ?? '-'}`).join('\n'));
      return;
    }
    const { rows } = await c.query('SELECT id, session_id, to_session_id, body, detail FROM agentic_os.lane_event WHERE id = $1 AND project_key = $2', [flags.event, board]);
    if (rows.length === 0 || rows[0].to_session_id !== owner) throw new BriefStop(1, 'REFUSED: no such DM for the seat on this board; nothing written');
    const brief = briefOfEvent(rows[0]);
    const w = writeBriefOffer(brief);
    if (!w.ok) throw new BriefStop(1, `REFUSED: the offer was not written (${w.reason}). Do not ask.`);
    out(JSON.stringify(askSpec(brief)));
  });
}

function isDirectRun() {
  if (!process.argv[1] || !existsSync(process.argv[1])) return false;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  return fold(realpathSync(process.argv[1])) === fold(realpathSync(fileURLToPath(import.meta.url)));
}

if (isDirectRun()) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`t3-brief-ask: ${e instanceof BriefStop ? e.message : `error: ${e.message}`}\n`);
    process.exit(e instanceof BriefStop ? e.exitCode : 3);
  });
}
