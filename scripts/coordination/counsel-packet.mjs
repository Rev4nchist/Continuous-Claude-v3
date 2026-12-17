#!/usr/bin/env node
/**
 * counsel-packet -- builds the packet file for the T3 counsel session (card counsel-package). The /counsel-package skill calls it.
 * The script, not the model, inlines the diff, so no diff text passes through model output.
 *
 * Usage: node scripts/coordination/counsel-packet.mjs --choice <choice.json>
 *        node scripts/coordination/counsel-packet.mjs --mark-sent [<packet name> ...]   (turns the prepared rows of the newest build, or the named packets, into sent rows; the row keeps the build time)
 *   choice.json: { cards: [card ids], lens: "Suggested" | "Red team" | "Code and tests" | "Architecture and plan", depth: "Full diff inline" | "Risk files only" | "Summary and file list" | "Plan and evidence only" }
 * It prints progress lines and ends with one paste line per packet: /counsel <full path>. Exit 0 when it wrote a packet, 1 when it refused, 2 for a usage error.
 *
 * Order (all or nothing): resolve the cards, refuse a credential or answer-key path, build each packet in memory, split per card over the cap, write each packet to a scratch
 * folder, run the scans on the scratch files (strict listed-id scan on the prose, gate listed-id scan on the diff, secret scan on the whole file), then create the final file
 * with the exclusive flag (an existing name is an error) and only then append one "prepared" row per packet to the send record. A failed scan leaves no packet and no row.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lensFor } from './counsel-candidates.mjs';
import { readRows } from './seat-facts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const FORBIDDEN_PATH = /(^|\/)\.env(\.[\w-]+)?$|(^|\/)\.ssh\/|credentials|\.pem$|\bid_(rsa|ed25519)\b|(^|\/)scripts\/eval\/|answer-key|(^|\/)\.aws\/|(^|\/)\.azure\//i;
const DOC_FILE = /\.md$|^docs\//;
const KIND = { 'Red team': 'redteam', 'Code and tests': 'redteam', 'Architecture and plan': 'plan', Premortem: 'premortem' };

const LENSES = ['Suggested', ...Object.keys(KIND)];
const DEPTHS = ['Full diff inline', 'Risk files only', 'Summary and file list', 'Plan and evidence only'];
/** An option label of the skill as the choice value: no "(Recommended)" ending, "Suggested per card" is "Suggested". */
const normOption = (s) => String(s ?? '').replace(/\s*\(Recommended\)\s*$/i, '').trim().replace(/^Suggested per card$/i, 'Suggested');
const CARD_ID = /^[a-z0-9][a-z0-9._-]*$/i;
/** The return kind of one card under the chosen lens. */
const kindOfCard = (card, choice) => KIND[choice.lens === 'Suggested' ? (card.lens ?? 'Code and tests') : choice.lens] ?? 'redteam';

/** The text for the listed-id scan: the card's own head is a placeholder (its digit runs are not ids; the packet keeps the real head). Every other hex word reaches the scan. */
const forScan = (text, heads = []) => heads.reduce((t, h) => (h ? t.split(h).join('HEXHEAD') : t), String(text));

const posix = (p) => p.replaceAll('\\', '/');

/** { date, hhmm } of an instant in Central time. */
function central(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}${p.minute}`, label: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${p.timeZoneName}` };
}

/** The diff blocks of a combined diff, as [{ file, text }]. */
function diffBlocks(diff) {
  const blocks = [];
  for (const part of diff.split(/^(?=diff --git )/m)) {
    if (!part.trim()) continue;
    const m = /^diff --git a\/(.+?) b\//.exec(part);
    blocks.push({ file: m ? m[1] : '', text: part });
  }
  return blocks;
}

