/**
 * Card deny-guard-deadline: count the PreToolUse hooks that Claude Code cancelled at their limit.
 *
 * A cancelled hook gives no answer, so the call runs. The transcripts keep one `hook_cancelled` record per hook. The
 * record holds a hook number and the limit, not the script name. No rule makes the number from the settings (seat
 * ruling 2026-12-14), so a name is only given as "likely", from the limit. No command text or payload leaves here.
 */
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { join } from 'node:path';

const textOf = (content) => (typeof content === 'string' ? content : String(content?.[0]?.text ?? ''));
/** A hook refused the call, or the person rejected the prompt. A command that failed on its own did run. */
const isNotRun = (part) => part.is_error === true && /^(PreToolUse:[\w.-]+ hook error:|The user doesn't want to proceed)/.test(textOf(part.content));

/** Does the matcher of a registration take this tool? An empty or `*` matcher takes every tool. */
function takes(matcher, tool) {
  if (!matcher || matcher === '*') return true;
  try { return new RegExp(`^(?:${matcher})$`).test(tool); } catch { return false; }
}

/**
 * @param {string[]} lines transcript lines (JSONL)
 * @param {{name: string, matcher?: string, timeout?: number}[]} preToolUse the live PreToolUse registrations, flat
 * @returns {{at: string, hook: number|null, tool: string, limitMs: number, ran: boolean|null, likely: string[]}[]}
 */
export function cancelledHooks(lines, preToolUse) {
  const records = new Map();
  const ran = new Map();
  for (const line of lines) {
    if (!line.includes('hook_cancelled') && !line.includes('"tool_result"')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const a = row.attachment;
    if (a?.type === 'hook_cancelled' && a.hookEvent === 'PreToolUse' && a.timedOut === true) {
      const hook = Number(/(\d+)\s*$/.exec(String(a.command ?? ''))?.[1] ?? NaN);
      const record = { at: row.timestamp, id: a.toolUseID, hook: Number.isFinite(hook) ? hook : null, tool: String(a.hookName ?? '').replace(/^PreToolUse:/, ''), limitMs: a.timeoutMs };
      // A resumed session copies records into its own file: one hook of one call counts once.
      records.set(`${record.id}|${record.hook}|${record.at}`, record);
    }
    for (const part of Array.isArray(row.message?.content) ? row.message.content : []) {
      if (part?.type === 'tool_result') ran.set(part.tool_use_id, !isNotRun(part));
    }
  }
  const all = [...records.values()];
  return all.map(({ at, id, hook, tool, limitMs }) => {
    const same = preToolUse.filter((h) => takes(h.matcher, tool) && h.timeout * 1000 === limitMs).map((h) => h.name);
    const cancelled = all.filter((r) => r.id === id && r.limitMs === limitMs).length;
    // One hook alone has this limit, or as many were cancelled as have it: then the names are safe to print.
    const likely = same.length === 1 || cancelled === same.length ? same : [];
    return { at, hook, tool, limitMs, ran: ran.get(id) ?? null, likely };
  });
}

/** The PreToolUse registrations of a settings file, flat, named by their script. */
export function preToolUseOf(settingsFile) {
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  return (settings.hooks?.PreToolUse ?? []).flatMap((group) => (group.hooks ?? []).map((h) => {
    const text = [h.command, ...(h.args ?? [])].join(' ');
    return { name: /([\w-]+)\.(?:mjs|js|ps1|py|sh)\b/.exec(text)?.[1] ?? String(h.type), matcher: group.matcher, timeout: h.timeout };
  }));
}

/** Calls `onLine` for every line of a file, without holding the whole file. */
function eachLine(file, onLine) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    const decoder = new StringDecoder('utf8');
    // The open line is a list of pieces, joined once at its end: a very long line is scanned one time.
    let open = [];
    for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) {
      const parts = decoder.write(buf.subarray(0, n)).split('\n');
      open.push(parts[0]);
      for (let i = 1; i < parts.length; i++) {
        onLine(open.join(''));
        open = [parts[i]];
      }
    }
    const last = open.join('');
    if (last) onLine(last);
  } finally {
    closeSync(fd);
  }
}

function transcripts(dir, sinceMs, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) transcripts(full, sinceMs, out);
    else if (entry.name.endsWith('.jsonl') && statSync(full).mtimeMs >= sinceMs) out.push(full);
  }
  return out;
}

/** An own copy of a text: a line cut from a read block, or a match cut from that line, keeps the whole block of 1 MB in memory (4 GB on 2026-12-28). */
const ownCopy = (text) => Buffer.from(text, 'utf8').toString('utf8');

/** True for a `hook_cancelled` record from before the window. False for any other line, and for a record whose time cannot be read. */
function isOldRecord(line, sinceMs) {
  try {
    const row = JSON.parse(line);
    return row.attachment?.type === 'hook_cancelled' && Date.parse(row.timestamp) < sinceMs;
  } catch { return false; }
}

/**
 * The cancelled PreToolUse hooks since `sinceMs`, from every transcript under `<home>/.claude/projects`. Every kept line is an own copy (ownCopy).
 * An old record stays only when its call has a record inside the window in the same file: the number of records of a call decides its names.
 */
export function cancelledSince(home, sinceMs, preToolUse) {
  const lines = [];
  for (const file of transcripts(join(home, '.claude', 'projects'), sinceMs)) {
    const found = [];
    eachLine(file, (cut) => {
      if (!cut.includes('hook_cancelled')) return;
      const line = ownCopy(cut);
      found.push({ line, id: /"toolUseID":"([^"]+)"/.exec(line)?.[1], old: isOldRecord(line, sinceMs) });
    });
    const ids = new Set(found.filter((f) => f.id && !f.old).map((f) => f.id));
    for (const f of found) if (!f.old || ids.has(f.id)) lines.push(f.line);
    if (!ids.size) continue;
    eachLine(file, (cut) => {
      if (cut.includes('"tool_result"') && [...ids].some((id) => cut.includes(id))) lines.push(ownCopy(cut));
    });
  }
  return cancelledHooks(lines, preToolUse).filter((row) => Date.parse(row.at) >= sinceMs);
}
