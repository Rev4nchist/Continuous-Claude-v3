/**
 * wake-watch-banner -- row 5 of wake-watch-probe.mjs (card coord-seat-wake-watch): what the SessionStart banner costs at nine sessions.
 *
 * It seeds the SCRATCH database the probe made with the seat (holder of lane `re-program`) and eight builders, each with a lane whose scope is as long as the real cards'
 * (about 2.4 KB), direct messages from the seat to each builder and replies back, and board notes. Then it pipes a real SessionStart payload for each of the nine
 * sessions into the BUILT hook (.claude/hooks/dist/lane-context.mjs) and reads the text that the session would get as additional context.
 * It measures; it changes no budget. The caps it measures are in .claude/hooks/src/lane-context.ts (the 8,000-byte start text, 12 events a page, the peer list).
 *
 * Columns: bytes of the whole text; CUT, the ids on the reserved `CUT, NOT READ` line; DMs seeded for the session, shown whole and left waiting (a DM that
 * does not fit waits for the next prompt); the "+N more" peers line; the peer scopes the text still prints and the smallest of them in bytes (0 when the header collapses to one line for each peer; the minimum over the nine is the number the card asks for).
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SCOPE_BYTES = 2400;
const DMS_TO_BUILDER = 5;
const DM_BYTES = 1500;
const REPLIES_TO_SEAT = 3;

const scopeOf = (i) => {
  const head = `WAITS ON: nothing. PROBE LANE ${i}. OWNS: scripts/probe/lane-${i}/*.mjs and its tests. NEVER: any other lane's files. DONE WHEN: the probe row ${i} passes. `;
  let s = head;
  while (Buffer.byteLength(s) < SCOPE_BYTES) s += `Step ${s.length % 97}: read the card, write a RED row, then the code, then the proof, and send the head to the seat. `;
  return s.slice(0, SCOPE_BYTES - 40) + ` RELATES TO: probe-${i}, re-program`;
};
const bodyOf = (tag, i) => {
  let s = `${tag} ${i}: `;
  while (Buffer.byteLength(s) < DM_BYTES) s += 'GO on the head you sent; run PRE-PR START after the V7.3 reads and send the START line with free memory, load and the end time. ';
  return s.slice(0, DM_BYTES);
};

async function lane(db, { id, owner, board, scope }) {
  await db.query(
    `INSERT INTO agentic_os.lane (id, title, track, scope, state, owner_session_id, project_key, lease_expires_at, updated_at)
     VALUES ($1, $2, 'probe', $3, 'active', $4, $5, now() + interval '90 minutes', now())`,
    [id, `Probe lane ${id}`, scope, owner, board],
  );
}
async function event(db, { from, to = null, board, kind = 'note', laneId = null, body }) {
  await db.query(
    `INSERT INTO agentic_os.lane_event (lane_id, kind, session_id, to_session_id, body, detail, project_key)
     VALUES ($1,$2,$3,$4,$5,'{}'::jsonb,$6)`,
    [laneId, kind, from, to, body, board],
  );
}

export async function measureBanner({ db, url, repo, registry, tmp, board, seat, hook }) {
  if (!fs.existsSync(hook)) return { ok: false, table: '', detail: `the built hook is missing: ${hook} (run npm run build in .claude/hooks)` };
  const builders = Array.from({ length: 8 }, () => randomUUID());
  const all = [seat, ...builders];
  for (const [i, id] of all.entries()) {
    if (i > 0) await db.query(`INSERT INTO sessions (id, project, working_on, last_heartbeat, last_activity_at) VALUES ($1, 'probe', $2, now(), now()) ON CONFLICT (id) DO NOTHING`, [id, `probe builder ${i}`]);
  }
  await db.query(`UPDATE sessions SET last_heartbeat = now(), last_activity_at = now() WHERE id = ANY($1::text[])`, [all]);
  await lane(db, { id: 're-program', owner: seat, board, scope: scopeOf(0) });
  for (const [i, b] of builders.entries()) await lane(db, { id: `probe-${i + 1}`, owner: b, board, scope: scopeOf(i + 1) });
  for (const [i, b] of builders.entries()) {
    for (let k = 0; k < DMS_TO_BUILDER; k++) await event(db, { from: seat, to: b, board, kind: 'note', laneId: 're-program', body: bodyOf('SEAT DM', i * 10 + k) });
    for (let k = 0; k < REPLIES_TO_SEAT; k++) await event(db, { from: b, to: seat, board, kind: 'note', laneId: `probe-${i + 1}`, body: bodyOf('BUILDER DM', i * 10 + k) });
    await event(db, { from: b, board, kind: 'note', laneId: `probe-${i + 1}`, body: bodyOf('BUILDER NOTE', i) });
  }
  const rows = [];
  const raw = process.env.WAKE_WATCH_PROBE_RAW ? path.resolve(process.env.WAKE_WATCH_PROBE_RAW) : null;
  if (raw) fs.mkdirSync(raw, { recursive: true });
  for (const [i, sid] of all.entries()) {
    const osTmp = path.join(tmp, `os-tmp-${i}`);
    fs.mkdirSync(osTmp, { recursive: true });
    const env = {
      ...process.env, LANE_REGISTRY_PATH: registry, DATABASE_URL: url, CONTINUOUS_CLAUDE_DB_URL: url, OPC_POSTGRES_URL: url, CCV3_IDENTITY_DIR: path.join(tmp, 'ids'),
      CCV3_USER_HOME: 'C:/Users/Probe', LANE_BOARD_CACHE: '0', LANE_CONTEXT_ERROR_LOG: path.join(tmp, 'lane-context-errors.jsonl'), LANE_CUT_STATE_DIR: path.join(tmp, 'cut-state'),
      TEMP: osTmp, TMP: osTmp, TMPDIR: osTmp, CLAUDE_CODE_SESSION_ID: sid,
    };
    delete env.CLAUDE_CODE_ENTRYPOINT;
    delete env.LANE_CONTEXT_HEADLESS;
    const r = spawnSync(process.execPath, [hook], { cwd: repo, env, encoding: 'utf8', input: JSON.stringify({ session_id: sid, hook_event_name: 'SessionStart', cwd: repo.replace(/\\/g, '/') }), timeout: 60000 });
    let text = '';
    try { text = JSON.parse(r.stdout || '{}').hookSpecificOutput?.additionalContext ?? ''; } catch { text = ''; }
    if (raw) fs.writeFileSync(path.join(raw, `session-${i}.txt`), text);
    rows.push(readText(i === 0 ? 'seat' : `builder ${i}`, i === 0 ? REPLIES_TO_SEAT * 8 : DMS_TO_BUILDER, text, r.status));
  }
  const head = ['session', 'bytes', 'CUT ids', 'DMs seeded', 'DMs shown', 'DMs waiting', '+N more peers', 'peer scopes', 'min peer scope bytes'];
  const lines = [head, ...rows.map((x) => [x.name, x.bytes, x.cut, x.seeded, x.shown, x.waiting, x.more, x.scopeLines, x.scope])];
  const w = head.map((_, c) => Math.max(...lines.map((l) => String(l[c]).length)));
  const table = lines.map((l) => l.map((v, c) => String(v).padEnd(w[c])).join('  ')).join('\n');
  const minScope = Math.min(...rows.map((x) => x.scope));
  const empty = rows.filter((x) => x.bytes === 0).map((x) => x.name);
  // A hook that exits nonzero but printed text is not a good reading (CodeRabbit CLI run 2): the row fails and names the exit status.
  const badExit = rows.filter((x) => x.exit !== 0).map((x) => `${x.name} exit ${x.exit}`);
  const detail = empty.length ? `no text for ${empty.join(', ')}` : badExit.length ? `the hook failed: ${badExit.join(', ')}` : `9 texts read; the least scope any session still sees: ${minScope} bytes`;
  return { ok: empty.length === 0 && badExit.length === 0, table, detail };
}

/**
 * The counters. They read the text the hook printed (the format is the one in lane-context.ts; the raw text of each session can be kept with WAKE_WATCH_PROBE_RAW=<folder>).
 * shown   the DM lines of the page ("(direct to you)"); waiting  the unread events the page says it left for later prompts, DMs first: "(N more unread, M direct to you ...)".
 * peers   "+N more" is the peers line that the cap of listed peers adds. scope  the smallest scope text printed for a peer: 0 when the header collapses to one line (the seat's form).
 */
export function readText(name, seeded, text, status) {
  const bytes = Buffer.byteLength(text);
  const cutLine = text.split('\n').find((l) => l.startsWith('CUT, NOT READ:')) ?? '';
  const cut = cutLine ? cutLine.replace('CUT, NOT READ:', '').trim() : '-';
  const shown = (text.match(/\(direct to you\)/g) ?? []).length;
  const left = /\((\d+) more unread(?:, (\d+) direct to you)?/.exec(text);
  const waiting = left ? Number(left[2] ?? 0) : 0;
  const more = /\+(\d+) more (?:session|peer)/.exec(text)?.[1] ?? '0';
  const scopes = [...text.matchAll(/^\s+scope: (.*)$/gm)].map((m) => Buffer.byteLength(m[1]));
  const scope = scopes.length === 0 ? 0 : Math.min(...scopes);
  return { name: status === 0 ? name : `${name} (exit ${status})`, exit: status, bytes, cut, seeded, shown, waiting, more, scope, scopeLines: scopes.length };
}