const slugOf = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function cardSection(card, depth, { riskOnly }) {
  const lines = [`### ${card.id}`, `Head: ${card.head}. Expected risk band: ${card.band}.`, '', card.summary ?? 'No summary written.', '', 'Files:', ...card.files.map((f) => `- ${f}`)];
  if (depth === 'Plan and evidence only') return { prose: lines.join('\n'), diff: '' };
  if (depth === 'Summary and file list') return { prose: lines.join('\n'), diff: '' };
  const blocks = diffBlocks(card.diff ?? '');
  const risk = new Set(card.riskFiles ?? card.files.filter((f) => !DOC_FILE.test(f) && !/(\.test\.|\.spec\.)/.test(f)));
  const keep = riskOnly || depth === 'Risk files only' ? blocks.filter((b) => risk.has(b.file)) : blocks;
  const dropped = blocks.filter((b) => !keep.includes(b)).map((b) => b.file);
  const diffText = keep.map((b) => b.text).join('\n');
  const tail = dropped.length ? ['', 'Files not shown in full (name only):', ...dropped.map((f) => `- ${f}`), card.nameStatus ? `Name-status:\n${card.nameStatus}` : ''] : [];
  return { prose: [...lines, ...tail].join('\n'), diff: `#### Diff of ${card.id}\n\n\`\`\`diff\n${diffText}\n\`\`\`` };
}

function render(cards, choice, ctx, { riskOnly }) {
  const lens = choice.lens === 'Suggested' ? [...new Set(cards.map((c) => c.lens ?? 'Code and tests'))].join(', ') : choice.lens;
  const kind = kindOfCard(cards[0], choice);
  const base = ctx.name.replace(/-packet\.md$/, '');
  const sections = cards.map((c) => cardSection(c, choice.depth, { riskOnly }));
  const prose = [
    `# Counsel packet: ${cards.map((c) => c.id).join(', ')}`,
    `Made by the Program Seat on ${ctx.label}. Input file: do not edit it.`,
    '',
    `Lens: ${lens}. Return kind: ${kind}. Bench: the four-model counsel bench (Gemini 4 Neon high as chair, codex_2 gpt-6.3-astra xhigh, ClaudeMax Opus 5.5 xhigh, ClaudeMax Fable 5.2 xhigh). Depth: ${choice.depth}.`,
    '',
    '## What changed',
    ...sections.map((s) => s.prose),
    '',
    '## Evidence',
    ...cards.map((c) => `### ${c.id}\n${c.evidence ?? 'No evidence file.'}`),
    '',
    '## Known and accepted, do not report',
    '- Files and rows named in the evidence above as accepted by the seat.',
    '',
    '## Work in progress, do not report',
    '- Other open card branches of the fork. Report only what is in this packet.',
    '',
    '## Answer contract',
    '- Verdict: GO, GO with follow-up, or HOLD.',
    '- Each finding is a TIGER (real risk), a PAPER TIGER (looks scary, is fine) or an ELEPHANT (nobody says it), with file and line.',
    '- Add one end-to-end check design for the riskiest change.',
    `- Write the result brief to \`${base}-result.md\` in the same folder. It starts with a header block, one field per line (Kind, Target, Reviewed-At-SHA, Summary), with \`Dave-Reviewed: pending\` on its own line, then a blank line. The Summary line is one plain line of at most 400 characters: it is the DM line, and Dave's approval covers it.`,
    `- Return it with \`node scripts/coordination/t3-to-seat.mjs --kind ${kind} --file .claudedocs/adversarial/${base}-result.md\`. Stop before you run it: Dave sends it. When Dave says "send to seat", ask him the approval question with AskUserQuestion (the first try to change the line to yes names the exact question), change the line to yes only after his tap, then run the command.`,
    '- Standing rules: one pass, read-only, no listed ids, no credentials, no delegate loops.',
  ].join('\n');
  const diff = sections.map((s) => s.diff).filter(Boolean).join('\n\n');
  return { prose, diff, text: diff ? `${prose}\n\n## Diff\n\n${diff}\n` : `${prose}\n` };
}

/** Build, scan and write the packet files. deps: { outDir, sendsFile, now, capBytes, resolveCard, scanListed, secretScan }. */
export async function buildPacket(choice, deps) {
  const fail = (error) => ({ ok: false, error, files: [], pasteLines: [] });
  const ids = choice.cards ?? [];
  if (!ids.length) return fail('no cards chosen');
  choice = { ...choice, lens: normOption(choice.lens), depth: normOption(choice.depth) };
  if (!LENSES.includes(choice.lens)) return fail(`unknown lens: ${String(choice.lens).slice(0, 60)}`);
  if (!DEPTHS.includes(choice.depth)) return fail(`unknown depth: ${String(choice.depth).slice(0, 60)}`);
  const badId = ids.find((id) => typeof id !== 'string' || !CARD_ID.test(id));
  if (badId !== undefined) return fail(`bad card id: ${String(badId).slice(0, 60)}`);
  const cards = [];
  for (const id of ids) {
    const c = await deps.resolveCard(id);
    if (!c) return fail(`card not found: ${id}`);
    if (c.stop) return fail(c.stop);
    const bad = c.files.find((f) => FORBIDDEN_PATH.test(posix(f)));
    if (bad) return fail(`refused path in ${id}: ${bad}`);
    c.lens ??= lensFor(c.files, c.band);
    cards.push(c);
  }
  // A card whose own text or diff hits a listed-id scan is dropped, with a printed line; the others still build.
  const dropped = [];
  const live = [];
  const cardScratch = mkdtempSync(path.join(tmpdir(), 'counsel-card-'));
  try {
    for (const c of cards) {
      const section = cardSection(c, choice.depth, { riskOnly: false });
      const proseFile = path.join(cardScratch, `${c.id}.prose.txt`);
      const diffFile = path.join(cardScratch, `${c.id}.diff.txt`);
      const headFile = path.join(cardScratch, `${c.id}.head.txt`);
      writeFileSync(proseFile, forScan(`${section.prose}\n${c.evidence ?? ''}`, [c.head]));
      writeFileSync(diffFile, section.diff || '(no diff)'); // only the diff this depth puts in the packet
      writeFileSync(headFile, String(c.head));
      if ((await deps.scanListed(headFile, { gateOnly: true })) !== 0) dropped.push({ id: c.id, reason: 'listed-id scan hit in its head' });
      else if ((await deps.scanListed(proseFile, { gateOnly: false })) !== 0) dropped.push({ id: c.id, reason: 'listed-id scan hit in its text' });
      else if ((await deps.scanListed(diffFile, { gateOnly: true })) !== 0) dropped.push({ id: c.id, reason: 'listed-id scan hit in its diff' });
      else live.push(c);
    }
  } finally { rmSync(cardScratch, { recursive: true, force: true }); }
  if (!live.length) return fail(`no card left, every card was dropped: ${dropped.map((d) => `${d.id} (${d.reason})`).join('; ')}`);
  cards.splice(0, cards.length, ...live);
  const { date, hhmm, label } = central(deps.now);
  const nameFor = (slug) => `${date}-counsel-${hhmm}-${slugOf(slug)}-packet.md`;
  const cap = deps.capBytes;
  // One packet per return kind (the packet tells the reviewer one kind); over the cap, one per card; one card over the cap, risk files in full only.
  const byKind = new Map();
  for (const c of cards) { const k = kindOfCard(c, choice); if (!byKind.has(k)) byKind.set(k, []); byKind.get(k).push(c); }
  const slugFor = (list, k) => (list.length === 1 ? list[0].id : byKind.size > 1 ? `batch-${k}` : 'batch');
  const groups = [];
  for (const [k, list] of byKind) {
    const probe = render(list, choice, { name: nameFor(slugFor(list, k)), label }, { riskOnly: false });
    if (Buffer.byteLength(probe.text) > cap && list.length > 1) for (const c of list) groups.push({ k, cards: [c] });
    else groups.push({ k, cards: list });
  }
  const usedNames = new Set();
  const packets = groups.map((g, gi) => {
    let name = nameFor(slugFor(g.cards, g.k));
    if (usedNames.has(name)) name = name.replace(/-packet\.md$/, `-${gi + 1}-packet.md`);
    usedNames.add(name);
    let r = render(g.cards, choice, { name, label }, { riskOnly: false });
    if (Buffer.byteLength(r.text) > cap) r = render(g.cards, choice, { name, label }, { riskOnly: true });
    return { name, cards: g.cards, ...r };
  });
  mkdirSync(deps.outDir, { recursive: true });
  for (const p of packets) if (existsSync(path.join(deps.outDir, p.name))) return fail(`packet name exists: ${p.name}`);
  // Scans on scratch files. The final file does not exist yet.
  const scratch = mkdtempSync(path.join(tmpdir(), 'counsel-scratch-'));
  try {
    for (const p of packets) {
      const proseFile = path.join(scratch, `${p.name}.prose.txt`);
      const diffFile = path.join(scratch, `${p.name}.diff.txt`);
      const allFile = path.join(scratch, `${p.name}.all.txt`);
      writeFileSync(proseFile, forScan(p.prose, p.cards.map((c) => c.head)));
      writeFileSync(diffFile, p.diff || '(no diff)');
      writeFileSync(allFile, p.text);
      if ((await deps.scanListed(proseFile, { gateOnly: false })) !== 0) return fail(`listed-id scan hit in the prose of ${p.name}: no packet written`);
      if ((await deps.scanListed(diffFile, { gateOnly: true })) !== 0) return fail(`listed-id scan hit in the diff of ${p.name}: no packet written`);
      if ((await deps.secretScan(allFile)) !== 0) return fail(`secret scan hit in ${p.name}: no packet written`);
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  const files = [];
  const rows = [];
  const undo = () => { for (const f of files) { try { unlinkSync(f); } catch { /* gone */ } } };
  try {
    for (const p of packets) {
      const file = path.join(deps.outDir, p.name);
      writeFileSync(file, p.text, { flag: 'wx' });
      files.push(file);
      rows.push({ at: deps.now.toISOString(), state: 'prepared', packet: p.name, cards: p.cards.map((c) => c.id), heads: Object.fromEntries(p.cards.map((c) => [c.id, c.head])), lens: choice.lens, kind: KIND[choice.lens] ?? 'suggested', depth: choice.depth, bytes: Buffer.byteLength(p.text), scans: { listed: 'clean', secret: 'clean' }, dropped: dropped.map((d) => d.id) });
    }
    mkdirSync(path.dirname(deps.sendsFile), { recursive: true });
    appendFileSync(deps.sendsFile, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  } catch (e) {
    undo();
    return fail(e.code === 'EEXIST' ? 'packet name exists: a packet of this call was removed' : `write failed, packets of this call removed: ${e.message}`);
  }
  const pasteLines = [...dropped.map((d) => `Dropped: ${d.id} (${d.reason}); it is not in the packet`), ...cards.map((c) => c.note).filter(Boolean), ...files.map((f) => `Packet written: ${posix(f)} (${rows[files.indexOf(f)].bytes} bytes, scans clean)`), ...files.map((f) => `/counsel ${posix(f)}`)];
  return { ok: true, files, pasteLines, dropped };
}

/** Turn the prepared rows of the newest build into "sent" rows. The rows of one build share their time. */
export function markSent(sendsFile, now, names = []) {
  if (!existsSync(sendsFile)) return { ok: false, error: 'no send record' };
  const rows = [];
  for (const line of readFileSync(sendsFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object') rows.push(r); } catch { /* skip */ }
  }
  const sent = new Set(rows.filter((r) => r.state === 'sent' && r.packet).map((r) => r.packet));
  const waiting = rows.filter((r) => r.state === 'prepared' && r.packet && !sent.has(r.packet));
  const pick = names.length ? waiting.filter((r) => names.includes(r.packet)) : waiting.filter((r) => r.at === waiting[waiting.length - 1]?.at);
  if (!pick.length) return { ok: false, error: names.length ? 'none of the named packets waits for a paste' : 'no prepared packet waits for a paste' };
  const marks = pick.map((r) => ({ ...r, state: 'sent', sentAt: now.toISOString() }));
  appendFileSync(sendsFile, marks.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return { ok: true, packets: marks.map((r) => r.packet) };
}

// ---------- real seams ----------

const run = (cmd, args, opt = {}) => spawnSync(cmd, args, { encoding: 'utf8', cwd: REPO, ...opt });

/** The result lines of a test log: counts and pass or fail words. Timing and other numbers stay out, they only add noise and can trip the listed-id scan. */
export function evidenceExcerpt(text) {
  const noTiming = (l) => l.replace(/\s*\[?\b\d+(?:\.\d+)?\s*ms\]?/gi, '').trimEnd();
  const lines = String(text).split('\n').filter((l) => !/^\s*#?\s*duration(?:_ms)?\s*[:=]?\s*[\d.]+\s*(?:ms)?\s*$/i.test(l));
  const counts = lines.filter((l) => /^\s*#\s*(tests|pass|fail|skipped|todo|cancelled)\b/i.test(l));
  const fails = lines.filter((l) => !counts.includes(l) && (/^\s*not ok\b/.test(l) || /\b(FAIL|FAILED|failed)\b/.test(l)));
  const rest = lines.filter((l) => !counts.includes(l) && !fails.includes(l) && /\b(passed|PASS|GREEN|RED)\b/.test(l));
  // Counts and failures come first, so a long run of passing lines cannot push them out of the twelve lines.
  return [...counts, ...fails, ...rest].slice(0, 12).map(noTiming).join('\n');
}

const gitIn = (repo) => (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 128 * 1024 * 1024 });
const lines = (s) => s.split('\n').filter(Boolean);
const succeeds = (git, args) => { try { git(args); return true; } catch { return false; } };

/** The first-parent merges of fork/main whose subject ends with the card branch, newest first: [{ first, second }]. */
function cardMerges(git, id) {
  return lines(git(['log', 'fork/main', '--first-parent', '--merges', '-n', '400', '--format=%H%x09%P%x09%s']))
    .map((line) => line.split('\t'))
    .filter(([, , subject]) => (subject ?? '').endsWith(`/card/${id}`))
    .map(([, parents]) => { const [first, second] = (parents ?? '').split(' '); return { first, second }; })
    .filter((m) => m.first && m.second);
}

const tipOf = (git, id) => { try { return git(['rev-parse', '--verify', '-q', `fork/card/${id}`]).trim(); } catch { return null; } };

/** With no GO row: the branch head against fork/main, else the newest merge of the card branch. */
function headFromBranch(git, id) {
  const tip = tipOf(git, id);
  if (tip && succeeds(git, ['merge-base', 'fork/main', tip]) && lines(git(['diff', '--name-only', `fork/main...${tip}`])).length) return { head: tip, range: `fork/main...${tip}` };
  const [m] = cardMerges(git, id);
  return m ? { head: m.second, range: `${m.first}...${m.second}` } : null;
}

/** The newest GO head of the lane, never an older one: { head, range, note? } or { stop } with one line. */
function headFromGo(git, id, head) {
  const where = `the newest GO head ${head} of ${id}`;
  if (!succeeds(git, ['cat-file', '-e', `${head}^{commit}`])) return { stop: `${where} is not in this repo, so it is on no fork branch: fetch or push it first` };
  const branches = lines(git(['branch', '-r', '--contains', head, '--format=%(refname:short)'])).filter((b) => b.startsWith('fork/') && b !== 'fork/HEAD');
  if (!branches.length) return { stop: `${where} is on no fork branch: push it first` };
  const merged = succeeds(git, ['merge-base', '--is-ancestor', head, 'fork/main']);
  const m = merged ? cardMerges(git, id).find((x) => succeeds(git, ['merge-base', '--is-ancestor', head, x.second])) : null;
  if (merged && !m) return { stop: `${where} is already in fork/main and no merge of card/${id} holds it` };
  const tip = tipOf(git, id);
  const found = branches.find((b) => b !== 'fork/main') ?? branches[0];
  const note = tip && tip !== head ? `NOTE: the newest GO head of ${id} is ${head}, the tip of fork/card/${id} is ${tip}; the packet is built on the GO head, found on ${found}` : undefined;
  return { head, range: merged ? `${m.first}...${head}` : `fork/main...${head}`, note };
}

/** The GO rows of a lane, newest by time: the first one is the head counsel reviews. */
const newestGo = (rows, id) => rows.filter((r) => r.lane === id).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];

/** The card as the packet needs it. The head is the newest GO head of the lane; with no GO row it is the head of the card branch. { stop } means: build nothing. */
export function resolveCardIn(repo, id, { goRows = [] } = {}) {
  const git = gitIn(repo);
  const go = newestGo(goRows, id);
  const picked = go ? headFromGo(git, id, go.head) : headFromBranch(git, id);
  if (!picked || picked.stop) return picked;
  const { head, range, note } = picked;
  const files = lines(git(['diff', '--name-only', range]));
  if (!files.length) return null;
  const evDir = path.join(repo, '.claudedocs', `e2e-${id}`);
  let summary = null;
  let evidence = null;
  if (existsSync(evDir)) {
    const names = readdirSync(evDir);
    const body = names.find((n) => /pr-body\.md$/.test(n));
    if (body) summary = readFileSync(path.join(evDir, body), 'utf8').split('\n\n')[0];
    evidence = names.filter((n) => /(red|green)/i.test(n) && n.endsWith('.txt')).slice(0, 4).map((n) => `${n}:\n${evidenceExcerpt(readFileSync(path.join(evDir, n), 'utf8'))}`).join('\n\n') || null;
  }
  return { id, head, band: 'MID', files, diff: git(['diff', range]), nameStatus: git(['diff', '--name-status', range]).trim(), summary, evidence, ...(note ? { note } : {}) };
}

const realResolveCard = (id) => resolveCardIn(REPO, id, { goRows: readRows({ kind: 'go', lane: id }).map((e) => e.row) });

export const realScanListed = (file, { gateOnly }) => run(process.execPath, [path.join(HERE, 'scan-listed.mjs'), ...(gateOnly ? ['--gate-only'] : []), file]).status ?? 2;
const realSecretScan = (file) => {
  const r = run('gitleaks', ['dir', '--no-banner', '--redact', file]);
  return r.error ? 2 : (r.status ?? 2);
};

async function main(argv) {
  if (argv.includes('--mark-sent')) {
    const res = markSent(path.join(homedir(), '.claude', 'state', 'counsel', 'sends.jsonl'), new Date(), argv.filter((a) => a.endsWith('-packet.md')));
    if (!res.ok) { console.error(`counsel-packet: ${res.error}`); return 1; }
    console.log(`marked as sent: ${res.packets.join(', ')}`);
    return 0;
  }
  const i = argv.indexOf('--choice');
  if (i < 0 || !argv[i + 1]) { console.error('counsel-packet: usage: --choice <choice.json>'); return 2; }
  const choice = JSON.parse(readFileSync(argv[i + 1], 'utf8'));
  const { bandOf } = await import('../github/review-router.mjs');
  const config = JSON.parse(readFileSync(path.join(REPO, 'review-router.config.json'), 'utf8'));
  const res = await buildPacket(choice, {
    outDir: path.join(REPO, '.claudedocs', 'adversarial'),
    sendsFile: path.join(homedir(), '.claude', 'state', 'counsel', 'sends.jsonl'),
    now: new Date(), capBytes: 120 * 1024,
    resolveCard: (id) => { const c = realResolveCard(id); if (c && !c.stop) c.band = bandOf(c.files, config)?.band ?? 'MID'; return c; },
    scanListed: realScanListed, secretScan: realSecretScan,
  });
  if (!res.ok) { console.error(`counsel-packet: ${res.error}`); return 1; }
  for (const l of res.pasteLines) console.log(l);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`counsel-packet: ${e.message}`); process.exitCode = 2; });
}
