#!/usr/bin/env node
/**
 * review-status.mjs — is this PR safe to call "ready to merge"? Read-only. Reviewer: Greptile.
 *
 * Answers the question the PR review loop rule (pr-review-loop.md) asks, for the PR's CURRENT
 * head commit:
 *   - reviewed:   a check run from the Greptile GitHub App on the head SHA ended "success".
 *                 The app identity is the trust anchor: only Greptile can create that run.
 *                 A superseded review ends "neutral" ("Review was cancelled"): NOT a review.
 *   - summary:    Greptile now posts its summary as an ISSUE COMMENT (<!-- greptile_summary -->)
 *                 with the last reviewed commit and a confidence score. It counts only from the
 *                 author greptile-apps[bot] (type Bot) and only when its commit is the head (full
 *                 SHA, or a prefix of 7 or more characters). Fallback: the older block in the PR
 *                 body. People with write access can edit the comment and the body, and REST still
 *                 names the app as the comment author. So each counts only when every edit after
 *                 Greptile's newest one came from an app (GitHub Bot); a comment nobody edited counts.
 *                 The comment body and its edit history are read in ONE GraphQL query (REST only
 *                 finds candidates), so an edit between two requests cannot pair a new body with a
 *                 stale history. An edited Greptile comment counts only when EVERY editor is greptile-apps (Bot).
 *                 A usable summary names the head and has a score; anything else is UNAVAILABLE.
 *   - unresolved: review threads still open from any reviewer, from GraphQL isResolved
 *   - checks:     every other status and check run on the head SHA
 *   - mergeable:  GitHub's mergeable_state
 * ready = reviewed && confidence >= 4 && unresolved == 0 && checks green && mergeable "clean".
 *
 * READY v2 (P3b): the labels pick the bots that must have reviewed the head (see requiredBots):
 * review:deep = both; review:deep-held and review:coderabbit = CodeRabbit only; risk:docs alone = none;
 * no review:* and no risk:* label = Greptile only, as before. A draft PR is never READY.
 * A Greptile check that ended "failure" DID review (score under the bar): its summary is read and a
 * low score blocks. A check that ended "neutral" was cancelled by a newer push.
 *
 * CodeRabbit PR-bot reviews (`coderabbitai[bot]` on the head, with review content) count toward READY
 * when the labels require CodeRabbit (`review:coderabbit`, `review:deep` or `review:deep-held`). "Review skipped", "Review failed" and
 * rate-limit notices, and CLI/plugin output, never count. The summary comment is read only from the
 * newest comment with the "summarize by coderabbit.ai" marker, and counts only if no person edited it.
 * A notice counts only from that comment and only for the head: when it names a commit (link or SHA,
 * 7 or more characters) that commit must be the head, and only a notice with no commit falls back to
 * "newer than the head commit". A labelled
 * PR whose CodeRabbit review is missing because of such a notice reports coderabbitLimited (the
 * pr-loop mod maps it to LIMITED). A leftover CodeRabbit commit status alone does not grant READY.
 * Any review thread, from any reviewer, still counts as unresolved.
 *
 * The carry (PR D, Dave 2026-10-29): a CodeRabbit-required PR whose head has no review is still READY when the NEWEST CodeRabbit
 * review (of an earlier head) is Minor-only, the push since is 30 lines or fewer over the PR's own files, and the PR body holds a
 * `CLI fix review: <from>..<head> clean` line from cr-fix.mjs for that range (see carryBlockers). Every other READY item
 * applies. The carry source is the newest CodeRabbit review object, or a clean round that left only the trusted summary comment
 * (newestCodeRabbitRound); a review with no "Actionable comments posted" sentence counts 0 inline comments and its body is still read.
 * Result field `coderabbitCarried`: { from, deltaLines } or null; `coderabbitCarryBlockers`: the strings that stopped the carry (not
 * reasons; the non-JSON output lists them under the reasons); `coderabbitReviewedHead` stays false. A missing input or
 * a failed read is "not eligible", never exit 2. `--fixture <file>` evaluates saved inputs with no gh call (the result says
 * `fixture: true`); it is for the end-to-end check and is never used by land-pr.ps1.
 * The carry runs before a "Review skipped" notice is read: a skip blocks READY only when no carry applies, and a carried head reports
 * `coderabbitLimited: false`. A "Review failed" notice and a rate limit never carry. CodeRabbit rounds are ordered by the reviewed
 * commit (its place in the PR commit list, `commits[].sha`); a summary comment's updated_at only breaks a tie (see compareRounds).
 *
 * P4b proof gate (DW-102): the PR BODY must name one proof type and show RED and GREEN evidence, and the
 * GREEN line must name the head (see PROOF_TYPES and pr-review-loop.md "Proof in the PR body"). Missing,
 * unknown or incomplete proof is a reason. Exempt: a Dependabot PR (the signed-bot rule above) and a
 * `docs` PR that the review router classed docs on this head. Runs only for the repos in PROOF_REPOS.
 * Result field `proof`: { required, type, status, problems }.
 *
 * Usage: node scripts/github/review-status.mjs <pr-number> [--repo owner/name] [--json]
 * Exit 0 = ready, 1 = not ready (reasons listed), 2 = could not determine.
 * Uses `gh api`; set GH_CONFIG_DIR for the repo's account (default: ~/.config/gh-personal when it
 * exists, else gh's own default login).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const pr = Number(args.find((a) => /^\d+$/.test(a)));
const repo = opt('--repo', 'Rev4nchist/Continuous-Claude-v3');
const [owner, name] = repo.split('/');
// gh-personal routes the Rev4nchist account on machines with two GitHub logins
// (docs/github/auth-routing.md). Where it does not exist, gh's own default login is the account.
const ghPersonal = path.join(os.homedir(), '.config', 'gh-personal');
const ghConfigDir = process.env.GH_CONFIG_DIR || (existsSync(ghPersonal) ? ghPersonal : undefined);
const env = { ...process.env, ...(ghConfigDir ? { GH_CONFIG_DIR: ghConfigDir } : {}) };

function gh(apiArgs) {
  return JSON.parse(execFileSync('gh', ['api', ...apiArgs], { encoding: 'utf8', env, maxBuffer: 32 * 1024 * 1024 }));
}

/** The Greptile GitHub App, by slug. A check run's app cannot be forged by a user account. */
export const GREPTILE_APP = 'greptile-apps';
export const MIN_CONFIDENCE = 4;
const isGreptileRun = (c) => c?.app?.slug === GREPTILE_APP;
const isCodeRabbitStatus = (s) => /coderabbit/i.test(s?.context || '');

/** The CodeRabbit GitHub App login. CLI output cannot forge this identity. */
export const CODERABBIT_LOGIN = 'coderabbitai[bot]';
export function pullLabelNames(pull) {
  return (pull?.labels || []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean);
}

/** Shown in `routing.held` while a PR carries review:deep-held. Not a blocking reason. */
export const DEEP_HELD_NOTE = 'deep review held (Apex billing, D3)';

/**
 * READY v2: which bots must have reviewed the head, from the PR labels. First match wins:
 *   review:deep          Greptile AND CodeRabbit (a person upgrading a held PR wins over review:deep-held)
 *   review:deep-held     CodeRabbit only; `held` carries the note
 *   review:coderabbit    CodeRabbit only
 *   review:none          no bot (the PR checkpoint chose it; verifiedBots also needs the router state of the head)
 *   risk:docs, alone    no bot review (any other risk:* label next to it keeps Greptile)
 *   anything else        Greptile only: the rule every PR had before the router labels existed
 * `source` is 'default' only when the PR has no review:* and no risk:* label at all. A risk:* label
 * with no review:* label (for example risk:normal) is not specified by the router; Greptile stays
 * required there, so a half-labelled PR can never become READY with less review than before.
 */
export function requiredBots(labels, greptileAuto = true) {
  const need = labelBots(labels);
  // Greptile off (main's .greptile/config.json has autoReview []): Greptile never reviews by itself, so a
  // path that would wait for it needs CodeRabbit instead (Dave, 2026-10-26).
  if (greptileAuto || !need.greptile) return need;
  return { ...need, greptile: false, coderabbit: true };
}

/**
 * Greptile reviews by itself unless autoReview is an empty list. A missing file or key means the
 * dashboard default (it reviews); anything that is not an array keeps the stricter rule.
 */
export function greptileAutoFrom(config) {
  const v = config?.autoReview;
  return !(Array.isArray(v) && v.length === 0);
}

function labelBots(labels) {
  const names = labels || [];
  const has = (n) => names.includes(n);
  const risks = names.filter((n) => n.startsWith('risk:'));
  const routed = names.some((n) => n.startsWith('review:') || n.startsWith('risk:'));
  const pick = (greptile, coderabbit, held = null) => ({ greptile, coderabbit, held, source: 'labels' });
  if (has('review:deep')) return pick(true, true);
  if (has('review:deep-held')) return pick(false, true, DEEP_HELD_NOTE);
  if (has('review:coderabbit')) return pick(false, true);
  if (has('review:none')) return pick(false, false);
  if (risks.length > 0 && risks.every((n) => n === 'risk:docs')) return pick(false, false);
  return { ...pick(true, false), source: routed ? 'labels' : 'default' };
}

/**
 * The reviewer rule of a repo that is not the CCv3 repo (lane app-pr-ready-land, seat ruling 2026-11-30). 'none' only when the CCv3
 * checkout's review-router.config.json lists the repo in appRepos with the literal reviewers value "none" (every new app: Dave, 2026-12-27).
 * Everything else is 'greptile', the rule every PR had: no config, a bad shape, another value, two spellings of the repo, the CCv3 repo.
 */
export function appReviewersOf(config, repoName) {
  const want = String(repoName ?? '').toLowerCase();
  if (!want || PROOF_REPOS.has(want)) return 'greptile';
  const all = config?.appRepos;
  if (!all || typeof all !== 'object' || Array.isArray(all)) return 'greptile';
  const hits = Object.keys(all).filter((k) => k.toLowerCase() === want);
  if (hits.length !== 1) return 'greptile';
  return all[hits[0]]?.reviewers === 'none' ? 'none' : 'greptile';
}
const APP_NONE_NEED = Object.freeze({ greptile: false, coderabbit: false, held: null, source: 'app-config' });

// ---------- card factory-repo-contract: the per-repo contract of a repo that is not the CCv3 repo ----------
// appRepos["owner/name"] holds every field below and nothing else. A missing or bad field refuses the whole contract (fail closed).
//   remote           the git remote name of the app clone (the land step uses it)
//   required_checks  the github-actions job names that must end success on the head
//   reviewers        'none' or 'greptile' (appReviewersOf)
//   cli_review       whether pre-pr app mode runs the CodeRabbit CLI (card factory-prepr-app-mode)
//   migrations       'none', or { dir, db_url_env, applied_table } (card factory-migration-gate). db_url_env is a variable NAME, never a url.
// A database variable of the harness is refused: an app never reads the harness database.
const HARNESS_DB_ENVS = ['CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'OPC_POSTGRES_URL'];
const matches = (value, re) => typeof value === 'string' && re.test(value);
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (value, keys) => isPlainObject(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const isRelativeDir = (v) => matches(v, /^[\w.-]+(\/[\w.-]+)*$/) && !v.split('/').some((part) => part === '.' || part === '..');
const isMigrationRule = (v) => v === 'none' || (sameKeys(v, ['dir', 'db_url_env', 'applied_table']) && isRelativeDir(v.dir)
  && matches(v.db_url_env, /^[A-Z][A-Z0-9_]*$/) && !HARNESS_DB_ENVS.includes(v.db_url_env) && matches(v.applied_table, /^[a-z_]\w*(\.[a-z_]\w*)?$/));
const isJobList = (v) => Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === 'string' && n.trim() !== '') && new Set(v).size === v.length;
const CONTRACT_FIELDS = Object.freeze({
  remote: (v) => matches(v, /^[A-Za-z0-9][\w.-]*$/),
  required_checks: isJobList,
  reviewers: (v) => v === 'none' || v === 'greptile',
  cli_review: (v) => typeof v === 'boolean',
  migrations: isMigrationRule,
});

/** Why an appRepos entry is no contract, or null. */
function contractProblem(entry) {
  if (!isPlainObject(entry)) return 'the appRepos entry is not an object';
  const unknown = Object.keys(entry).filter((k) => !Object.hasOwn(CONTRACT_FIELDS, k));
  if (unknown.length > 0) return `unknown field(s): ${unknown.join(', ')}`;
  const bad = Object.keys(CONTRACT_FIELDS).filter((k) => !CONTRACT_FIELDS[k](entry[k]));
  return bad.length > 0 ? `missing or bad field(s): ${bad.join(', ')}` : null;
}

/** { contract, problem } for `repoName` in `config`: exactly one of the two is null. The CCv3 repo has no app contract. */
export function appContractOf(config, repoName) {
  const want = String(repoName ?? '').toLowerCase();
  const refused = (problem) => ({ contract: null, problem });
  if (!want || PROOF_REPOS.has(want)) return refused('not an app repo');
  const all = config?.appRepos;
  const hits = isPlainObject(all) ? Object.keys(all).filter((k) => k.toLowerCase() === want) : [];
  if (hits.length !== 1) return refused(hits.length === 0 ? 'no appRepos entry' : 'two appRepos keys name this repo');
  const problem = contractProblem(all[hits[0]]);
  return problem ? refused(problem) : { contract: all[hits[0]], problem: null };
}

export function needsCodeRabbitReview(labels) {
  return requiredBots(labels).coderabbit;
}

const ROUTER_COMMENT_MARKER = '<!-- review-router -->';
// `\x3C` is `<`: a regex literal that starts with `<!--` stops Semgrep's JS parser (HTML-like comment).
// Attributes after the head: `pathway=` and `pclass=` are read below (PR checkpoint); others (`held=apex_d3`) are ignored here.
const ROUTER_STATE_RE = /\x3C!--\s*review-router-state class=(\w+) head=([0-9a-f]{40})((?:\s+\w+=\w+)*)\s*-->/;
export const ROUTER_UNVERIFIED_NOTE = 'the review router has not classified this head; Greptile stays required';
export const ROUTER_NONE_UNVERIFIED_NOTE = 'the router has not classified this head; re-run the router workflow';
export const DOCS_NOT_ROUTED_NOTE = 'risk:docs is the only risk label, but the review router classed this head above docs; Greptile stays required';
export const CLASS_RAISED_NOTE = 'class raised after the checkpoint (review:none was chosen at a lower class). Call pr_checkpoint {pr}: it asks Dave whether to return the PR to draft and pick again';
const PATHWAYS = new Set(['none', 'coderabbit', 'both']);

/**
 * The review router's saved state: only a github-actions[bot] comment that starts with the
 * marker counts (lowest id), so a pasted or forged marker is ignored. null when there is none.
 * pathway and pclass (the PR checkpoint's choice and class) are null when absent or not on the list.
 */
export function routerState(comments) {
  const own = (comments || [])
    .filter((c) => c?.user?.login === 'github-actions[bot]' && c?.user?.type === 'Bot' && String(c?.body ?? '').startsWith(ROUTER_COMMENT_MARKER))
    .sort((a, b) => a.id - b.id)[0];
  const m = own ? String(own.body).match(ROUTER_STATE_RE) : null;
  if (!m) return null;
  const attrs = Object.fromEntries([...m[3].matchAll(/(\w+)=(\w+)/g)].map((a) => [a[1], a[2]]));
  return {
    class: m[1], head: m[2],
    pathway: PATHWAYS.has(attrs.pathway) ? attrs.pathway : null,
    pclass: Object.hasOwn(RISK_RANK, attrs.pclass) ? attrs.pclass : null,
  };
}

/**
 * Labels may only RELAX review (drop Greptile) when the router classified the current head. A
 * stale label (a raise that failed after a push) or a label with no router state keeps Greptile.
 */
// Same order as review-router.mjs RANK. A risk:* label above the router's saved class was added by a
// person after the router ran; the router has not routed it yet.
const RISK_RANK = { docs: 0, normal: 1, high: 2, steering: 3, infra: 4, r3: 5 };
export const ROUTER_BEHIND_LABEL_NOTE = 'a risk label is higher than the class the review router saved; Greptile stays required until the router routes it';

const rankOf = (cls) => RISK_RANK[cls] ?? -1;
export const NONE_BEHIND_LABEL_NOTE = 'a risk label is higher than the class the review router saved; the router has not routed it yet';

/**
 * review:none wants no bot. READY still needs the router state of THIS head (a missing state means a stale or
 * absent classification), no risk label above the saved class, and, for pathway none, a class that has not risen
 * above the class at the checkpoint. Each problem is a reason; none of them asks a bot for a review.
 */
export const NONE_NO_CHECKPOINT_NOTE = 'review:none has no saved checkpoint (pathway=none) on this head; call pr_checkpoint {pr} or re-run the router workflow';

function noneBlockers(labels, state, head) {
  if (!state || state.head !== head) return [ROUTER_NONE_UNVERIFIED_NOTE];
  // Fail closed: review:none skips every bot only when the router saved the checkpoint itself.
  if (state.pathway !== 'none' || !state.pclass) return [NONE_NO_CHECKPOINT_NOTE];
  const top = Math.max(-1, ...(labels || []).filter((n) => n.startsWith('risk:')).map((n) => rankOf(n.slice(5))));
  return [
    ...(top > rankOf(state.class) ? [NONE_BEHIND_LABEL_NOTE] : []),
    ...(rankOf(state.class) > rankOf(state.pclass) ? [CLASS_RAISED_NOTE] : []),
  ];
}

export function verifiedBots(labels, comments, head, greptileAuto = true) {
  const state = routerState(comments);
  // G1: the router saved pathway=both (a person chose Greptile too): Greptile stays required, and the CodeRabbit need of auto off stays. Any head: never relaxes.
  const base = requiredBots(labels, greptileAuto);
  const need = state?.pathway === 'both' ? { ...base, greptile: true } : base;
  if (need.greptile) return need;
  if ((labels || []).includes('review:none') && !need.coderabbit) return { ...need, blockers: noneBlockers(labels, state, head) };
  // Greptile on: the fallback is Greptile. Greptile off: CodeRabbit, with the note naming it.
  const keep = (note) => (greptileAuto
    ? { ...need, greptile: true, unverified: note }
    : { ...need, coderabbit: true, unverified: note.replace('Greptile stays required', 'CodeRabbit is required') });
  if (!state || state.head !== head) return keep(ROUTER_UNVERIFIED_NOTE);
  const top = Math.max(-1, ...(labels || []).filter((n) => n.startsWith('risk:')).map((n) => RISK_RANK[n.slice(5)] ?? -1));
  if (top > (RISK_RANK[state.class] ?? -1)) return keep(ROUTER_BEHIND_LABEL_NOTE);
  // No bot asked and no review:none (the none path returned above): a lone risk:docs. It relaxes review only for a head the router classed docs.
  // A label swap to risk:docs on a higher class would otherwise land with no review (aegis M1, 2026-11-03).
  if (!need.coderabbit && state.class !== 'docs') return keep(DOCS_NOT_ROUTED_NOTE);
  return need;
}

export const isCodeRabbitUser = (u) => u?.login === CODERABBIT_LOGIN && u?.type === 'Bot';

const LIMIT_WARNING = /Review limit reached/i;
/** Notice headings seen on live PRs, e.g. "> ## Review skipped" (#155). A notice is never a review. */
const NOTICE_HEADING = /^[>\s]*#{1,6}\s*(Review skipped|Review failed|Rate limit(?:ed| exceeded)?|Review limit reached)\b/im;
const NOTICE_PLAIN = /^[>\s]*(Review failed)\s*[-\u2013:]/im;

/** 'skipped', 'failed' or 'rate limited' when the CodeRabbit comment is a notice, else null. */
export function codeRabbitNotice(body) {
  const text = String(body ?? '');
  const m = NOTICE_HEADING.exec(text) || NOTICE_PLAIN.exec(text);
  if (m) {
    const w = m[1].toLowerCase();
    return w.includes('skipped') ? 'skipped' : w.includes('failed') ? 'failed' : 'rate limited';
  }
  return LIMIT_WARNING.test(text) ? 'rate limited' : null;
}

/**
 * Minutes until CodeRabbit's next included review, read from a limit notice ("Next included review available
 * in 12 minutes", "Please wait 12 minutes"). Hours and seconds are folded in; any seconds round up one minute.
 * Null when the text has no figure. Best effort: the wording is CodeRabbit's, so a new wording gives null,
 * never a wrong number.
 */
export function codeRabbitRetryMinutes(body) {
  const phrase = /(?:available\s+in|please\s+wait(?:\s+for)?|try\s+again\s+in|retry\s+in)\s+([^.\n<]{1,60})/i.exec(String(body ?? ''));
  if (!phrase) return null;
  const part = (unit) => Number(new RegExp(`(\\d+)\\s*${unit}`, 'i').exec(phrase[1])?.[1] ?? 0);
  const total = part('hours?') * 60 + part('minutes?') + (part('seconds?') > 0 ? 1 : 0);
  return total > 0 ? total : null;
}

/**
 * The minutes still left of a figure written at `writtenMs`. Null once the wait has passed, so no alert states a
 * wait that is over. A source with no date (writtenMs 0) keeps its figure as written. Null stays null.
 */
export function minutesLeft(minutes, writtenMs, nowMs) {
  if (minutes === null || !writtenMs) return minutes;
  const left = minutes - Math.floor((nowMs - writtenMs) / 60_000);
  return left > 0 ? left : null;
}

// Case-insensitive and whitespace-tolerant, so a wording or spacing change by CodeRabbit does not expose the block. The start pattern
// refuses a comment that says "end of", so it never matches the end marker.
const IN_PROGRESS_START = /<!--(?![^>]*\bend\s+of\b)[^>]*?review\s+in\s+progress\s+by\s+coderabbit[^>]*?-->/i;
const IN_PROGRESS_END = /<!--[^>]*?\bend\s+of\b[^>]*?review\s+in\s+progress\s+by\s+coderabbit[^>]*?-->/i;

/**
 * The summary text without its in-progress blocks. CodeRabbit writes "between <base> and <head>" at review START, inside
 * `review in progress` ... `end of auto-generated comment: review in progress`, so that range is no proof a review finished.
 * A start marker with no end marker drops the rest of the text (fail closed).
 */
function withoutInProgress(text) {
  let rest = String(text ?? '');
  let kept = '';
  for (let start = IN_PROGRESS_START.exec(rest); start !== null; start = IN_PROGRESS_START.exec(rest)) {
    kept += rest.slice(0, start.index);
    const after = rest.slice(start.index + start[0].length);
    const end = IN_PROGRESS_END.exec(after);
    if (end === null) return kept;
    rest = after.slice(end.index + end[0].length);
  }
  return kept + rest;
}

/**
 * Summary comment on the PR naming the reviewed head. The commit comes from summaryCoveredCommit (the coverage marker of kind
 * reviewed wins, the last "between" is the fallback), read outside any in-progress block.
 */
export function summaryCoversHead(body, head) {
  const text = String(body ?? '');
  if (codeRabbitNotice(text)) return false;
  return summaryCoveredCommit(text) === head;
}

/** GraphQL login of the CodeRabbit app as a comment editor (no "[bot]" suffix there). */
const CODERABBIT_EDITOR = 'coderabbitai';
const CODERABBIT_SUMMARY_MARKER = /<!--\s*This is an auto-generated comment: summarize by coderabbit\.ai\s*-->/;

/** The newest summary comment from the CodeRabbit app. Chat replies do not carry the marker. */
export function latestCodeRabbitSummary(comments) {
  return (comments || [])
    .filter((c) => isCodeRabbitUser(c?.user) && CODERABBIT_SUMMARY_MARKER.test(String(c.body ?? '')))
    .reduce((best, c) => (best === null || commentStamp(c) >= commentStamp(best) ? c : best), null);
}

/**
 * The newest CodeRabbit summary comment, only when it is trusted: no edit history is untrusted, and once the comment has edits
 * every editor must be the CodeRabbit app (a person or another app makes it untrusted). null when none or untrusted.
 */
export function trustedCodeRabbitSummary(comments, commentEdits) {
  const summary = latestCodeRabbitSummary(comments);
  const trusted = summary !== null
    && commentEditedAfterApp(commentEdits, summary.id, CODERABBIT_EDITOR) === null
    && appCommentForeignEditor(summary, commentEdits?.[summary.id], CODERABBIT_EDITOR) === null;
  return trusted ? summary : null;
}

/**
 * Commits a CodeRabbit comment names: `/commit/<sha>` links (the "Commit" line of a notice), the
 * `/blob/<sha>/` link of the run configuration, and a "between <sha> and <sha>" range. 7 to 40 hex.
 */
export function commitsNamed(body) {
  const text = String(body ?? '');
  const found = [];
  for (const m of text.matchAll(/\/commit\/([0-9a-f]{7,40})\b/gi)) found.push(m[1]);
  for (const m of text.matchAll(/\/blob\/([0-9a-f]{40})\//gi)) found.push(m[1]);
  for (const m of text.matchAll(/between\s+([0-9a-f]{40})\s+and\s+([0-9a-f]{40})/gi)) found.push(m[1], m[2]);
  return found.map((sha) => sha.toLowerCase());
}

/**
 * A notice speaks for the head when it names the head commit (a prefix of 7 or more characters).
 * A notice that names only other commits is for an older head, whatever its date. Only a notice
 * that names no commit falls back to the date: CodeRabbit wrote it after the head commit existed.
 */
const noticeIsAfterHead = (comment, headCommittedAt, head) => {
  const named = commitsNamed(comment?.body);
  if (named.length > 0) return named.some((sha) => shaIsHead(sha, head));
  const committed = Date.parse(headCommittedAt || '');
  return Number.isFinite(committed) && commentStamp(comment) > committed;
};

/**
 * PR-bot review on the head only; rate-limit text on the status never counts as reviewed.
 * `commentEdits` (comment id -> GraphQL edits) and `headCommittedAt` (ISO date) tie the summary comment to the head.
 */
export function codeRabbitHeadReview({ head, reviews = [], comments = [], statuses = [], commentEdits, headCommittedAt, nowMs = Date.now() }) {
  const cr = (statuses || []).find((s) => /coderabbit/i.test(s?.context || ''));
  const summary = latestCodeRabbitSummary(comments);
  // Same rule as the Greptile comment (see trustedCodeRabbitSummary).
  const summaryTrusted = trustedCodeRabbitSummary(comments, commentEdits) !== null;
  const reviewedHead =
    reviews.some(
      (r) => isCodeRabbitUser(r.user) && r.commit_id === head && !codeRabbitNotice(r.body) && hasReviewContent(r.body),
    ) || (summaryTrusted && summaryCoversHead(summary.body, head));
  const statusLimited = !reviewedHead && /rate limit|limit reached/i.test(cr?.description || '');
  // The summary comment from the CodeRabbit app holds the notice ("Review skipped", "Review failed",
  // "Rate limit exceeded") that explains why no review exists. Chat replies and old notices do not count.
  const notice = reviewedHead ? null
    : statusLimited ? 'rate limited'
    : summary !== null && noticeIsAfterHead(summary, headCommittedAt, head) ? codeRabbitNotice(summary.body)
    : null;
  // The status line first; when it names no figure, a summary notice that applies to this head may (G-R10).
  const summaryForHead = summary !== null && noticeIsAfterHead(summary, headCommittedAt, head) ? summary.body : null;
  // Each figure counts down from the time its source was written (G-R11).
  const fromStatus = statusLimited ? minutesLeft(codeRabbitRetryMinutes(cr.description), commentStamp(cr), nowMs) : null;
  const fromSummary = (body) => (body == null ? null : minutesLeft(codeRabbitRetryMinutes(body), commentStamp(summary), nowMs));
  const retryMinutes = notice !== 'rate limited' ? null
    : statusLimited ? fromStatus ?? fromSummary(summaryForHead)
    : fromSummary(summary?.body);
  return {
    reviewedHead, rateLimited: notice === 'rate limited', limited: notice !== null, notice, retryMinutes,
    status: cr?.state ?? 'absent', description: cr?.description ?? null,
  };
}

/**
 * The Greptile block in the PR body (live PR #111, 2026-10-09):
 *   <!-- greptile_comment --> ... Confidence Score: 5/5 ... <!-- greptile_confidence_score:5 -->
 *   ... Last reviewed commit: ["..."](https://github.com/<o>/<r>/commit/<40-hex>) ... <!-- /greptile_comment -->
 * Returns { present, sha, confidence }. Unknown shapes give nulls, never a guess.
 */
export function parseSummary(body) {
  const block = /<!--\s*greptile_comment\s*-->([\s\S]*?)<!--\s*\/greptile_comment\s*-->/.exec(String(body ?? ''));
  if (!block) return { present: false, sha: null, confidence: null };
  const sha = /Last reviewed commit:[\s\S]*?\/commit\/([0-9a-f]{40})\b/i.exec(block[1]);
  const score = /<!--\s*greptile_confidence_score:(\d+)\s*-->/.exec(block[1]);
  return { present: true, sha: sha ? sha[1].toLowerCase() : null, confidence: score ? Number(score[1]) : null };
}

/** The Greptile App as a REST comment author: the login carries "[bot]" (the GraphQL editor login does not). */
export const GREPTILE_COMMENT_LOGIN = 'greptile-apps[bot]';
const GREPTILE_SUMMARY_MARKER = /<!--\s*greptile_summary\s*-->/;
const isGreptileCommentUser = (u) => u?.login === GREPTILE_COMMENT_LOGIN && u?.type === 'Bot';

const lastMatch = (text, re) => { let last = null; for (const m of text.matchAll(re)) last = m; return last; };

/**
 * The Greptile summary issue comment (live PRs #152, #154, 2026-10-25): it opens with
 *   <!-- greptile_summary --> ... Confidence Score: 5/5 ... <!-- greptile_confidence_score:5 -->
 *   <sub>... Last reviewed commit: ["..."](https://github.com/<o>/<r>/commit/<sha>) ...</sub>
 * and has no closing marker. The sha is 7 to 40 hex characters. Unknown shapes give nulls.
 */
export function parseCommentSummary(text) {
  const t = String(text ?? '');
  if (!GREPTILE_SUMMARY_MARKER.test(t)) return { present: false, sha: null, confidence: null };
  const sha = lastMatch(t, /Last reviewed commit:[\s\S]*?\/commit\/([0-9a-f]{7,40})\b/gi);
  const score = lastMatch(t, /<!--\s*greptile_confidence_score:(\d+)\s*-->/g);
  return { present: true, sha: sha ? sha[1].toLowerCase() : null, confidence: score ? Number(score[1]) : null };
}

const commentStamp = (c) => Date.parse(c?.updated_at || c?.created_at || '') || 0;

/** The newest summary comment from the Greptile app. Anyone else's copy of the marker is ignored. */
export function latestGreptileComment(comments) {
  return (comments || [])
    .filter((c) => isGreptileCommentUser(c?.user) && GREPTILE_SUMMARY_MARKER.test(String(c.body ?? '')))
    .reduce((best, c) => (best === null || commentStamp(c) >= commentStamp(best) ? c : best), null);
}

/** A full SHA must equal the head; a prefix of 7 or more characters must start it. */
export const shaIsHead = (sha, head) => Boolean(sha) && sha.length >= 7 && String(head).toLowerCase().startsWith(sha);

/**
 * Where the confidence comes from, and what is wrong when it cannot be used. The comment wins when
 * it names the head and nobody but an app edited it: REST names the app as author even after a
 * person with write access rewrote the text. The body block is the fallback and has the same check.
 */
function resolveSummary({ pull, comments, commentEdits, bodyEdits, head }) {
  const comment = latestGreptileComment(comments);
  const cs = comment ? parseCommentSummary(comment.body) : null;
  const commentEditor = comment
    ? commentEditedAfterApp(commentEdits, comment.id, GREPTILE_EDITOR) ?? greptileCommentForeignEditor(comment, commentEdits?.[comment.id])
    : null;
  if (cs && !commentEditor && shaIsHead(cs.sha, head) && cs.confidence !== null) return { source: 'comment', confidence: cs.confidence, problem: null };
  const body = parseSummary(pull.body);
  if (body.present) {
    const editor = bodyEditedAfterGreptile(bodyEdits);
    let problem = null;
    if (editor) problem = `PR body was edited by ${editor} after Greptile's summary, so its score cannot be confirmed`;
    else if (body.sha !== head) problem = `Greptile summary names ${body.sha ? `commit ${body.sha.slice(0, 7)}` : 'no commit'}, not the head`;
    else if (body.confidence === null) problem = 'Greptile summary has no confidence score';
    return { source: 'body', confidence: body.confidence, problem };
  }
  let problem = 'Greptile summary block is missing from the PR body (was the PR body overwritten?)';
  if (cs) {
    if (commentEditor) problem = `Greptile summary comment was edited by ${commentEditor} after Greptile, so its score cannot be confirmed`;
    else if (!cs.sha) problem = 'Greptile summary comment names no commit';
    else if (!shaIsHead(cs.sha, head)) problem = `Greptile summary comment names commit ${cs.sha.slice(0, 7)}, not the head`;
    else problem = 'Greptile summary comment has no confidence score';
  }
  return { source: null, confidence: null, problem };
}

/** The newest Greptile run on the head: a re-review adds a run, so the latest one decides. */
function latestGreptileRun(checkRuns) {
  const runs = (checkRuns || []).filter(isGreptileRun);
  return runs.reduce((best, c) => (best === null || (c.id ?? 0) > (best.id ?? 0) ? c : best), null);
}

export const UNAVAILABLE_TAIL = "Post one @greptileai comment to re-run it, or land-pr -IgnoreReview on Dave's yes";

/** GraphQL login of the Greptile app as a body editor (no "[bot]" suffix there). */
const GREPTILE_EDITOR = 'greptile-apps';

/**
 * The PR body edits from a userContentEdits connection: its nodes when the page is the whole history, else null (no history,
 * so untrusted). A history with more pages, or one that did not ask for pageInfo, may hide a person's edit past page 1.
 */
export function bodyEditsFrom(connection) {
  return connection?.pageInfo?.hasNextPage === false && Array.isArray(connection.nodes) ? connection.nodes : null;
}

/** Body edits the main query asks for, and the size and number of the follow-up pages (BODY_EDITS_QUERY). */
const BODY_EDITS_FIRST_PAGE = 20;
const BODY_EDITS_PAGE_SIZE = 100;
const MAX_BODY_EDIT_PAGES = 20;
/** The most body edits readBodyEdits reads: the first page plus MAX_BODY_EDIT_PAGES full pages. A longer history is untrusted. */
export const MAX_BODY_EDITS = BODY_EDITS_FIRST_PAGE + MAX_BODY_EDIT_PAGES * BODY_EDITS_PAGE_SIZE;

/**
 * The whole PR body edit history, newest first: `first` (the userContentEdits connection of the main query) plus every page
 * `fetchPage(endCursor)` returns after it. GitHub returns userContentEdits newest first and `after` continues in that order,
 * so appending keeps it. Returns null (untrusted) when a page is malformed, a cursor is missing or repeats, `fetchPage` throws,
 * or the history needs more than `maxPages` follow-up pages: a partial history must never stand for the whole.
 */
export function readBodyEdits(first, fetchPage, maxPages = MAX_BODY_EDIT_PAGES) {
  const edits = [];
  const seen = new Set();
  let page = first;
  for (let fetched = 0; ; fetched += 1) {
    if (typeof page?.pageInfo?.hasNextPage !== 'boolean' || !Array.isArray(page.nodes)) return null;
    edits.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return edits;
    const cursor = page.pageInfo.endCursor;
    if (fetched >= maxPages || typeof cursor !== 'string' || cursor === '' || seen.has(cursor)) return null;
    seen.add(cursor);
    try { page = fetchPage(cursor); } catch { return null; }
  }
}

// One follow-up page of the PR body edit history. `$c` is the end cursor of the page before.
const BODY_EDITS_QUERY = `query($o:String!,$r:String!,$n:Int!,$c:String){repository(owner:$o,name:$r){pullRequest(number:$n){userContentEdits(first:${BODY_EDITS_PAGE_SIZE},after:$c){pageInfo{hasNextPage endCursor} nodes{editor{__typename login}}}}}}`;

/** A fetchPage(cursor) for readBodyEdits: one BODY_EDITS_QUERY read through `gh(args)`, which returns parsed JSON. */
export function bodyEditsPageReader(gh, owner, name, pr) {
  return (cursor) => gh(['graphql', '-f', `query=${BODY_EDITS_QUERY}`, '-f', `o=${owner}`, '-f', `r=${name}`, '-F', `n=${pr}`, '-f', `c=${cursor}`])
    .data.repository.pullRequest.userContentEdits;
}

/**
 * Who last touched the PR body after Greptile. `edits` is GraphQL userContentEdits, newest first.
 * Returns null when Greptile's newest edit is followed only by app edits, else the login (or a
 * description) of the first non-app editor. Missing history is untrusted.
 */
export function bodyEditedAfterGreptile(edits) {
  // readBodyEdits gives null for a history it cannot read whole (D-b, Dave 11-01: NOT READY, with its cause named).
  if (!Array.isArray(edits)) return `unknown (no edit history, or more than ${MAX_BODY_EDITS} PR body edits)`;
  const at = edits.findIndex((e) => e?.editor?.login === GREPTILE_EDITOR);
  if (at < 0) return 'unknown (no Greptile edit in the history read)';
  const later = edits.slice(0, at).find((e) => e?.editor?.__typename !== 'Bot');
  return later ? (later.editor?.login ?? 'a deleted account') : null;
}

/**
 * Who edited a COMMENT after the app that wrote it. `editsById` maps a comment id (REST id =
 * GraphQL databaseId) to its userContentEdits, newest first. Returns null when the comment is
 * trusted, else the login (or a description) of the problem. A comment never edited has an empty
 * list: its REST author, already checked as the app, wrote all of it. A comment with no entry
 * (missing from the page read) is untrusted.
 */
export function commentEditedAfterApp(editsById, id, appLogin) {
  const edits = editsById?.[id];
  if (!Array.isArray(edits)) return 'unknown (no edit history)';
  const at = edits.findIndex((e) => e?.editor?.login === appLogin);
  const later = (at < 0 ? edits : edits.slice(0, at)).find((e) => e?.editor?.__typename !== 'Bot');
  return later ? (later.editor?.login ?? 'a deleted account') : null;
}

/**
 * Stricter rule for an app's comment. Once the comment was edited, every editor in the history must
 * be that app (GraphQL login `appLogin`, type Bot). Returns the first other editor's login (or a
 * description), else null. A comment with no edits has an empty history and passes.
 */
export function appCommentForeignEditor(comment, edits, appLogin) {
  const edited = Boolean(comment?.lastEditedAt) || (Array.isArray(edits) && edits.length > 0);
  if (!edited || !Array.isArray(edits)) return null;
  const other = edits.find((e) => !(e?.editor?.login === appLogin && e?.editor?.__typename === 'Bot'));
  return other ? (other.editor?.login ?? 'a deleted account') : null;
}

export const greptileCommentForeignEditor = (comment, edits) => appCommentForeignEditor(comment, edits, GREPTILE_EDITOR);

/**
 * Pair each REST comment with the GraphQL node of the same id. The body, the update stamp and the
 * edit history all come from that one node, which GitHub returned in one response, so an edit
 * between two requests cannot pair a new body with an old history. REST only finds the candidates.
 * A comment with no node, or whose GraphQL author differs from its REST author, keeps its REST
 * fields but gets no edit history, so it is untrusted.
 */
export function mergeGraphqlComments(restComments, nodes) {
  const byId = new Map((nodes || []).map((n) => [n?.databaseId, n]));
  const comments = [];
  const commentEdits = {};
  for (const c of restComments || []) {
    const n = byId.get(c?.id);
    const restLogin = String(c?.user?.login ?? '').replace(/\[bot\]$/, '');
    // An edit history with more pages may hide a person's edit past page 1: treat it like no history (untrusted).
    if (!n || typeof n.body !== 'string' || n.author?.login !== restLogin || n.author?.__typename !== c?.user?.type
      || n.userContentEdits?.pageInfo?.hasNextPage === true) {
      comments.push(c);
      continue;
    }
    comments.push({ ...c, body: n.body, updated_at: n.updatedAt ?? c.updated_at, lastEditedAt: n.lastEditedAt ?? null });
    commentEdits[c.id] = n.userContentEdits?.nodes ?? [];
  }
  return { comments, commentEdits };
}

// One page of issue comments, with the body, author and 20 edits of each in the same response, so a parsed body and its edit
// history cannot come from different moments. `$c` is the end cursor of the page before (null for the first page).
const COMMENTS_QUERY = 'query($o:String!,$r:String!,$n:Int!,$c:String){repository(owner:$o,name:$r){pullRequest(number:$n){comments(first:100,after:$c){pageInfo{hasNextPage endCursor} nodes{databaseId body author{__typename login} lastEditedAt updatedAt userContentEdits(first:20){pageInfo{hasNextPage} nodes{editor{__typename login} editedAt}}}}}}}';

/**
 * Every issue comment of the PR with its edit history: all REST pages, paired (mergeGraphqlComments) with all GraphQL pages.
 * review-status.mjs and cr-fix.mjs both read through this, so they see the same comment set. `gh(args)` returns parsed JSON.
 * Throws when any read fails, a cursor is missing or a cursor repeats: a partial set must never stand for the whole.
 */
export function readIssueComments(gh, owner, name, pr) {
  const nodes = [];
  const seen = new Set();
  let cursor = null;
  do {
    const args = ['graphql', '-f', `query=${COMMENTS_QUERY}`, '-f', `o=${owner}`, '-f', `r=${name}`, '-F', `n=${pr}`];
    if (cursor !== null) args.push('-f', `c=${cursor}`);
    const page = gh(args).data.repository.pullRequest.comments;
    nodes.push(...page.nodes);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    if (page.pageInfo.hasNextPage && (typeof cursor !== 'string' || cursor === '' || seen.has(cursor))) throw new Error('the comment pages have no usable cursor');
    seen.add(cursor);
  } while (cursor !== null);
  const rest = [gh(['--paginate', '--slurp', `repos/${owner}/${name}/issues/${pr}/comments?per_page=100`])].flat(2);
  return mergeGraphqlComments(rest, nodes);
}

export const CANCELLED_REASON = 'Greptile review of the head was cancelled (superseded by a push); wait for the review of the new head';

/**
 * The Greptile check run as a state: absent, pending, reviewed, cancelled or unavailable.
 * "failure" counts as reviewed: Greptile ends its check failure when it DID review but scored below the
 * repo bar (4/5). The summary then decides (see evaluate). "neutral" is a review a newer push superseded.
 */
function greptileState(run) {
  if (!run) return 'absent';
  if (run.status !== 'completed') return 'pending';
  if (run.conclusion === 'success' || run.conclusion === 'failure') return 'reviewed';
  if (run.conclusion === 'neutral') return 'cancelled';
  return 'unavailable';
}

/**
 * Why Greptile blocks. A MISSING or unusable review (absent, pending, cancelled, unavailable, summary problem)
 * blocks only when `required` (the labels need Greptile). A review of the head that scored under the bar, or a
 * check that ended failure although the summary names the head, blocks whatever the labels say.
 */
/**
 * A Greptile check on the head ended failure (Greptile reviewed and scored under the bar) and no later
 * Greptile run on the head succeeded. A re-run that is still pending does not clear it.
 */
export function greptileFailedOnHead(checkRuns) {
  let failed = false;
  for (const r of (checkRuns || []).filter(isGreptileRun).sort((a, b) => a.id - b.id)) {
    if (r.status !== 'completed') continue;
    if (r.conclusion === 'failure') failed = true;
    else if (r.conclusion === 'success') failed = false;
  }
  return failed;
}

export const FAILED_UNREQUIRED_REASON = `Greptile check ended failure on the head (a review under ${MIN_CONFIDENCE}/5); a failed review blocks even when the labels do not require Greptile`;

function greptileReasons({ required, greptile, run, greptileSummary, unavailable, summaryProblem, lowConfidence, reviewedHead, confidence, failedOnHead }) {
  const out = [];
  // A failed review blocks whatever the labels say, even when its summary is unusable or a re-run is pending.
  if (!required && failedOnHead && !lowConfidence && !(reviewedHead && run?.conclusion === 'failure')) out.push(FAILED_UNREQUIRED_REASON);
  if (required) {
    if (greptile === 'absent') out.push('no Greptile check on the head commit yet (review pending; if none appears, see pr-review-loop.md "No review on the head")');
    if (greptile === 'pending') out.push(`Greptile review of the head is ${run.status}`);
    if (greptile === 'cancelled') out.push(CANCELLED_REASON);
    else if (unavailable) out.push(`Greptile did not finish a review of the head (${run.status}/${run.conclusion}${greptileSummary ? `: "${String(greptileSummary).split('\n')[0]}"` : ''}). ${UNAVAILABLE_TAIL}`);
    if (summaryProblem) out.push(`${summaryProblem}. ${UNAVAILABLE_TAIL}`);
  }
  if (lowConfidence) out.push(`Greptile confidence ${confidence}/5 is below ${MIN_CONFIDENCE}`);
  else if (reviewedHead && run.conclusion === 'failure') out.push(`Greptile check ended failure on the head although its summary scores ${confidence}/5. ${UNAVAILABLE_TAIL}`);
  return out;
}

/**
 * CodeRabbit refuses bot-authored PRs (no seat for the bot), so a Dependabot PR needs no bot review
 * (Dave, 2026-10-26). Only when the PR author is the dependabot[bot] Bot account AND every commit is
 * authored by it AND carries a valid signature made by GitHub. The author alone can be spoofed (a local
 * commit with Dependabot's email links to the account); a GitHub signature cannot be made locally.
 * A person's commit, an unsigned commit, or an empty or unknown commit list ends the exemption.
 * commits: [{ author: login|null, githubSigned: boolean }]. CI, threads and mergeable still gate.
 */
const DEPENDABOT_LOGIN = 'dependabot[bot]';
export function isDependabotPr(pull, commits) {
  return pull?.user?.login === DEPENDABOT_LOGIN && pull?.user?.type === 'Bot' &&
    Array.isArray(commits) && commits.length > 0 &&
    commits.every((c) => c?.author === DEPENDABOT_LOGIN && c?.githubSigned === true);
}
const DEPENDABOT_NEED = { greptile: false, coderabbit: false, held: null, source: 'dependabot' };

/**
 * P4b proof gate (DW-102). A PR body names one proof type and shows its evidence (pr-review-loop.md
 * "Proof in the PR body"). Each type lists the fields it needs: RED (the check fails), GREEN (it passes on
 * the head) or, for a refactor, BEFORE (the suite passes before the change) and GREEN. `docs` needs none.
 * Only the PR body counts, never a comment. This checks the shape and the head, not whether RED failed.
 */
export const PROOF_TYPES = Object.freeze({
  bugfix: ['RED', 'GREEN'], feature: ['RED', 'GREEN'], refactor: ['BEFORE', 'GREEN'], ui: ['RED', 'GREEN'], harness: ['RED', 'GREEN'], docs: [],
});
export const PROOF_REASON_PREFIX = 'PR body proof:';
/** The gate runs only for these repos (lower case). Other repos use this script without it. */
export const PROOF_REPOS = new Set(['rev4nchist/continuous-claude-v3']);
const PROOF_TYPE_LIST = Object.keys(PROOF_TYPES).join(', ');

// `\x3C` is `<`: a regex literal that starts with `<!--` stops Semgrep's JS parser (see ROUTER_STATE_RE).
const COMMENT_OPEN = '\x3C!--';
// Bot blocks the apps write into the PR body. Their text is not the author's proof.
const BOT_BLOCKS = [
  { start: /\x3C!--\s*greptile_comment\s*-->/, end: /\x3C!--\s*\/greptile_comment\s*-->/ },
  { start: /\x3C!--\s*This is an auto-generated comment:/, end: /\x3C!--\s*end of auto-generated comment:/ },
];
const KEY_HEAD = '^\\s*(?:[-*+]\\s+)?(?:\\*\\*|__)?';
const KEY_TAIL = '(?:\\*\\*|__)?\\s*:\\s*(?:\\*\\*|__)?\\s*(.*)$';
const TYPE_LINE = new RegExp(`${KEY_HEAD}proof\\s+type${KEY_TAIL}`, 'i');
// Field keys are case-sensitive: the Pocock template's "**Before:**" line must not count as BEFORE.
const FIELD_LINE = new RegExp(`${KEY_HEAD}(RED|GREEN|BEFORE)${KEY_TAIL}`);
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;

/** Remove HTML comments from one line. `state.inComment` carries an open comment to the next line. */
function stripComments(line, state) {
  let out = '';
  let rest = line;
  for (;;) {
    if (state.inComment) {
      const end = rest.indexOf('-->');
      if (end < 0) return out;
      rest = rest.slice(end + 3);
      state.inComment = false;
    }
    const open = rest.indexOf(COMMENT_OPEN);
    if (open < 0) return out + rest;
    out += rest.slice(0, open);
    rest = rest.slice(open + COMMENT_OPEN.length);
    state.inComment = true;
  }
}

const trimValue = (v) => v.trim().replace(/(?:\*\*|__)\s*$/, '').trim();

/** One RED, GREEN or BEFORE line: its backticked command, the commit after @ (lower case), and later its output. */
function parseField(value) {
  const v = trimValue(value);
  const cmd = /^`([^`]+)`/.exec(v);
  const rest = cmd ? v.slice(cmd[0].length) : v;
  // `<id>` or `<anchor>~N`: N commits back from the anchor in the PR commit list (card prepr-evidence-gaps; for a RED id that collides with a listed id).
  const sha = /(?:^|\s)(?:@|at\s)\s*`?([0-9a-fA-F]{7,40})(?:~(\d{1,4}))?`?(?=[\s.,;)]|$)/.exec(rest);
  return { command: cmd ? cmd[1].trim() : null, sha: sha ? sha[1].toLowerCase() : null, back: sha?.[2] ? Number(sha[2]) : 0, output: null };
}

/**
 * Pure, never throws. Reads the proof block from a PR body: { types: string[], fields: { RED, GREEN, BEFORE } }.
 * One pass over the lines. Inside a code fence nothing is a field (the fence after a field line is its
 * output). Outside a fence, HTML comments and the Greptile and CodeRabbit blocks are removed first.
 */
export function parseProof(body) {
  const types = [];
  const fields = { RED: [], GREEN: [], BEFORE: [] };
  const state = { inComment: false };
  let fence = null;
  let skipUntil = null;
  let pending = null;
  for (const line of String(body ?? '').split(/\r?\n/)) {
    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
      else if (fence.entry) fence.entry.output += `${line}\n`;
      continue;
    }
    if (skipUntil) {
      if (skipUntil.test(line)) skipUntil = null;
      continue;
    }
    if (!state.inComment) {
      const bot = BOT_BLOCKS.find((b) => b.start.test(line));
      if (bot) {
        const m = bot.start.exec(line);
        if (!bot.end.test(line.slice(m.index + m[0].length))) skipUntil = bot.end;
        continue;
      }
    }
    const clean = stripComments(line, state);
    const open = FENCE_OPEN.exec(clean);
    if (open) {
      fence = { ch: open[1][0], len: open[1].length, entry: pending };
      if (pending) pending.output = '';
      pending = null;
      continue;
    }
    if (clean.trim() === '') continue;
    pending = null;
    const t = TYPE_LINE.exec(clean);
    if (t) { types.push(trimValue(t[1])); continue; }
    const f = FIELD_LINE.exec(clean);
    if (f) { pending = parseField(f[2]); fields[f[1]].push(pending); }
  }
  return { types, fields };
}

/** The proof type a "Proof type:" value names: { type } when it is one known type, else { problem }. */
function readProofType(raw) {
  if (raw === '' || raw.startsWith('<')) return { problem: `the "Proof type:" line has no type. Write one of: ${PROOF_TYPE_LIST}` };
  const m = /^`?([A-Za-z-]+)`?\s*(?:\([^)]*\))?$/.exec(raw);
  if (!m) return { problem: `the "Proof type:" line must hold one type, not "${raw.slice(0, 60)}". Name one type of: ${PROOF_TYPE_LIST}` };
  const type = m[1].toLowerCase();
  if (!Object.hasOwn(PROOF_TYPES, type)) return { problem: `unknown proof type "${type}". Use one of: ${PROOF_TYPE_LIST}` };
  return { type };
}

/**
 * The RED commit is the one where the check fails, so it comes before the head. Two reasons, and never a guess:
 * it is the head; or the PR's whole commit list is known, holds the head, and does not hold it. `commits` is
 * [] when the reader could not read them all (prCommitList), and then only the head test runs.
 */
export function redCommitProblem(sha, back, head, commits, say) {
  const shas = (commits || []).flatMap((c) => (typeof c?.sha === 'string' ? [c.sha.toLowerCase()] : []));
  const known = shas.includes(String(head).toLowerCase());
  const hint = 'If the plain id collides with a listed id, write <anchor>~N: a commit of this PR and N commits back from it';
  if (back > 0) {
    // <anchor>~N: the anchor may be the head. With no known list nothing can be resolved, so only the head test of a plain id runs (as R7).
    if (!known) return;
    const hits = shas.flatMap((s, i) => (s.startsWith(sha) ? [i] : []));
    if (hits.length === 0) say(`RED names ${sha}~${back}, and ${sha} is not a commit of this PR. Name an anchor from this PR`);
    else if (hits.length > 1) say(`RED names ${sha}~${back}, and ${sha} matches ${hits.length} commits of this PR. Write more characters of the anchor`);
    else if (hits[0] - back < 0) say(`RED ${sha}~${back} goes back past the first commit of this PR (${hits[0]} commit${hits[0] === 1 ? '' : 's'} before the anchor)`);
    return;
  }
  if (shaIsHead(sha, head)) { say(`RED names the head commit ${sha}. A RED commit comes before the head: commit the failing test first and name that commit`); return; }
  if (known && !shas.some((s) => s.startsWith(sha))) say(`RED names commit ${sha}, which is not a commit of this PR. Name the PR commit where the check fails. ${hint}`);
}

function fieldProblems(key, list, type, head, say, commits) {
  if (list.length !== 1) {
    say(list.length === 0 ? `a ${type} proof needs a ${key} line: ${key}: \`<command>\` @ <sha>, then a fenced output block` : `${list.length} ${key} lines. Keep one`);
    return;
  }
  const ev = list[0];
  if (!ev.command) say(`the ${key} line has no command in backticks`);
  else if (/^<.*>$/.test(ev.command)) say(`the ${key} line has a placeholder command`);
  if (!ev.sha) say(`the ${key} line names no commit (7 to 40 hex characters after @)`);
  else if (key === 'RED') redCommitProblem(ev.sha, ev.back ?? 0, head, commits, say);
  else if (ev.back > 0) say(`the ${key} line writes ${ev.sha}~${ev.back}, and ~N is for the RED line only. Name the commit itself after @`);
  else if (key === 'GREEN' && !shaIsHead(ev.sha, head)) say(`GREEN names commit ${ev.sha}, not the head ${String(head).slice(0, Math.max(7, ev.sha.length))}. Run the check on the head and update the GREEN line`);
  if (ev.output === null) say(`the ${key} line has no fenced output block under it`);
  else if (ev.output.trim() === '') say(`the ${key} output block is empty`);
  else if (/^<[^>]*>$/.test(ev.output.trim())) say(`the ${key} output block is a placeholder`);
}

/**
 * The reasons this head has no valid proof; [] when the proof is valid. Pure.
 * `docsVerified`: the review router classed this head docs (see docsHeadVerified).
 */
export function proofProblems(parsed, { head, docsVerified = false, commits = [] }) {
  const out = [];
  const say = (text) => out.push(`${PROOF_REASON_PREFIX} ${text}`);
  const { types, fields } = parsed;
  if (types.length === 0) { say(`no "Proof type:" line. Add the Evidence block from pr-and-commit-style.md (types: ${PROOF_TYPE_LIST})`); return out; }
  if (types.length > 1) { say(`${types.length} "Proof type:" lines (${types.map((t) => t || 'empty').join(', ')}). Name one type`); return out; }
  const { type, problem } = readProofType(types[0]);
  if (problem) { say(problem); return out; }
  if (type === 'docs') {
    if (!docsVerified) say('proof type docs needs the review router to class this head as docs, with risk:docs as the only risk label');
    return out;
  }
  for (const key of PROOF_TYPES[type]) fieldProblems(key, fields[key], type, head, say, commits);
  return out;
}

/**
 * The review router classed THIS head docs, and every risk:* label is risk:docs (at least one is present).
 * Same trust rule as verifiedBots: only the github-actions[bot] router comment counts.
 */
export function docsHeadVerified(labels, comments, head) {
  const state = routerState(comments);
  const risks = (labels || []).filter((n) => n.startsWith('risk:'));
  return state !== null && state.head === head && state.class === 'docs' && risks.length > 0 && risks.every((n) => n === 'risk:docs');
}

/** The `proof` field of the result. `gate` false = a repo without the gate; `dependabot` = the signed-bot exemption. */
function proofResult({ gate, dependabot, body, head, labels, comments, commits }) {
  if (!gate) return { required: false, type: null, status: 'off', problems: [] };
  if (dependabot) return { required: false, type: null, status: 'exempt', exemption: 'dependabot', problems: [] };
  const parsed = parseProof(body);
  const problems = proofProblems(parsed, { head, docsVerified: docsHeadVerified(labels, comments, head), commits });
  const type = parsed.types.length === 1 ? readProofType(parsed.types[0]).type ?? null : null;
  const status = problems.length === 0 ? 'ok' : parsed.types.length === 0 ? 'missing' : 'invalid';
  return { required: true, type, status, problems };
}

// CodeRabbit lists findings on lines outside the diff in the review body: "Outside diff range comments (N)".
// They make no review thread, so `unresolved` stays 0. Findings are collected across every CodeRabbit review body of the PR,
// each marker id once: a review of a new head covers only the new commits and never repeats older findings, so a push must
// not clear them, and a re-review that repeats a finding counts it once. READY needs the PR body "Outside-diff: handled"
// list to name each id, by id or by path:lines (pr-review-loop.md "When the review lands"). A body with a heading and no
// marker id falls back to the count N: it needs N entries.
const OUTSIDE_DIFF_HEADING = /^(?:[^\w\n<]|<\/?(?:summary|details|strong)>)*Outside diff range comments\s*\((\d+)\)/im;

const OUTSIDE_MARKER = /<!--\s*cr-comment:v1:([0-9a-f]{24})\s*-->/i;
const OUTSIDE_PLACE = /^>\s*`([^`\n]+?):(\d+(?:[-–]\d+)?)`\s*$/;

/**
 * The outside-diff section of one review body: the quoted lines (`>`) that follow the heading. Pure.
 * Returns [{ id, location }], one per `<!-- cr-comment:v1:HEX -->` marker (HEX is exactly 24 hex characters); location is the `path:lines` line that
 * opens the finding, or null. Markers outside the quote (inline, nitpick and other sections) are not findings.
 */
function outsideDiffFindings(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => OUTSIDE_DIFF_HEADING.test(l));
  const found = [];
  let location = null;
  for (let i = start + 1; start >= 0 && i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() !== '' && !line.startsWith('>')) break;
    const marker = OUTSIDE_MARKER.exec(line);
    if (marker) { found.push({ id: marker[1].toLowerCase(), location }); location = null; continue; }
    const place = OUTSIDE_PLACE.exec(line);
    if (place && location === null) location = `${place[1]}:${place[2]}`;
  }
  return found;
}

// Newer CodeRabbit bodies (live PR 242 round 2, review 5729735980) have no "Outside diff range comments (N)" heading. They list
// the same thread-less findings under "## Follow-up Comments": one <details> per finding with an "Outside diff" badge, the
// marker `<!-- cr-comment:v1:HEX -->` at the end of the block (not quoted) and the place in the "Open the source location"
// link (`blob/<sha>/<path>#L<a>-L<b>`). The section ends at the next rule line (`---`) or heading, except inside a code fence
// (a suggestion can hold `---` or `# comment` lines). A block whose badge CodeRabbit changed or dropped is not skipped: with a
// marker or a severity mark it counts as unidentified (fails closed).
const FOLLOWUP_HEADING = /^(?:[^\w\n<]|<\/?(?:summary|details|strong)>)*Follow-up Comments\s*$/im;
const FOLLOWUP_END = /^(?:---+|#{1,6}\s.*)\s*$/;
const FOLLOWUP_FENCE = /^\s*(`{3,}|~{3,})/;
const FOLLOWUP_IMG = /<img\b[^>]*>/gi;
const FOLLOWUP_PLACE = /\[Open the source location\]\(<?https?:\/\/github\.com\/[^/\s)>]+\/[^/\s)>]+\/blob\/[^/\s)>]+\/([^)#\s>]+)#L(\d+)(?:-L(\d+))?>?\)/;

/** The alt text of the finding badge on a line (an <img> from review-finding-badges-v1, or "Outside diff"), or null. */
function followUpBadge(line) {
  const alts = [];
  for (const [tag] of line.matchAll(FOLLOWUP_IMG)) {
    const alt = /\balt="([^"]+)"/i.exec(tag)?.[1];
    if (alt && (/review-finding-badges-v1\//i.test(tag) || /^Outside diff$/i.test(alt))) alts.push(alt);
  }
  return alts.find((a) => /^Outside diff$/i.test(a)) ?? alts[0] ?? null;
}

/** For each line: is it inside (or on the edge of) a fenced code block? A fence closes on the same character, at least as long,
 * with no info text: a "```js" line inside an open fence is content, not a close. */
function fencedLines(lines) {
  let open = null;
  return lines.map((line) => {
    if (open === null) {
      const f = FOLLOWUP_FENCE.exec(line)?.[1];
      open = f ? { ch: f[0], len: f.length } : null;
      return open !== null;
    }
    const c = FENCE_CLOSE.exec(line)?.[1];
    if (c && c[0] === open.ch && c.length >= open.len) open = null;
    return true;
  });
}

/** `path:a-b` (or `path:a`) from the match of FOLLOWUP_PLACE. A malformed %-escape keeps the raw path. */
function followUpPlace(m) {
  let path = m[1];
  try { path = decodeURIComponent(path); } catch { /* keep the raw path */ }
  return `${path}:${m[3] && m[3] !== m[2] ? `${m[2]}-${m[3]}` : m[2]}`;
}

const DETAILS_OPEN = /<details\b/gi;
const DETAILS_CLOSE = /<\/details>/gi;
const FOLLOWUP_NITPICK = /^(?:Nitpick|Trivial)$/i;
const countOf = (re, line) => (line.match(re) || []).length;

/**
 * Does the <details> that opens on line i carry a severity mark before it closes (a fenced example does not count)? Used for a nested <details>: if so, it is a
 * new finding and not a part of the open block (an unclosed </details> keeps the depth above 0 and would hide it).
 */
function nestedHasSeverity(lines, fenced, i, end) {
  let d = 0;
  const text = [];
  for (let j = i; j < end; j++) {
    if (!fenced[j]) text.push(lines[j]);
    if (!fenced[j]) d += countOf(DETAILS_OPEN, lines[j]) - countOf(DETAILS_CLOSE, lines[j]);
    if (d <= 0) break;
  }
  return severityMarks(text.join('\n')).length > 0;
}

/**
 * The blocks of the section and the text outside every block: { blocks: [{ alt, text }], outside: [lines per run] }.
 * A block starts at a top-level <details> line, at a <details> that carries a severity mark even when nested (so an unclosed
 * </details> cannot hide it), or at a finding badge line, so a block whose badge is missing or reworded still gets its own block.
 * A badge inside an open block sets its alt (the first badge wins; a second badge starts a new block). alt is the badge alt text,
 * or null when the block has none. A line at depth 0 after a closed <details> block, or before the first block, is outside text
 * (one run of lines between two blocks); a badge-only block has no end tag, so it keeps the lines that follow it.
 */
function followUpBlocks(lines, fenced, start) {
  const stop = lines.findIndex((l, i) => i > start && !fenced[i] && FOLLOWUP_END.test(l));
  const end = stop < 0 ? lines.length : stop;
  const blocks = [];
  const outside = [[]];
  let depth = 0;
  for (let i = start + 1; i < end; i++) {
    const cur = blocks[blocks.length - 1];
    let into = cur?.text;
    if (!fenced[i]) {
      const alt = followUpBadge(lines[i]);
      const opens = countOf(DETAILS_OPEN, lines[i]);
      const split = opens > 0 && depth > 0 && nestedHasSeverity(lines, fenced, i, end);
      if (alt !== null && cur && cur.alt === null && depth > 0 && !split) cur.alt = alt;
      else if ((depth === 0 && opens > 0) || split || alt !== null) {
        blocks.push({ alt, text: [], bare: opens === 0 });
        outside.push([]);
        into = blocks[blocks.length - 1].text;
      } else if (depth === 0 && !cur?.bare) into = outside[outside.length - 1];
      depth = Math.max(0, (split ? 0 : depth) + opens - countOf(DETAILS_CLOSE, lines[i]));
    }
    if (into) into.push(lines[i]);
  }
  return { blocks, outside };
}

/** The ids of the markers in a block's text. */
const blockMarkers = (joined) => [...joined.matchAll(new RegExp(OUTSIDE_MARKER.source, 'gi'))].map((m) => m[1].toLowerCase());

/** Text outside any block that has a severity mark is a finding written without a block: it fails closed, with or without a marker. The count of it. A marker alone does not count. */
const unplacedFindings = (joined) => (severityMarks(joined).length > 0 ? Math.max(1, new Set(blockMarkers(joined)).size) : 0);

/**
 * The Follow-up Comments section of one review body, one block per finding (a block starts at its <details> or its badge line). Pure.
 * { found: [{ id, location }], unmarked }: a block with an "Outside diff" badge is an outside-diff finding. A Nitpick block needs no
 * bullet. Any other block (a reworded badge, no badge) that carries a marker or a severity mark fails closed: it counts in unmarked.
 * A marker and the "Open the source location" link count only inside their own block. unmarked = the Outside diff blocks with no
 * marker, raised to the number of Outside diff badges in the body that no marker accounts for (a parse miss fails closed; the count
 * also takes badges inside code fences and past the section end, which only over-counts), plus the other blocks that carry a marker
 * or severity mark. The section ends at the next rule line or heading outside a code fence. No such section gives { found: [], unmarked: 0 }.
 */
function followUpFindings(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => FOLLOWUP_HEADING.test(l));
  if (start < 0) return { found: [], unmarked: 0 };
  const found = [];
  let unmarked = 0;
  let marked = 0;
  let unknown = 0;
  const { blocks, outside } = followUpBlocks(lines, fencedLines(lines), start);
  for (const run of outside) unknown += unplacedFindings(run.join('\n'));
  for (const { alt, text } of blocks) {
    const joined = text.join('\n');
    const ids = blockMarkers(joined);
    if (alt !== null && FOLLOWUP_NITPICK.test(alt)) continue;
    if (alt === null || !/^Outside diff$/i.test(alt)) {
      if (ids.length > 0 || severityMarks(joined).length > 0) unknown += Math.max(1, new Set(ids).size);
      continue;
    }
    const place = FOLLOWUP_PLACE.exec(joined);
    for (const id of ids) found.push({ id, location: place ? followUpPlace(place) : null });
    if (ids.length === 0) unmarked += 1; else marked += 1;
  }
  const badges = lines.filter((l) => /^Outside diff$/i.test(followUpBadge(l) ?? '')).length;
  return { found, unmarked: Math.max(unmarked, badges - marked) + unknown };
}

/**
 * Every outside-diff finding of every CodeRabbit app review, each review id once. { findings, unidentified }.
 * findings: the marker ids with their place, one per id however many reviews repeat it. unidentified: findings the
 * heading counts but no marker names (a body with no markers, or a CodeRabbit format change), so the old count rule applies.
 */
export function codeRabbitOutsideFindings({ reviews = [] }) {
  const seen = new Set();
  const byId = new Map();
  let unidentified = 0;
  for (const r of reviews || []) {
    if (!isCodeRabbitUser(r?.user)) continue;
    if (r.id != null && seen.has(r.id)) continue;
    if (r.id != null) seen.add(r.id);
    if (codeRabbitNotice(r.body)) continue; // a notice is never a review, even when it quotes an outside-diff heading
    const m = OUTSIDE_DIFF_HEADING.exec(r.body || '');
    const found = m ? outsideDiffFindings(r.body) : [];
    const followUp = followUpFindings(r.body);
    for (const f of [...found, ...followUp.found]) if (!byId.has(f.id)) byId.set(f.id, f);
    unidentified += (m ? Math.max(0, Number(m[1]) - found.length) : 0) + followUp.unmarked;
  }
  return { findings: [...byId.values()], unidentified };
}

/** How many outside-diff findings CodeRabbit lists across the PR; 0 when none. Distinct marker ids plus the unidentified ones. */
export function codeRabbitOutsideDiff({ reviews = [] }) {
  const { findings, unidentified } = codeRabbitOutsideFindings({ reviews });
  return findings.length + unidentified;
}

/** The reason a draft carries. The pr-loop mod holds this text by value (pr-loop-sync.test.mjs pins it). */
export const DRAFT_REASON = 'PR is a draft (no bot review on drafts)';

const CODERABBIT_REQUEST = /^@coderabbitai\s+(?:full\s+)?review\b/i;
const isBotAuthor = (user) => user?.type === 'Bot' || /\[bot\]$/i.test(user?.login || '');

/** Issue comments by a person (not a bot) whose trimmed body starts with "@coderabbitai review" or "@coderabbitai full review". */
export function coderabbitRequestComments(comments = []) {
  return (comments || []).filter((c) => !isBotAuthor(c?.user) && CODERABBIT_REQUEST.test((c?.body || '').trim()));
}

/**
 * The CodeRabbit PR reviews that finished: distinct commit_id among the app reviews with a non-empty body. A request that CodeRabbit
 * rate limited or skipped made none. The pr-loop mod counts this where a limit shows (coderabbitRoundsOf counts the request).
 */
export function coderabbitFinishedOf({ reviews = [] } = {}) {
  const bot = (reviews || []).filter((r) => isCodeRabbitUser(r?.user) && (r.body || '').trim().length > 0);
  return new Set(bot.map((r) => r.commit_id)).size;
}

/**
 * The CodeRabbit PR reviews bought so far. 0 with no bot review and no request. Else max(botReviews, requests + opening), where
 * botReviews = distinct commit_id among the CodeRabbit app reviews with a non-empty body (a thread-reply review has an empty one) and opening = 1 when the first bot review is older than the first
 * request (the automatic opening review was not asked for). Requests whose review is not in yet still count.
 */
export function coderabbitRoundsOf({ reviews = [], comments = [] } = {}) {
  // A thread reply makes a COMMENTED review with an empty body: it is no round. Any non-empty body is a round,
  // even one without the review sentence (a review of outside-diff or nitpick findings only).
  const bot = (reviews || []).filter((r) => isCodeRabbitUser(r?.user) && (r.body || '').trim().length > 0);
  const requests = coderabbitRequestComments(comments);
  if (bot.length === 0 && requests.length === 0) return 0;
  const botReviews = new Set(bot.map((r) => r.commit_id)).size;
  const at = (iso) => Date.parse(iso);
  const firstReview = Math.min(...bot.map((r) => at(r.submitted_at)));
  const firstRequest = Math.min(...requests.map((c) => at(c.created_at)));
  const opening = bot.length > 0 && requests.length > 0 && firstReview < firstRequest ? 1 : 0;
  return Math.max(botReviews, requests.length + opening);
}

const HANDLED_HEADING = /^\s*(?:#{1,6}\s+)?(?:\*\*|__)?Outside-diff:\s*handled(?:\*\*|__)?:?\s*$/i;
const TOP_BULLET = /^[-*+]\s+\S/;
const EMPTY_BULLET = /^[-*+]\s*$/;
const PLACEHOLDER_BULLET = /^[-*+]\s+<[^>]*>\s*$/;

/**
 * The top-level bullets under the "Outside-diff: handled" heading of the PR body, each with its indented detail lines
 * (one string per entry). Fences and HTML comments are skipped. A heading or a prose line ends the list.
 */
export function outsideDiffEntries(body) {
  const state = { inComment: false };
  let fence = null;
  let inList = false;
  const entries = [];
  for (const line of String(body ?? '').split(/\r?\n/)) {
    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
      continue;
    }
    const clean = stripComments(line, state);
    const open = FENCE_OPEN.exec(clean);
    if (open) { fence = { ch: open[1][0], len: open[1].length }; if (inList) return entries; continue; }
    if (HANDLED_HEADING.test(clean)) { if (inList) return entries; inList = true; continue; }
    if (!inList || clean.trim() === '' || EMPTY_BULLET.test(clean) || PLACEHOLDER_BULLET.test(clean)) continue;
    if (/^\s/.test(clean)) { if (entries.length > 0) entries[entries.length - 1] += `\n${clean}`; continue; }
    if (TOP_BULLET.test(clean)) entries.push(clean);
    else return entries;
  }
  return entries;
}

/** How many top-level bullets the "Outside-diff: handled" list holds. */
export const outsideDiffHandled = (body) => outsideDiffEntries(body).length;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does this entry name the finding: its marker id, or its exact path with its line or range? */
function entryNames(entry, finding) {
  if (new RegExp(`(?<![0-9a-f])${finding.id}(?![0-9a-f])`).test(entry.toLowerCase())) return true;
  const place = /^(.+):(\d+(?:[-–]\d+)?)$/.exec(finding.location ?? '');
  if (!place) return false;
  const lines = place[2].split(/[-–]/).join('[-–]L?');
  return new RegExp(`(?<![\\w./-])${escapeRegex(place[1])}(?:[:#]L?|\\s+lines?\\s+)${lines}(?!\\d)`).test(entry);
}

/**
 * What the PR body leaves open. { missing, short }: the findings no entry names, and how many of the unidentified
 * findings have no spare entry (an entry that names no known finding). Both 0 and [] = every finding is handled.
 */
export function outsideDiffOpen({ reviews, body }) {
  const { findings, unidentified } = codeRabbitOutsideFindings({ reviews });
  const entries = outsideDiffEntries(body);
  const missing = findings.filter((f) => !entries.some((e) => entryNames(e, f)));
  const spare = entries.filter((e) => !findings.some((f) => entryNames(e, f))).length;
  return { missing, short: Math.max(0, unidentified - spare) };
}

/** The text appended to the outside-diff reason: each finding no entry names (id and place), then the unidentified shortfall. */
function openFindingsText({ missing, short }) {
  const named = missing.map((f) => `${f.id}${f.location ? ` (${f.location})` : ''}`);
  const parts = [];
  if (named.length > 0) parts.push(`not named in the list: ${named.join(', ')}`);
  if (short > 0) parts.push(`${short} finding(s) without a marker id need one more entry each`);
  return `. ${parts.join('; ')}`;
}

// ---- The carry (PR D): READY accepts a CodeRabbit review of an EARLIER head -------------------------------------------
// A Minor-only round plus a small fix push needs no second review. CodeRabbit puts the severity in each INLINE comment
// (`**<picture>..</picture> Major** ·`); the review body has none, except in its outside-diff and nitpick sections. The reader is
// a minimal pattern on the raw text and fails closed: no marker is "unknown", and unknown counts as Major.
// pr-checkpoint.mjs and pr-review-loop.md name the same limit.
export const CARRY_MAX_LINES = 30;
const SEVERITY_MARK = /(?:<\/picture>|[\u{1F534}\u{1F7E0}\u{1F7E1}\u{1F535}\u{1F7E2}\u{1F9F9}])\s*(Critical|Major|Minor|Trivial|Nitpick)\b/giu;
const SEVERITY_OF = { critical: 'critical', major: 'major', minor: 'minor', trivial: 'minor', nitpick: 'minor' };
const SEVERITY_RANK = { unknown: 0, minor: 1, major: 2, critical: 3 };
const severityMarks = (text) => [...String(text ?? '').matchAll(SEVERITY_MARK)].map((m) => SEVERITY_OF[m[1].toLowerCase()]);

const REVIEW_SENTENCE = /Actionable comments posted:\s*(\d+)/;

/**
 * Is this a CodeRabbit review body worth reading? It holds the review sentence, an outside-diff section or a severity marker (the
 * live PR 205 and PR 221 outside-diff-only reviews have no sentence). The head review (codeRabbitHeadReview) and the carry
 * (reviewBlockers) both use this rule, so they cannot drift. It does not test for a notice: the head review does that itself.
 */
export function hasReviewContent(body) {
  const text = String(body ?? '');
  return REVIEW_SENTENCE.test(text) || OUTSIDE_DIFF_HEADING.test(text) || followUpFindings(text).found.length > 0 || severityMarks(text).length > 0;
}

/** 'critical', 'major', 'minor' (Trivial and Nitpick too) or 'unknown'. The highest marker in the text wins. */
export function codeRabbitSeverity(text) {
  return severityMarks(text).reduce((best, s) => (SEVERITY_RANK[s] > SEVERITY_RANK[best] ? s : best), 'unknown');
}

// An inline comment holds ONE finding, and its severity is the headline: the first content line, after the HTML comment markers,
// starts `**<picture>..</picture> Minor**` (or the emoji form). The prose can quote other marks (the #252 Minors quote a
// "🟠 Major" example), so the highest mark anywhere is wrong for an inline comment. No headline fails closed to codeRabbitSeverity.
const INLINE_HEADLINE = /^\*\*(?:<picture>[\s\S]*?<\/picture>|[\u{1F534}\u{1F7E0}\u{1F7E1}\u{1F535}\u{1F7E2}\u{1F9F9}])\s*(Critical|Major|Minor|Trivial|Nitpick)\*\*/iu;

/** The severity of one CodeRabbit inline comment: its headline mark, else the highest mark in the text, else 'unknown'. */
export function inlineCommentSeverity(text) {
  const first = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '').trimStart().split('\n', 1)[0];
  const m = INLINE_HEADLINE.exec(first);
  return m ? SEVERITY_OF[m[1].toLowerCase()] : codeRabbitSeverity(text);
}

/**
 * Round order (lane review-status-bugs, bug 2). A round is a CodeRabbit review object (commit_id, submitted_at) or a summary-only round
 * (the commit it covers, the comment updated_at). The summary comment is edited on every notice, chat update and re-summary, so its
 * updated_at says when it was last touched, not which commit it reviewed. The REVIEWED COMMIT decides: its place in the PR commit list
 * (`commits`, oldest first, [{ sha }]). The stamp only breaks a tie (same commit). It is the whole rule when no list is given, and
 * when ANY round names a commit the list does not hold (after a force-push): a pair that mixes a listed and an unlisted commit cannot be
 * ranked, and ranking only the listed pairs makes the order cycle, so the answer would depend on the input order.
 */
const commitRanks = (commits) => new Map((commits || []).flatMap((c, i) => (typeof c?.sha === 'string' ? [[c.sha.toLowerCase(), i]] : [])));

/** The ranks to compare rounds with: the list's ranks when it holds every commit in `shas`, else none (the stamp alone, a total order). */
function ranksFor(commits, shas) {
  const ranks = commitRanks(commits);
  return shas.every((sha) => ranks.has(String(sha ?? '').toLowerCase())) ? ranks : new Map();
}

/** < 0 when round a is older than round b, 0 for a tie, > 0 when a is newer. A round is { sha, at }. ranks comes from ranksFor: all or none. */
function compareRounds(a, b, ranks) {
  const ra = ranks.get(String(a.sha ?? '').toLowerCase());
  const rb = ranks.get(String(b.sha ?? '').toLowerCase());
  if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb;
  return a.at - b.at;
}

const isCodeRabbitRound = (r) => isCodeRabbitUser(r?.user) && String(r.body ?? '').trim() !== '';
const reviewRound = (r) => ({ sha: r.commit_id, at: Date.parse(r?.submitted_at || '') || 0 });
const newestReviewBy = (reviews, ranks) => (reviews || []).filter(isCodeRabbitRound)
  .reduce((best, r) => (best === null || compareRounds(reviewRound(r), reviewRound(best), ranks) >= 0 ? r : best), null);

/**
 * The PR's commit shas, oldest first, as [{ sha }]: the order newestCodeRabbitRound reads rounds by. [] when the read fails, so the stamp
 * decides (an unknown order is never a reason to stop). [] above COMMIT_LIST_CAP commits too: review-status reads 100 commits over
 * GraphQL and treats more as unknown, so cr-fix and cr-paid must rank rounds the same way (the "same carry source" rule).
 */
const COMMIT_LIST_CAP = 100;
export function readPrCommits(gh, owner, name, pr) {
  try {
    const list = [gh(['--paginate', '--slurp', `repos/${owner}/${name}/pulls/${pr}/commits?per_page=100`])].flat(2);
    return list.length > COMMIT_LIST_CAP ? [] : list.filter((c) => /^[0-9a-f]{40}$/i.test(c?.sha ?? '')).map((c) => ({ sha: c.sha.toLowerCase() }));
  } catch { return []; }
}

/** The newest CodeRabbit app review with a body (an empty body is a thread reply, no round), by reviewed commit then submitted_at. null when none. */
export function newestCodeRabbitReview(reviews, commits) {
  const rounds = (reviews || []).filter(isCodeRabbitRound);
  return newestReviewBy(rounds, ranksFor(commits, rounds.map((r) => r.commit_id)));
}

const CLEAN_ROUND = /No actionable comments were generated/i;

/** The commit named by a coverage marker of kind reviewed. 40 hex or null. */
function reviewedCoverage(text) {
  for (const m of text.matchAll(/final_review_risk_coverage:(\{[^}]*\})/g)) {
    try {
      const c = JSON.parse(m[1]);
      if (c.kind === 'reviewed' && /^[0-9a-f]{40}$/.test(c.coveredCommitId ?? '')) return c.coveredCommitId;
    } catch { /* not a marker */ }
  }
  return null;
}

/**
 * The commit a clean, reviewed summary covers: the coverage marker of kind reviewed. With no marker at all, the last "between <sha> and <sha>".
 * Text inside an in-progress block is ignored (see withoutInProgress).
 * A marker that exists but does not say reviewed (or cannot be read) gives null: the "between" line must not override it. 40 hex or null.
 */
function summaryCoveredCommit(body) {
  const text = withoutInProgress(body);
  if (text.includes('final_review_risk_coverage:')) return reviewedCoverage(text);
  const between = [...text.matchAll(/between\s+[0-9a-f]{40}\s+and\s+([0-9a-f]{40})/g)].pop();
  return between ? between[1] : null;
}

/** The trusted CodeRabbit summary when it is no notice and says no actionable comments. null otherwise. */
function cleanTrustedSummary(comments, commentEdits) {
  const summary = trustedCodeRabbitSummary(comments, commentEdits);
  return summary === null || codeRabbitNotice(summary.body) || !CLEAN_ROUND.test(String(summary.body)) ? null : summary;
}

/** The commit a trusted, clean, reviewed summary covers (a summary-only round when no review object holds it). 40 hex or null. */
export function cleanSummaryCommit(comments, commentEdits) {
  const summary = cleanTrustedSummary(comments, commentEdits);
  return summary === null ? null : summaryCoveredCommit(summary.body);
}

/**
 * C2: the CodeRabbit round the carry reads. A review object (newestCodeRabbitReview), or a clean round that left only the summary
 * comment (live PR 213: 0 review objects). The summary stands in for a zero-finding review of the commit it covers: { id: null,
 * commit_id, summaryOnly: true }. It counts only when it is trusted, is no notice, says no actionable comments, covers a commit
 * that is not the head, was written after the newest review object, and no review object holds that commit (the object has the findings).
 */
export function newestCodeRabbitRound({ reviews, comments, commentEdits, head, commits } = {}) {
  const object = newestCodeRabbitReview(reviews, commits);
  const summary = cleanTrustedSummary(comments, commentEdits);
  if (summary === null) return object;
  const covered = summaryCoveredCommit(summary.body);
  if (covered === null || covered === head) return object;
  if ((reviews || []).some((r) => isCodeRabbitUser(r?.user) && r.commit_id === covered)) return object;
  // The commit the summary covers against the commit of the review object; the summary's updated_at only breaks a tie. The object was
  // picked by the ranks of the review commits alone, so this pair is ranked by the list only when it holds both commits.
  const objectRound = object ? reviewRound(object) : null;
  const newer = objectRound === null || compareRounds({ sha: covered, at: commentStamp(summary) }, objectRound, ranksFor(commits, [covered, object.commit_id])) > 0;
  return newer ? { id: null, commit_id: covered, body: '', summaryOnly: true } : object;
}

// GitHub lists at most 300 files in a compare. A list that long may be cut off, and the PR's own files may be the ones cut.
const COMPARE_FILE_CAP = 300;

/**
 * Lines changed since the reviewed head, over the PR's own files only: additions plus deletions of each compare file that is
 * also in the PR file list (by its name or its old name). A merge of main that touches files outside the PR does not count.
 * Accepted limit: a change of main INSIDE a PR file counts, because the compare cannot tell it from a fix line.
 * A file that counts none (binary, pure rename) counts one, so such a push cannot hide under the limit. null (fail closed)
 * when the compare file list is missing, is full (300 or more), or holds a bad count, or when the PR file list is missing.
 */
export function deltaLinesOf(compare, prFiles) {
  const files = compare?.files;
  if (!Array.isArray(files) || files.length >= COMPARE_FILE_CAP) return null;
  if (!files.every((f) => Number.isInteger(f?.additions) && Number.isInteger(f?.deletions))) return null;
  if (!Array.isArray(prFiles) || !prFiles.every((f) => typeof f?.filename === 'string')) return null;
  const own = new Set(prFiles.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)));
  const mine = files.filter((f) => own.has(f.filename) || (f.previous_filename && own.has(f.previous_filename)));
  return mine.reduce((sum, f) => sum + Math.max(1, f.additions + f.deletions), 0);
}

/**
 * True when the head only merges main over the reviewed commit: the compare is "ahead" (the reviewed commit is an ancestor of the head) and every commit of
 * the PR's OWN list (pulls/N/commits: `prCommits`, [{ sha }]) that the compare holds has 2 or more parents. The compare also lists the commits that the merge
 * brought in from main (one parent each, live PR 685: 9 of 12); the PR list leaves those out, so only the author's commits decide. Accepted limit: a merge commit
 * that hides a real change inside it (an evil merge) passes THIS test; the merge-tail carry adds verifyMergeTail, which reads each merge in the local clone.
 * Fail closed: no own commit since the review, an unreadable or empty PR list (readPrCommits gives [] past its cap), a missing or non-list parents field, an empty
 * or cut compare list (GitHub lists 250 at most; total_commits above the list) and another status all give false. Pure.
 * Moved here from cr-paid.mjs (card prflow-merge-head-review); cr-paid.mjs still exports the same function.
 */
export function mergeOnlyOf(compare, prCommits) {
  if (compare?.status !== 'ahead') return false;
  const listed = compare.commits;
  if (!Array.isArray(listed) || listed.length === 0) return false;
  if (!Array.isArray(prCommits) || prCommits.length === 0) return false;
  if (Number.isInteger(compare.total_commits) && compare.total_commits > listed.length) return false;
  const own = new Set(prCommits.map((c) => String(c?.sha ?? '').toLowerCase()));
  const mine = listed.filter((c) => own.has(String(c?.sha ?? '').toLowerCase()));
  return mine.length > 0 && mine.every((c) => Array.isArray(c.parents) && c.parents.length >= 2);
}

// ---- the merge tail (card prflow-merge-head-review; seat rulings 2026-11-28 14:05 to 14:18) ----
const SHA40_STRICT = /^[0-9a-f]{40}$/;
const shortSha = (s) => String(s ?? '').slice(0, 7);
/** The time limit of the one best-effort fetch for a commit that the local clone lacks. */
export const MERGE_TAIL_FETCH_MS = 20000;

/** A git runner for verifyMergeTail: `(args, { timeout }) => { status, stdout, stderr }`. Runs git in `cwd`. Never throws; a spawn error is status 1. */
export function gitRunner(cwd = process.cwd()) {
  return (args, opts = {}) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: opts.timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    return { status: typeof r.status === 'number' ? r.status : 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

/**
 * A git runner that reads the clone's OBJECTS and nothing else (aegis pass, card prflow-merge-head-review). Git reads more than objects:
 * merge attributes (`merge=union` makes a conflicted merge exit 0), merge drivers in config, refs/replace and info/grafts all change what
 * `merge-tree`, `merge-base` and `rev-parse` answer. So the checks run in a new bare repository that borrows the clone's objects through
 * objects/info/alternates, with no system or global config, no replace objects and no graft file. A new bare repository has no HEAD
 * commit, so it also reads no .gitattributes from a tree. The environment is built from an allow list (PATH, SystemRoot, TEMP, TMP) plus an
 * empty HOME and XDG_CONFIG_HOME, never copied from the caller: no GIT_CONFIG_PARAMETERS or user attributes file reaches git. `real` is the runner of the clone (gitRunner). The fetch stays in the clone:
 * a bare repository with no remote cannot fetch for it. `.close()` removes the temporary folder.
 */
export function isolatedGitRunner(real) {
  const objects = real(['rev-parse', '--path-format=absolute', '--git-path', 'objects']).stdout.trim();
  if (!objects) throw new Error('the object folder of the clone could not be read');
  const root = mkdtempSync(path.join(os.tmpdir(), 'mt-iso-'));
  const cleanup = () => { try { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a locked temp folder must not replace the result */ } };
  try {
    const dir = path.join(root, 'repo');
    const home = path.join(root, 'home');
    const template = path.join(root, 'template');
    const emptyConfig = path.join(root, 'empty.gitconfig');
    for (const d of [home, template]) mkdirSync(d);
    writeFileSync(emptyConfig, '');
    // The environment is BUILT, never copied: only the variables that let git start (PATH, SystemRoot, TEMP, TMP) come from the parent, so no
    // GIT_CONFIG_*, GIT_COMMON_DIR, XDG_CONFIG_HOME or other setting of the caller can change what git answers (critic round, PR 797).
    const env = {};
    for (const key of Object.keys(process.env)) if (/^(PATH|SystemRoot|TEMP|TMP)$/i.test(key)) env[key] = process.env[key];
    Object.assign(env, { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig, GIT_NO_REPLACE_OBJECTS: '1', GIT_ATTR_NOSYSTEM: '1', GIT_GRAFT_FILE: path.join(root, 'no-grafts') });
    if (spawnSync('git', ['init', '--bare', '-q', `--template=${template}`, dir], { env, encoding: 'utf8', windowsHide: true }).status !== 0) throw new Error('git init --bare failed');
    mkdirSync(path.join(dir, 'objects', 'info'), { recursive: true });
    writeFileSync(path.join(dir, 'objects', 'info', 'alternates'), `${objects}\n`);
    const runEnv = { ...env, GIT_DIR: dir };
    const run = (args, opts = {}) => {
      if (args[0] === 'fetch') return real(args, opts);
      const r = spawnSync('git', args, { cwd: dir, env: runEnv, encoding: 'utf8', timeout: opts.timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
      return { status: typeof r.status === 'number' ? r.status : 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    };
    run.close = cleanup;
    return run;
  } catch (err) { cleanup(); throw err; }
}

/**
 * Why the merges after the reviewed commit R do not make the head H inherit the CodeRabbit review of R. { reasons }: [] means they do.
 * Every PR commit after R is a merge (mergeOnlyOf), the parent-1 chain from H reaches R, and each merge equals the AUTOMATIC merge of its two
 * parents: `git merge-tree --write-tree parent1 parent2` exits 0 (no conflict) and its tree is the tree of the merge, and parent 2 is an
 * ancestor of the base tip. A merge that was resolved or edited by hand, whatever it keeps, is never carried (seat ruling 14:18): a hand
 * edit can drop a change of main inside a PR file, and no review saw that. Fail closed on: git older than 2.38, a compare of 300 files
 * or more, a commit that is not in the local clone after one fetch, a chain that does not reach R, a merge with other than 2 parents.
 *
 * `run(args, { timeout })` is a git runner (gitRunner). `baseTip` is the sha of the base branch tip, read ONCE by the caller (row k): every
 * ancestor test uses it. The fetch names refs, never a bare sha: `git fetch --no-tags --quiet --no-write-fetch-head <remote> refs/pull/N/head refs/heads/<base>`.
 * It writes no local branch, no FETCH_HEAD and no worktree: it adds objects, and git may move the remote-tracking ref refs/remotes/<remote>/<base>.
 * `git merge-tree --write-tree` also only adds tree objects
 * to the object store, no ref and no worktree file. No help command is run: `git <x> --help` opens a browser on Git for Windows.
 */
export function verifyMergeTail({ run, reviewed, head, compare, prCommits, baseTip, prNumber, baseRef, remote } = {}) {
  const fail = (reason) => ({ reasons: [reason] });
  if (typeof run !== 'function') return fail('no git runner');
  if (![reviewed, head, baseTip].every((s) => SHA40_STRICT.test(String(s ?? '')))) return fail('the reviewed commit, the head or the base tip is not a full sha');
  if (!mergeOnlyOf(compare, prCommits)) return fail('a PR commit after the reviewed commit is not a merge');
  if (compare.base_commit?.sha !== reviewed) return fail('the compare does not start at the reviewed commit');
  if (!Array.isArray(compare.files)) return fail('the compare has no file list, so its size cannot be checked');
  if (compare.files.length >= COMPARE_FILE_CAP) return fail(`the compare lists ${COMPARE_FILE_CAP} files or more and may be cut off`);

  const version = run(['--version']);
  const v = /git version (\d+)\.(\d+)/.exec(version.stdout ?? '');
  if (version.status !== 0 || !v) return fail('the git version could not be read (merge-tree --write-tree needs git 2.38 or newer)');
  if (Number(v[1]) < 2 || (Number(v[1]) === 2 && Number(v[2]) < 38)) return fail(`git is older than 2.38 (${v[1]}.${v[2]}): merge-tree --write-tree is missing`);

  // The chain, read from the compare data alone: parent 1 of H, of that, and so on, down to R. Each step must be a two-parent commit of the PR.
  const parentsOf = new Map(compare.commits.map((c) => [String(c.sha).toLowerCase(), (c.parents ?? []).map((p) => String(p?.sha ?? '').toLowerCase())]));
  const own = new Set(prCommits.map((c) => String(c?.sha ?? '').toLowerCase()));
  const merges = [];
  for (let at = head; at !== reviewed;) {
    const ps = parentsOf.get(at);
    if (!ps || merges.length > parentsOf.size) return fail(`the parent-1 chain from the head does not reach the reviewed commit ${shortSha(reviewed)}`);
    if (ps.length !== 2 || !own.has(at)) return fail(`the commit ${shortSha(at)} on the chain is not a plain two-parent merge of the PR`);
    merges.push({ sha: at, p1: ps[0], p2: ps[1] });
    at = ps[0];
  }

  // Every commit the checks touch must be in the local clone. One best-effort fetch of named refs, then no carry.
  const wanted = [...new Set([reviewed, head, baseTip, ...merges.flatMap((m) => [m.sha, m.p1, m.p2])])];
  const absent = () => wanted.some((s) => run(['cat-file', '-e', `${s}^{commit}`]).status !== 0);
  if (absent()) {
    if (remote && Number.isInteger(prNumber) && baseRef) run(['fetch', '--no-tags', '--quiet', '--no-write-fetch-head', remote, `refs/pull/${prNumber}/head`, `refs/heads/${baseRef}`], { timeout: MERGE_TAIL_FETCH_MS });
    if (absent()) return fail('a commit is not in the local clone');
  }

  const reasons = [];
  for (const m of merges) {
    const label = shortSha(m.sha);
    const anc = run(['merge-base', '--is-ancestor', m.p2, baseTip]);
    if (anc.status === 1) reasons.push(`the second parent ${shortSha(m.p2)} of the merge ${label} is not on the base tip`);
    else if (anc.status !== 0) reasons.push(`the second parent ${shortSha(m.p2)} of the merge ${label} could not be tested against the base tip`);
    const auto = run(['merge-tree', '--write-tree', m.p1, m.p2]);
    if (auto.status === 1) { reasons.push(`the merge ${label} is not the automatic merge of its parents (git merge-tree finds a conflict)`); continue; }
    if (auto.status !== 0) { reasons.push(`git merge-tree could not merge the parents of ${label}`); continue; }
    const made = String(auto.stdout).split('\n')[0].trim();
    const have = run(['rev-parse', `${m.sha}^{tree}`]).stdout.trim();
    if (!SHA40_STRICT.test(made) || made !== have) reasons.push(`the merge ${label} is not the automatic merge of its parents`);
  }
  return { reasons };
}

// The CLI fix review line (cr-fix.mjs prints it; the author pastes it into the PR body): `CLI fix review: <from>..<head> <verdict>`.
// Verdict is clean, "N major", "N critical" or incomplete. Fences and HTML comments are skipped, as in parseProof.
const CLI_FIX_LINE = /^(?:[-*+]\s+)?CLI fix review:\s*([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})\s+(\S.*?)\s*$/i;

/** Every CLI fix review line of a PR body: [{ from, head, verdict }], the shas in lower case. [] for no body. Pure. */
export function parseCliFixReviews(body) {
  const out = [];
  const state = { inComment: false };
  let fence = null;
  for (const line of String(body ?? '').split(/\r?\n/)) {
    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
      continue;
    }
    const clean = stripComments(line, state);
    const open = FENCE_OPEN.exec(clean);
    if (open) { fence = { ch: open[1][0], len: open[1].length }; continue; }
    const m = CLI_FIX_LINE.exec(clean.trim());
    if (m) out.push({ from: m[1].toLowerCase(), head: m[2].toLowerCase(), verdict: m[3] });
  }
  return out;
}

function reviewBlockers({ newest, reviewComments }, head) {
  if (!newest) return ['no CodeRabbit review to carry'];
  if (!/^[0-9a-f]{40}$/.test(newest.commit_id ?? '') || newest.commit_id === head) return ['the newest CodeRabbit review names no earlier head'];
  if (newest.summaryOnly) return []; // a clean summary-only round has no findings and no inline comments
  // A notice (rate limit, skipped, failed) is never a review, even when it quotes review content.
  if (codeRabbitNotice(newest.body)) return ['the newest CodeRabbit review is a notice'];
  const stated = REVIEW_SENTENCE.exec(newest.body);
  // No sentence (an outside-diff or nitpick only review, live PR 205 review 5691905341): 0 inline comments, the body is still read.
  // A body with no sentence, no outside-diff section and no severity marker has nothing to read, so it fails closed.
  if (!hasReviewContent(newest.body)) return ['the newest CodeRabbit review has no review sentence'];
  if (!Array.isArray(reviewComments)) return ['the inline comments of the newest review were not read'];
  const blocks = [];
  const bodySeverity = codeRabbitSeverity(newest.body);
  if (bodySeverity === 'critical' || bodySeverity === 'major') blocks.push(`the review body lists a ${bodySeverity} finding`);
  // Best effort: a marker per outside-diff finding. Each finding carries two, so this only catches a body with none.
  const outside = Number(OUTSIDE_DIFF_HEADING.exec(newest.body)?.[1] ?? 0);
  if (outside > 0 && severityMarks(newest.body).length < outside) blocks.push('an outside-diff finding has no severity marker');
  // N counts the inline comments only (PR 204 review 5691302687: N 1, one inline comment, one more finding outside the diff).
  const inline = Number(stated?.[1] ?? 0);
  if (reviewComments.length < inline) blocks.push(`only ${reviewComments.length} of ${inline} inline comments were read`);
  for (const c of reviewComments) {
    const s = inlineCommentSeverity(c?.body);
    if (s !== 'minor') blocks.push(s === 'unknown' ? 'an inline comment has no severity marker' : `an inline comment is ${s}`);
  }
  return blocks;
}

function deltaBlockers(compare, prFiles) {
  if (compare?.status !== 'ahead') return [`the earlier head is not an ancestor of this head (compare: ${compare?.status ?? 'unread'})`];
  const lines = deltaLinesOf(compare, prFiles);
  if (lines === null) return ['the push since the reviewed head could not be measured'];
  return lines > CARRY_MAX_LINES ? [`the push since the reviewed head is ${lines} lines, over ${CARRY_MAX_LINES}`] : [];
}

/**
 * The PR body must hold a CLI fix review line for exactly this range: from is a prefix (7 or more hex) of the carried review's
 * commit, head is a prefix of the current head. Every line that names the range must say clean, except that a clean line
 * overrides `incomplete` lines for the range. Anything else blocks.
 */
function cliFixBlockers({ body, newest }, head) {
  const from = String(newest?.commit_id ?? '');
  const range = `${from.slice(0, 7)}..${String(head ?? '').slice(0, 7)}`;
  const mine = parseCliFixReviews(body).filter((l) => shaIsHead(l.from, from) && shaIsHead(l.head, String(head ?? '')));
  if (mine.length === 0) return [`the PR body has no "CLI fix review: ${range} clean" line (run scripts/github/cr-fix.mjs)`];
  // A clean line overrides `incomplete` lines (an earlier run that did not finish). A Major or Critical line never yields.
  const bad = mine.find((l) => l.verdict !== 'clean' && (l.verdict !== 'incomplete' || !mine.some((m) => m.verdict === 'clean')));
  return bad ? [`the CLI fix review of ${range} is "${bad.verdict}", not clean`] : [];
}

function fileBlockers({ prFiles, config, matchGlob }) {
  const { critical, parser } = config?.checkpoint ?? {};
  if (!Array.isArray(critical) || !Array.isArray(parser)) return ['the base review-router config lists no critical and parser files'];
  if (typeof matchGlob !== 'function') return ['no glob matcher'];
  if (!Array.isArray(prFiles) || prFiles.length === 0 || !prFiles.every((f) => typeof f?.filename === 'string')) return ['the PR file list was not read'];
  const paths = prFiles.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  try {
    const hit = paths.find((p) => [...critical, ...parser].some((g) => matchGlob(g, p)));
    return hit ? [`the PR changes a critical or parser file (${hit})`] : [];
  } catch { return ['a critical or parser glob could not be matched']; }
}

// skipRisk: the merge-tail path (seat ruling 14:05) carries an r3 or risk:high PR; the router must still name the head.
function scopeBlockers({ state, labels, cr }, head, { skipRisk = false } = {}) {
  const blocks = [];
  if (!state || state.head !== head) blocks.push('the review router has not classified this head');
  if (!skipRisk && (state?.class === 'r3' || (labels || []).some((n) => n === 'risk:high' || n === 'risk:r3'))) blocks.push('the PR is class r3 or risk:high');
  if (!cr || cr.status === 'pending') blocks.push('the CodeRabbit status is pending or unread');
  return blocks;
}

/**
 * Why a CodeRabbit review of an earlier head cannot stand for this head. [] means it can (the carry). Any missing input
 * is a reason: a failed fetch never makes a PR eligible. Needs the newest review, its inline comments, the compare of
 * that commit to the head, the PR files, the BASE branch's router config and a matchGlob (review-router.mjs).
 */
export function carryBlockers(args = {}) {
  return carryDecision(args).blockers;
}

/**
 * { blockers, mergeTail }. Two paths to a carry:
 * - the merge tail (card prflow-merge-head-review): `tail` ({ reasons }, from verifyMergeTail) is given with no reason, the compare starts at the reviewed
 *   commit (row j: a carry never chains), every own commit after it is a merge (mergeOnlyOf over `commits`), and the review of that commit passes the
 *   head-review test (`reviewedR`). It then skips the 30-line limit, the CLI fix line, the critical or parser file block and the r3 or risk:high block;
 *   it keeps the review, router and status blocks. A tail with a reason never carries by this path and adds its reasons to the old path's blockers.
 * - the old carry: a small push, a CLI fix review line, no critical or parser file, not r3 or risk:high.
 * No `tail`, or a head that is not a merge-only tail, takes the old path alone.
 */
function carryDecision({ head, newest, reviewComments, compare, prFiles, config, state, labels, cr, matchGlob, body, tail, commits, reviewedR } = {}) {
  const tailRead = Array.isArray(tail?.reasons);
  const mergeOnly = tailRead && compare?.base_commit?.sha === newest?.commit_id && mergeOnlyOf(compare, commits);
  if (mergeOnly && tail.reasons.length === 0) {
    const blockers = [
      ...reviewBlockers({ newest, reviewComments }, head),
      ...(reviewedR === true ? [] : ['the review of the earlier commit is not a CodeRabbit review of that commit']),
      ...scopeBlockers({ state, labels, cr }, head, { skipRisk: true }),
    ];
    return { blockers, mergeTail: true, old: [] };
  }
  const old = [
    ...reviewBlockers({ newest, reviewComments }, head),
    ...deltaBlockers(compare, prFiles),
    ...cliFixBlockers({ body, newest }, head),
    ...fileBlockers({ prFiles, config, matchGlob }),
    ...scopeBlockers({ state, labels, cr }, head),
  ];
  // A merge tail that did not pass explains itself, but never blocks a head that the old carry accepts on its own terms.
  // `old` is returned apart: cliOnly reads it, so a failed tail never turns "run cr-fix" into "post a paid review".
  return { blockers: mergeOnly && old.length > 0 ? [...tail.reasons, ...old] : old, mergeTail: false, old };
}

/**
 * { carried, cliOnly }. carried is { from, deltaLines } when the newest CodeRabbit review stands for the head (see carryBlockers), else null.
 * A merge-tail carry is { from, deltaLines: 0, mergeTail: true }: the merges added nothing the review did not see.
 * cliOnly is true when the CLI fix review line is the ONLY blocker: every other carry condition holds, so the author needs cr-fix.mjs, not a PR review.
 */
function carriedReview({ carry, reviews, head, comments, commentEdits, labels, cr, body, commits }) {
  const newest = newestCodeRabbitRound({ reviews, comments, commentEdits, head, commits });
  // The head-review test READY applies to a head, applied to the reviewed commit (R): a notice or a missing review of R is no review.
  const reviewedR = SHA40_STRICT.test(String(newest?.commit_id ?? '')) && codeRabbitHeadReview({ head: newest.commit_id, reviews, comments, commentEdits }).reviewedHead;
  const { blockers, mergeTail, old } = carryDecision({ ...carry, head, newest, state: routerState(comments), labels, cr, body, commits, reviewedR });
  const from = newest?.commit_id;
  const carried = blockers.length > 0 ? null : mergeTail ? { from, deltaLines: 0, mergeTail: true } : { from, deltaLines: deltaLinesOf(carry.compare, carry.prFiles) };
  return { carried, blockers, cliOnly: !mergeTail && old.length > 0 && old.length === cliFixBlockers({ body, newest }, head).length };
}

/** The reasons a head with no CodeRabbit review carries. The first two are for a draft and an unrouted PR; a person must not post a review request for either. */
export const NO_REVIEW_REASON = 'no CodeRabbit PR-bot review of the head commit (CLI/plugin output does not count). After a push, post "@coderabbitai review" once to start one';
export const NO_REVIEW_DRAFT_REASON = 'no CodeRabbit PR-bot review of the head commit. Draft: call pr_checkpoint {pr}; do not request a review';
export const NO_REVIEW_UNVERIFIED_REASON = 'no CodeRabbit PR-bot review of the head commit; re-run the review-router workflow for this head; do not request a review';
/** Only the CLI fix review line blocks the carry: run cr-fix.mjs and paste its line. Never a paid PR review. The prefix is the one the mod and the rule match. */
export const noReviewCliReason = (prNumber) => `no CodeRabbit PR-bot review of the head commit; the earlier review carries once the PR body has a clean CLI fix review line. Run node scripts/github/cr-fix.mjs --pr ${prNumber} and put its line in the PR body (or fix its findings, then run it again); do not request a review`;
const noReviewReason = (pull, need, cliOnly) => (pull.draft === true ? NO_REVIEW_DRAFT_REASON : need.unverified ? NO_REVIEW_UNVERIFIED_REASON : cliOnly ? noReviewCliReason(pull.number) : NO_REVIEW_REASON);

/** The 8 github-actions jobs every PR to main runs (ccv3-checks.yml, gitleaks.yml, no-work-user.yml). A test keeps it equal to those files. */
export const REQUIRED_CHECK_RUNS = Object.freeze(['ratchets', 'hooks', 'agentic-os', 'coordination-db', 'trivy', 'semgrep', 'gitleaks', 'no-work-user']);
/** Under this age a head with missing required jobs reads "not started"; older, "missing". A normal push starts them in about 2.5 min. */
const CHECKS_WAIT_MS = 10 * 60 * 1000;
const isBadRun = (c) => c.status !== 'completed' || !['success', 'neutral', 'skipped'].includes(c.conclusion);
// A look-alike name from another app is not one of the 8: it keeps the rule for other runs.
const isRequiredRun = (c, names) => names.includes(c.name) && c.app?.slug === 'github-actions';
const runStart = (c) => Date.parse(c.started_at ?? c.created_at ?? '');
const newerRun = (a, b) => ((b.id ?? 0) > (a.id ?? 0) || ((b.id ?? 0) === (a.id ?? 0) && runStart(b) > runStart(a)) ? b : a);

// The Actions workflow run of a job: details_url .../actions/runs/<run id>/job/<check-run id>. A re-run keeps the run id. An old-style
// url (.../runs/<check-run id>?check_suite_focus=true) or none has no run id: those runs share the key '?'.
const workflowRunOf = (c) => /\/actions\/runs\/(\d+)\//.exec(c.details_url ?? '')?.[1] ?? '?';

/** name -> the newest try per workflow run of each required job on the head. A re-run has a higher id, so only its last try counts;
 *  a second workflow run of the same job is its own key, so its green job never hides a failure of the first. */
function newestRequiredRuns(checkRuns, names) {
  const byName = new Map();
  for (const c of checkRuns.filter((r) => isRequiredRun(r, names))) {
    const tries = byName.get(c.name) ?? new Map();
    const key = workflowRunOf(c);
    tries.set(key, tries.has(key) ? newerRun(tries.get(key), c) : c);
    byName.set(c.name, tries);
  }
  return new Map([...byName].map(([name, tries]) => [name, [...tries.values()]]));
}

/** The required jobs with no good run, in two kinds: `absent` (no run at all) and `ended` (no newest try failed or still runs,
 *  but one ended skipped or neutral). A running or failed newest try has its own check line instead. */
function requiredGaps(newest, names) {
  const absent = [];
  const ended = [];
  for (const n of names) {
    const runs = newest.get(n) ?? [];
    if (runs.length === 0) absent.push(n);
    else if (!runs.some(isBadRun) && runs.some((c) => c.conclusion !== 'success')) ended.push(n);
  }
  return { absent, ended };
}

/** Milliseconds since the push: the first run on the head (bots start within seconds), else the commit time. NaN with neither. */
function pushAgeMs({ checkRuns, headCommittedAt, nowMs }) {
  const starts = checkRuns.map(runStart).filter(Number.isFinite);
  const pushed = starts.length > 0 ? Math.min(...starts) : Date.parse(headCommittedAt ?? '');
  return nowMs - pushed;
}

/** One line for every absent required job. With no push time the line says "not started": a missing time is no proof that the
 *  runs are lost. The line holds no minute count: the pr-loop mod keys its alerts on reason text, so one state must read the same
 *  at every poll. The minutes are requiredChecksAgeMin. */
function missingChecksReason(missing, head, age) {
  const at = `head ${head.slice(0, 7)}`;
  const list = missing.join(', ');
  if (!Number.isFinite(age)) return `required checks not started on ${at} (push time unknown): ${list}. Wait for them`;
  if (age < CHECKS_WAIT_MS) return `required checks not started on ${at}: ${list}. Wait for them`;
  return `required checks missing on ${at}: ${list}. GitHub may have lost the runs; push a new commit`;
}

/** One line for every required job whose newest run ended skipped or neutral: none of the 8 has a job-level if, so it must succeed. */
const endedChecksReason = (ended, head) => `required checks ended skipped or neutral on head ${head.slice(0, 7)}: ${ended.join(', ')}. A required job must end success`;
const noContractReason = (appContract) => `no app contract for this repo (${appContract?.problem ?? 'not read'}). Add its appRepos entry to review-router.config.json on CCv3 main (Dave's tap)`;

// ---------- card re-gate-ready-a: READY from the engine record (report-only by default) ----------
// The engine's record is evidence for READY. It never replaces a review in this card: with engine_gate.report_only true (the code
// fallback, and the shipped config) the record only fills `localReview`. With report_only false, no accepted record, or an open Major in the
// accepted records, is a reason. The enforce flip is DP2.6 and its own card (re-ready-enforce-flip).

const ENGINE_SHA40 = /^[0-9a-f]{40}$/;

// A local copy of the three small rules of scripts/github/local-review/record.mjs that READY needs (state root, branch folder name, open Major).
// It is a copy on purpose: an import would put record.mjs and file-lock.mjs into the import closure of land-none-check.mjs (BAND_CODE_FILES), a land-path
// file that this card does not own. Test ER15 pins every rule below against record.mjs, so a change there fails here.
const engineStateRoot = (env) => env.LOCAL_REVIEW_STATE_DIR || path.join(os.homedir(), '.claude', 'state', 'local-review');
function engineBranchSlug(branch) {
  const raw = String(branch ?? '');
  const slug = raw.replace(/[^A-Za-z0-9._-]/g, '-');
  if (raw.includes('..') || slug === '' || /^\.+$/.test(slug)) throw new Error(`branch name "${raw}" gives no usable folder name`);
  return slug;
}
/** Every record object of every run at one head, oldest file name first. A file that is not JSON is skipped; a missing folder gives []. */
function engineRecordsAt({ branch, head, env }) {
  if (!ENGINE_SHA40.test(String(head ?? '').toLowerCase())) throw new Error(`head "${head}" is not a 40-character sha`);
  const dir = path.join(engineStateRoot(env), engineBranchSlug(branch), String(head).toLowerCase());
  let names;
  try { names = readdirSync(dir); } catch (err) { if (err?.code === 'ENOENT') return []; throw err; }
  const out = [];
  for (const name of names.filter((n) => n.endsWith('.json') && !n.endsWith('.trace.json')).sort()) {
    try { out.push(JSON.parse(readFileSync(path.join(dir, name), 'utf8'))); } catch { /* not a record */ }
  }
  return out;
}
/** The open Majors over a list of records, one per finding id: critical or major, status open (none counts as open), confidence 3 or more (none counts as 3). */
function engineMajorsOpen(records) {
  const seen = new Map();
  for (const rec of records) {
    for (const f of rec?.findings ?? []) {
      const conf = typeof f?.confidence === 'number' && Number.isFinite(f.confidence) ? f.confidence : 3;
      if (!['critical', 'major'].includes(f?.severity) || (f.status ?? 'open') !== 'open' || conf < 3) continue;
      const key = f.id ?? `${f.file}|${f.startLine ?? f.line}|${f.title}`;
      if (!seen.has(key)) seen.set(key, f);
    }
  }
  return [...seen.values()];
}

/** engine_gate.report_only of the router config. Only the boolean false turns enforcement on: anything else reads as true (fail safe). */
export function engineReportOnlyOf(config) {
  return config?.engine_gate?.report_only !== false;
}

/**
 * Why a record does not count for READY, or null when it counts. One text per record, the first problem found.
 * source 'shadow' and selfCheck are refused although no writer sets them today (the card names them): a later writer is then refused by default.
 */
function engineRecordProblem(rec, { head, pinned, startHeads, finished, ledger, highRisk }) {
  if (rec?.head !== head) return 'record of another head';
  if (rec.source === 'shadow') return 'shadow record';
  if (rec.selfCheck) return 'selfCheck record';
  if (rec.trusted !== true) return 'record is not trusted';
  if (pinned.has(rec.runId)) return 'pinned-copy record (never read by READY)';
  // Card review-record-checks. The sweep marks a head BEFORE it runs a pinned copy there. A record at a marked head that no finish line names may
  // be the half-done record of a killed pinned run (the finish line, which carries pinned:true, was never written): never read it. Fail closed.
  if (startHeads.has(String(head).toLowerCase()) && !finished.has(rec.runId)) return 'pinned run at this head has no finished list line';
  if (rec.status !== 'ok' || rec.coverage?.complete !== true) return 'run is not complete';
  if (!Array.isArray(rec.findings)) return 'record has no findings array';
  if (typeof rec.cursorRunId !== 'string' || rec.cursorRunId === '') return 'record has no cursorRunId';
  if (!ledger.has(rec.cursorRunId)) return 'cursorRunId is not in the cursor ledger';
  if (!ENGINE_SHA40.test(String(rec.engineMainSha ?? ''))) return 'record has no engineMainSha';
  if (highRisk && rec.coverage?.selected === 0) return 'risk:high PR but the record covers 0 files';
  return null;
}

/**
 * The engine evidence for one head. records: the record objects at the head (any run). pinnedRunIds: run ids the sweep tagged pinned.
 * ledgerIds: ids in the cursor ledger. Returns { state: 'ok' | 'missing', reportOnly, runId, cursorRunId, engineMainSha, majorsOpen, ignored: [{ runId, why }], recordsSeen }.
 * Open Majors are recomputed over the accepted records only: the stored majorsOpen of a record is a union over every run at the head, with no trust filter.
 */
export function engineEvidence({ records = [], head, pinnedRunIds = [], startHeads = [], finishedRunIds = [], ledgerIds = [], labels = [], reportOnly = true } = {}) {
  const ctx = {
    head, pinned: new Set(pinnedRunIds), startHeads: new Set([...startHeads].map((h) => String(h).toLowerCase())), finished: new Set(finishedRunIds),
    ledger: new Set(ledgerIds), highRisk: labels.includes('risk:high'),
  };
  const accepted = [];
  const ignored = [];
  for (const rec of records) {
    const why = engineRecordProblem(rec, ctx);
    if (why) ignored.push({ runId: rec?.runId ?? null, why }); else accepted.push(rec);
  }
  accepted.sort((a, b) => String(a.ts ?? '').localeCompare(String(b.ts ?? '')) || String(a.runId).localeCompare(String(b.runId)));
  const newest = accepted.at(-1) ?? null;
  return {
    state: newest ? 'ok' : 'missing', reportOnly, runId: newest?.runId ?? null, cursorRunId: newest?.cursorRunId ?? null, engineMainSha: newest?.engineMainSha ?? null,
    majorsOpen: engineMajorsOpen(accepted).length, ignored, recordsSeen: records.length,
  };
}

export function evaluate({ pull, combined, checkRuns, threads, bodyEdits, reviews = [], comments = [], commentEdits, headCommittedAt, greptileAuto = true, commits = [], proofGate = true, appReviewers = 'greptile', appContract = null, nowMs = Date.now(), carry = null, engine = null }) {
  const head = pull.head.sha;
  const labels = pullLabelNames(pull);
  const dependabot = isDependabotPr(pull, commits);
  // appReviewers 'none' counts only where the proof gate is off (a repo that is not the CCv3 repo): the CCv3 repo never takes it.
  const appNone = appReviewers === 'none' && proofGate === false;
  const need = dependabot ? DEPENDABOT_NEED : appNone ? APP_NONE_NEED : verifiedBots(labels, comments, head, greptileAuto);
  const proof = proofResult({ gate: proofGate, dependabot, body: pull.body, head, labels, comments, commits });
  const run = latestGreptileRun(checkRuns);
  const greptile = greptileState(run);
  const greptileSummary = run?.output?.summary ?? null;

  // reviewedHead needs the check run (check-only state stays in `greptile`) AND a usable summary.
  // After a passed (or failed-but-scored) check, any summary problem is UNAVAILABLE with its own
  // reason: one @greptileai comment makes Greptile rewrite its summary.
  // A cancelled run (neutral) keeps `unavailable` true for older mod copies that read `unavailable` and
  // `rateLimited`; only its reason text says cancelled. When the labels do not require Greptile, the
  // raw state stays in `greptile`, `confidence`, `reviewedHead`, `lowConfidence` and `unavailable`, and a
  // reviewed head under the bar still blocks. Only `rateLimited` (a MISSING review) follows the requirement.
  const summary = greptile === 'reviewed' ? resolveSummary({ pull, comments, commentEdits, bodyEdits, head }) : null;
  const summaryProblem = summary ? summary.problem : null;
  const reviewedHead = greptile === 'reviewed' && summaryProblem === null;
  const unavailable = greptile === 'unavailable' || greptile === 'cancelled' || summaryProblem !== null;
  const lowConfidence = reviewedHead && summary.confidence < MIN_CONFIDENCE;

  const otherStatuses = (combined.statuses || []).filter((s) => !isCodeRabbitStatus(s));
  const badStatuses = otherStatuses.filter((s) => s.state !== 'success');
  // A required job counts by its newest try per workflow run only: a green re-run clears an old failure, a new failure blocks,
  // and a failure in one workflow run blocks whatever another run of the job did. Other runs keep their rule.
  const allRuns = checkRuns || [];
  // The CI floor: the CCv3 jobs for the CCv3 repo, the contract's required_checks for any other repo.
  const floor = proofGate ? REQUIRED_CHECK_RUNS : appContract?.contract?.required_checks ?? [];
  const required = newestRequiredRuns(allRuns, floor);
  const newestTries = new Set([...required.values()].flat());
  const badRuns = allRuns.filter((c) => !isGreptileRun(c) && (!isRequiredRun(c, floor) || newestTries.has(c))).filter(isBadRun);
  const gaps = requiredGaps(required, floor);
  const baseRef = pull.base?.ref;
  const unresolved = threads.filter((t) => !t.isResolved).length;
  const outsideDiff = codeRabbitOutsideDiff({ head, reviews });
  const outsideHandled = outsideDiffHandled(pull.body);
  const outsideOpen = outsideDiffOpen({ reviews, body: pull.body });

  const reasons = [];
  if (pull.merged) reasons.push('already merged');
  if (pull.state !== 'open') reasons.push(`PR is ${pull.state}`);
  if (pull.draft === true) reasons.push(DRAFT_REASON);
  reasons.push(...proof.problems);
  reasons.push(...(need.blockers ?? []));
  const greptileBlocks = greptileReasons({
    required: need.greptile, greptile, run, greptileSummary, unavailable, summaryProblem, lowConfidence, reviewedHead, confidence: summary?.confidence,
    failedOnHead: greptileFailedOnHead(checkRuns),
  });
  reasons.push(...greptileBlocks);
  // Say WHY Greptile is needed when the labels alone would not need it (the router check kept it).
  if (need.unverified && greptileBlocks.length > 0) reasons.push(`Greptile is required because ${need.unverified}`);
  if (unresolved > 0) reasons.push(`${unresolved} review thread(s) unresolved`);
  if (outsideOpen.missing.length > 0 || outsideOpen.short > 0) {
    reasons.push(`CodeRabbit lists ${outsideDiff} outside-diff finding(s) across its reviews of this PR (head ${head.slice(0, 7)}) and the PR body "Outside-diff: handled" list has ${outsideHandled}. Read the review body, then fix each finding or list it as handled by its marker id or its path:lines${openFindingsText(outsideOpen)}`);
  }
  for (const s of badStatuses) reasons.push(`status "${s.context}" is ${s.state}`);
  for (const c of badRuns) reasons.push(`check "${c.name}" is ${c.status}/${c.conclusion}`);
  // The CI workflows trigger only on pull_request to main: another base gets no runs, so it gets this line instead of the missing one.
  // The base line applies only to the CCv3 repo (PROOF_REPOS). Another repo is held to the jobs of its contract, and with no contract it is not ready.
  // requiredChecksAgeMin: whole minutes since the push, set only when the missing line is written and the push time is known.
  let requiredChecksAgeMin = null;
  if (proofGate && baseRef !== 'main') reasons.push(`base branch "${baseRef ?? '(none)'}" is not main: the required checks run only for PRs to main`);
  else if (!proofGate && !appContract?.contract) reasons.push(noContractReason(appContract));
  else {
    if (gaps.absent.length > 0) {
      const age = pushAgeMs({ checkRuns: allRuns, headCommittedAt, nowMs });
      if (Number.isFinite(age)) requiredChecksAgeMin = Math.max(0, Math.floor(age / 60000));
      reasons.push(missingChecksReason(gaps.absent, head, age));
    }
    if (gaps.ended.length > 0) reasons.push(endedChecksReason(gaps.ended, head));
  }
  if (pull.mergeable_state && pull.mergeable_state !== 'clean') reasons.push(`mergeable_state is "${pull.mergeable_state}"`);

  let coderabbit = null;
  let coderabbitReviewedHead = null;
  let coderabbitLimited = null;
  let coderabbitRateLimited = null;
  let coderabbitRetryMinutes = null;
  let coderabbitCarried = null;
  let coderabbitCarryBlockers = [];
  let coderabbitNotice = null;
  if (need.coderabbit) {
    const cr = codeRabbitHeadReview({ head, reviews, comments, statuses: combined.statuses || [], commentEdits, headCommittedAt, nowMs });
    coderabbit = cr.status;
    coderabbitReviewedHead = cr.reviewedHead;
    coderabbitLimited = cr.limited;
    coderabbitRateLimited = cr.rateLimited;
    coderabbitRetryMinutes = cr.retryMinutes;
    coderabbitNotice = cr.notice;
    // A summary can name the head while the review still runs; CodeRabbit's own status stays pending until it ends. Success, failure and
    // error add nothing here (the rate-limit text has its own reason). A rate-limited head already has a reason, so it is not doubled.
    if (!cr.rateLimited) {
      for (const s of (combined.statuses || []).filter((x) => isCodeRabbitStatus(x) && x.state === 'pending')) {
        reasons.push(`CodeRabbit status "${s.context}" is pending: the review of the head is still running`);
      }
    }
    if (cr.rateLimited) {
      reasons.push('CodeRabbit rate limited: head not reviewed (PR-bot review does not count; do not buy on-demand review)');
    } else if (!cr.reviewedHead) {
      // auto_incremental_review is off, so a push does not start a review. A rate-limit notice has its own branch above.
      // A Minor-only review of an earlier head plus a small push stands for the head (the carry). The carry runs BEFORE a skip
      // notice is read: a "Review skipped" notice blocks READY only when no carry applies (live PRs #230 and #231). A "Review failed"
      // notice never carries: the app tried the head and broke, so an earlier review is not the answer.
      const carryResult = cr.notice === 'failed' ? { carried: null, blockers: [], cliOnly: false }
        : carriedReview({ carry, reviews, head, comments, commentEdits, labels, cr, body: pull.body, commits });
      coderabbitCarried = carryResult.carried;
      // Only a carry whose inputs were read has blockers to show; a draft or unrouted PR never reads them.
      coderabbitCarryBlockers = carry ? carryResult.blockers : [];
      // A carried review is not a missing one: the skip notice then is no limit on this head.
      if (coderabbitCarried !== null) coderabbitLimited = false;
      else if (cr.limited) {
        reasons.push(`CodeRabbit ${cr.notice === 'skipped' ? 'skipped the review of' : 'review failed on'} the head (PR-bot review did not run; CLI/plugin output does not count)`);
        // Only the CLI fix review line is missing: say so too, so the pr-loop mod sends the author to cr-fix.mjs (CARRY_REASON_PREFIX).
        if (carryResult.cliOnly) reasons.push(noReviewCliReason(pull.number));
      } else reasons.push(noReviewReason(pull, need, carryResult.cliOnly));
    }
    if (need.unverified && !need.greptile && cr.reviewedHead !== true) reasons.push(`CodeRabbit is required because ${need.unverified}`);
  }

  // The engine record. null input = a repo or a caller that does not read it: nothing changes. Report-only (the default) adds no reason.
  const localReview = engine ? engineEvidence({ records: engine.records, head, pinnedRunIds: engine.pinnedRunIds, startHeads: engine.startHeads, finishedRunIds: engine.finishedRunIds, ledgerIds: engine.ledgerIds, labels, reportOnly: engine.reportOnly !== false }) : null;
  if (localReview && !localReview.reportOnly) {
    if (localReview.state === 'missing') reasons.push(`no trusted engine record for head ${head.slice(0, 7)} (engine_gate.report_only is false)`);
    else if (localReview.majorsOpen > 0) reasons.push(`the engine record holds ${localReview.majorsOpen} open Major finding(s) (engine_gate.report_only is false)`);
  }

  return {
    pr: pull.number, head, headShort: head.slice(0, 7), branch: pull.head.ref, reviewer: 'greptile',
    // false when main's .greptile/config.json turns automatic Greptile reviews off (autoReview []).
    greptileAuto,
    greptile, greptileSummary, confidence: reviewedHead ? summary.confidence : null, lowConfidence,
    reviewed: reviewedHead, reviewedHead, unavailable,
    coderabbit, coderabbitReviewedHead,
    // { from, deltaLines }: READY took a Minor-only CodeRabbit review of the earlier head `from`, plus a push of `deltaLines` lines or fewer, for this head.
    // null otherwise. coderabbitReviewedHead stays false for a carry: the head itself was not reviewed.
    coderabbitCarried,
    // Why the carry did not stand for the head: the carryBlockers strings. [] when carried or not tried. Never a reason: READY ignores it.
    coderabbitCarryBlockers,
    // 'skipped', 'failed' or 'rate limited': the CodeRabbit notice that applies to the head. null when none, or when the head was reviewed.
    // evaluateWithCarry reads it to skip the carry reads for a failed head, which never carries.
    coderabbitNotice,
    // N from "Outside diff range comments (N)" in the newest CodeRabbit review of the head. 0 when none. Blocks READY until handled.
    coderabbitOutsideDiff: outsideDiff,
    // true when a labelled PR has no CodeRabbit review because the app rate limited, skipped or failed; null when unlabelled.
    // false when a carry stands for the skipped head (coderabbitCarried is set): that review is not missing.
    coderabbitLimited,
    // true when that missing review is a rate limit or review limit (not a skip or a failure). null when unlabelled.
    // coderabbitRetryMinutes: CodeRabbit's own "next review in N minutes" figure from the notice, else null.
    // A rate-limited PR must not get an @coderabbitai review request (the pr-loop mod says so).
    coderabbitRateLimited, coderabbitRetryMinutes,
    // PR checkpoint fields the pr-loop mod reads: draft state, the label names, the requests people posted, and the rounds bought.
    isDraft: pull.draft === true, labels, coderabbitRequests: coderabbitRequestComments(comments).length, coderabbitRounds: coderabbitRoundsOf({ reviews, comments }), coderabbitReviews: coderabbitFinishedOf({ reviews }),
    // 'comment' or 'body': where the usable Greptile summary came from. null when none was used.
    summarySource: reviewedHead ? summary.source : null,
    // rateLimited is the pre-Greptile name for "the reviewer did not finish". Older mod copies read it.
    rateLimited: unavailable && need.greptile,
    // Every bot in `routing.required` reviewed the head (Greptile: reviewedHead; CodeRabbit: coderabbitReviewedHead).
    // True when no bot is required. The pr-loop mod keys on this, not on the Greptile-only `reviewedHead`.
    routedReviewed: (!need.greptile || reviewedHead) && (!need.coderabbit || coderabbitReviewedHead === true || coderabbitCarried !== null),
    // Which bots the labels require. `held` is a note, never a reason. `source` is 'default' with no review:* or risk:* label.
    routing: { required: [...(need.greptile ? ['greptile'] : []), ...(need.coderabbit ? ['coderabbit'] : [])], held: need.held, source: need.source, ...(need.unverified ? { unverified: need.unverified } : {}) },
    // P4b: the PR body proof. status is 'ok', 'missing' (no Proof type line), 'invalid', 'exempt' (Dependabot) or 'off' (other repos).
    proof: { required: proof.required, type: proof.type, status: proof.status, ...(proof.exemption ? { exemption: proof.exemption } : {}), problems: proof.problems },
    unresolved, totalThreads: threads.length, mergeable_state: pull.mergeable_state, prState: pull.state, merged: Boolean(pull.merged),
    // Whole minutes since the push while a required job has no run; null when none is missing or the push time is unknown.
    // A detail for people, never a reason: the reason text stays the same from poll to poll.
    requiredChecksAgeMin,
    // The engine record: null when not read (another repo, or a caller that passes no engine input). See engineEvidence.
    localReview,
    ready: reasons.length === 0, reasons,
  };
}

/**
 * Read .greptile/config.json from the BASE branch, never the PR head: a PR must not lower its own bar.
 * No file (404) = the dashboard default (Greptile reviews). Any other error is "cannot determine".
 */
function readGreptileAuto(baseRef) {
  let doc;
  try {
    doc = gh([`repos/${owner}/${name}/contents/.greptile/config.json?ref=${encodeURIComponent(baseRef)}`]);
  } catch (err) {
    if (/HTTP 404|Not Found/i.test(`${err.message}\n${err.stderr ?? ''}\n${err.stdout ?? ''}`)) return true;
    throw err;
  }
  return greptileAutoFrom(JSON.parse(Buffer.from(doc.content ?? '', 'base64').toString('utf8')));
}

/**
 * appReviewersOf for `repoName`, read from main of the PRIMARY checkout: review-router.config.json as committed on refs/heads/main of the
 * clone that owns `fromDir` (the git common dir, so a worktree and the primary give the same answer). Never the working tree and never a
 * branch: a PR must not lower its own bar. A folder that is not a git clone, no main branch, no config on main or a config that does not
 * parse is 'greptile'. The CCv3 repo never takes the app rule.
 */
export function appReviewersFromMain(repoName, fromDir) {
  if (PROOF_REPOS.has(String(repoName ?? '').toLowerCase())) return 'greptile';
  const config = configFromMain(fromDir);
  return config === null ? 'greptile' : appReviewersOf(config, repoName);
}

/** The contract of `repoName` from the same read as appReviewersFromMain: { contract, problem }. Never the working tree, never a branch. */
export function appContractFromMain(repoName, fromDir) {
  // No git read for the CCv3 repo: every READY poll of a CCv3 PR passes here.
  if (PROOF_REPOS.has(String(repoName ?? '').toLowerCase())) return appContractOf(null, repoName);
  const config = configFromMain(fromDir);
  return config === null ? { contract: null, problem: 'review-router.config.json on main cannot be read' } : appContractOf(config, repoName);
}

/** review-router.config.json as committed on refs/heads/main of the clone that owns `fromDir`, parsed, or null on any read problem. */
function configFromMain(fromDir) {
  const quiet = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1024 * 1024 };
  try {
    const common = execFileSync('git', ['-C', fromDir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], quiet).trim();
    if (!common) return null;
    const text = execFileSync('git', ['--git-dir', common, 'show', 'refs/heads/main:review-router.config.json'], quiet);
    return JSON.parse(text);
  } catch { return null; }
}

/** appReviewersFromMain for the live repo, from the clone that holds this script. */
function readAppReviewers() {
  return appReviewersFromMain(repo, path.dirname(fileURLToPath(import.meta.url)));
}

/** The lines of a JSONL file as parsed objects; a missing file gives []. A line that is not a JSON object is counted in `bad`. */
function readJsonl(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { if (err?.code === 'ENOENT') return { rows: [], bad: 0 }; throw err; }
  const rows = [];
  let bad = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try { const o = JSON.parse(line); if (o && typeof o === 'object' && !Array.isArray(o)) rows.push(o); else bad += 1; } catch { bad += 1; }
  }
  return { rows, bad };
}

/**
 * The engine input of evaluate for one head, read from disk (card re-gate-ready-a).
 * records: every record object at <state root>/<branch>/<head>/. pinnedRunIds: runId of each sweep line with pinned:true, from <state root>/cli-pairs/sweep-runs.jsonl.
 * startHeads: the heads of the sweep start marks (cli-pairs/sweep-starts.jsonl, written before each pinned run). finishedRunIds: every runId a sweep-runs.jsonl line names.
 * ledgerIds: the id of each line of the cursor ledger (CURSOR_REVIEW_LEDGER, else ~/.claude/state/cursor-review-ledger.jsonl).
 * A missing folder or file gives an empty list. A pinned list with a line that cannot be read THROWS: that line may hide a pinned run, so the
 * caller reads no record (fail closed). A damaged ledger line is skipped, as the ledger's own reader does: it can only drop an id, which refuses a record.
 */
export function readEngineInput({ branch, head, env = process.env }) {
  // READ ORDER (card review-record-checks, CLI run 1 finding 2): the records first, then the sweep list, the start marks and the ledger. The writers go the
  // other way (the sweep writes the mark, then the engine writes the record, then the sweep writes its finish line), so every record this reader lists
  // already has its mark on disk when the marks are read. Reading the marks first left a window where a record was listed with no mark.
  const records = engineRecordsAt({ branch, head, env });
  const sweep = readJsonl(path.join(engineStateRoot(env), 'cli-pairs', 'sweep-runs.jsonl'));
  if (sweep.bad > 0) throw new Error(`sweep-runs.jsonl holds ${sweep.bad} line(s) that cannot be read`);
  // The start marks the sweep writes before each pinned run. An unreadable line may hide a mark: fail closed, as above.
  const starts = readJsonl(path.join(engineStateRoot(env), 'cli-pairs', 'sweep-starts.jsonl'));
  if (starts.bad > 0) throw new Error(`sweep-starts.jsonl holds ${starts.bad} line(s) that cannot be read`);
  const ledgerFile = env.CURSOR_REVIEW_LEDGER || path.join(os.homedir(), '.claude', 'state', 'cursor-review-ledger.jsonl');
  return {
    records,
    pinnedRunIds: sweep.rows.filter((r) => r.pinned === true && typeof r.runId === 'string').map((r) => r.runId),
    startHeads: [...new Set(starts.rows.filter((r) => r.pinned === true && typeof r.head === 'string').map((r) => r.head.toLowerCase()))],
    finishedRunIds: sweep.rows.filter((r) => typeof r.runId === 'string').map((r) => r.runId),
    ledgerIds: readJsonl(ledgerFile).rows.filter((r) => typeof r.id === 'string').map((r) => r.id),
  };
}

/** engine_gate.report_only of the router config of the checkout this script runs from (never the PR's). Any read problem is true. */
function readEngineReportOnly() {
  try {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'review-router.config.json');
    return engineReportOnlyOf(JSON.parse(readFileSync(file, 'utf8')));
  } catch { return true; }
}

/** The engine input for the live PR. Only the CCv3 repo has engine records: another repo gets null (nothing changes). A read problem is an empty record list. */
function readLiveEngine(pull) {
  if (!PROOF_REPOS.has(repo.toLowerCase())) return null;
  const reportOnly = readEngineReportOnly();
  try { return { ...readEngineInput({ branch: pull.head.ref, head: pull.head.sha }), reportOnly }; } catch { return { records: [], pinnedRunIds: [], ledgerIds: [], reportOnly }; }
}

/** The value of fn(), or null when it throws: a failed carry fetch makes the PR not eligible, never an error. */
function attempt(fn) {
  try { return fn(); } catch { return null; }
}

/**
 * The four reads the carry needs, only for a PR whose CodeRabbit review does not name the head. Each read that fails is null,
 * and carryBlockers turns a null into "not eligible". The router config comes from the BASE branch: a PR must not lower its own bar.
 */
/** The remote of the local clone that points at THIS repo (owner/name), or '' when none does. Never guesses: origin may be another owner's repo. */
export function remoteOfRepo(run, repoOwner, repoName) {
  const out = run(['remote', '-v']);
  if (out.status !== 0) return '';
  const want = `${repoOwner}/${repoName}`.toLowerCase();
  for (const line of String(out.stdout).split('\n')) {
    // Only the (fetch) url: a remote that fetches from another owner and pushes here must not be fetched (aegis F1). Host must be github.com (F2).
    const [remote, rawUrl, kind] = line.split(/\s+/);
    if (!remote || !rawUrl || kind !== '(fetch)') continue;
    const url = rawUrl.toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '');
    if (/^(?:https?:\/\/(?:[^/@]*@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])/.test(url) && (url.endsWith(`/${want}`) || url.endsWith(`:${want}`))) return remote;
  }
  return '';
}

/** The merge-tail check of a merge-only head, in the local clone. { reasons }; any read or git failure is a reason, never a throw. */
function readMergeTail({ compare, commits, reviewed, head, base }) {
  let run = null;
  try {
    // The base tip is read ONCE here (row k); every ancestor test of verifyMergeTail uses this sha.
    const baseTip = gh([`repos/${owner}/${name}/git/ref/heads/${base.split('/').map(encodeURIComponent).join('/')}`])?.object?.sha;
    const real = gitRunner();
    run = isolatedGitRunner(real); // objects only: no attributes, drivers, replace refs or grafts of the clone (see isolatedGitRunner)
    return verifyMergeTail({ run, reviewed, head, compare, prCommits: commits, baseTip, prNumber: pr, baseRef: base, remote: remoteOfRepo(real, owner, name) });
  } catch (err) {
    return { reasons: [`the merge tail could not be checked: ${String(err?.message ?? err).split('\n')[0].slice(0, 120)}`] };
  } finally { run?.close?.(); }
}

function readCarry({ pull, reviews, comments, commentEdits, commits }) {
  const newest = newestCodeRabbitRound({ reviews, comments, commentEdits, head: pull.head.sha, commits });
  if (!newest?.commit_id || (!newest.id && !newest.summaryOnly)) return null;
  const files = attempt(() => gh(['--paginate', '--slurp', `repos/${owner}/${name}/pulls/${pr}/files?per_page=100`]).flat());
  const compare = attempt(() => gh([`repos/${owner}/${name}/compare/${newest.commit_id}...${pull.head.sha}`]));
  // Only a head whose own commits after the review are all merges pays for the local git reads. Any other head takes the old carry alone.
  const tail = compare && compare.base_commit?.sha === newest.commit_id && mergeOnlyOf(compare, commits)
    ? readMergeTail({ compare, commits, reviewed: newest.commit_id, head: pull.head.sha, base: pull.base.ref })
    : undefined;
  return {
    tail,
    // A summary-only round has no review object and no inline comments: nothing to read.
    reviewComments: newest.summaryOnly ? [] : attempt(() => gh(['--paginate', '--slurp', `repos/${owner}/${name}/pulls/${pr}/reviews/${newest.id}/comments?per_page=100`]).flat()),
    compare,
    // changed_files must match the list read: a short or long list is not the PR's files. Above 300 files: not eligible.
    prFiles: files && files.length === pull.changed_files && files.length <= 300 ? files : null,
    config: attempt(() => JSON.parse(Buffer.from(gh([`repos/${owner}/${name}/contents/review-router.config.json?ref=${encodeURIComponent(pull.base.ref)}`]).content ?? '', 'base64').toString('utf8'))),
  };
}

/** Does this result want the carry? CodeRabbit is required, did not review the head and did not rate limit, skip or fail. */
// A draft or an unrouted PR can never carry (scopeBlockers), so it pays for no read.
// A skipped head wants it too (live PRs #230, #231): coderabbitLimited is true for a skip, a failure and a rate limit, and only the
// rate limit is excluded here, and so is a failed head: evaluate() never carries one, so the four reads could not change the result.
const wantsCarry = (r) => r.routing.required.includes('coderabbit') && r.coderabbitReviewedHead === false && r.coderabbitRateLimited !== true
  && r.coderabbitNotice !== 'failed' && !r.isDraft && !r.routing.unverified;

/**
 * Evaluate once without the carry. Only a PR that wants it pays for the reads and the dynamic import. matchGlob lives in
 * review-router.mjs, which imports this file, so it is imported here and not at the top.
 */
export async function evaluateWithCarry(inputs, readCarryFn) {
  const first = evaluate(inputs);
  if (!wantsCarry(first)) return first;
  const carry = inputs.carry ?? readCarryFn(inputs);
  const matchGlob = await import('./review-router.mjs').then((m) => m.matchGlob, () => undefined);
  return carry ? evaluate({ ...inputs, carry: { ...carry, matchGlob } }) : first;
}

/** --fixture <file>: the evaluate inputs as JSON (plus carry, with no matchGlob). No gh call. The result says fixture: true. */
const fixturePath = opt('--fixture', null);

/**
 * The PR's commits from the GraphQL `allCommits(first:100){totalCount nodes}` read, oldest first, or [] when the read
 * holds fewer commits than the PR has (more than 100). [] means "not known": the Dependabot rule then gives no
 * exemption, and the RED commit test (redCommitProblem) runs only its head check. A list of exactly 100 with
 * totalCount 100 is whole.
 */
export function prCommitList(allCommits) {
  const nodes = allCommits?.nodes;
  if (!Array.isArray(nodes) || allCommits.totalCount > nodes.length) return [];
  // `sha` (oldest first) orders the CodeRabbit rounds by the reviewed commit (newestCodeRabbitRound) and the RED commit test; the Dependabot rule ignores it.
  return nodes.map((n) => ({
    sha: n.commit.oid,
    author: n.commit.author?.user?.login ?? null,
    githubSigned: n.commit.signature?.isValid === true && n.commit.signature?.wasSignedByGitHub === true,
  }));
}

/** Every gh read evaluate needs, for the live PR. A truncated page or a moved head throws: "cannot determine". */
function readLiveInputs() {
  const pull = gh([`repos/${owner}/${name}/pulls/${pr}`]);
  // Page sizes are explicit, and a truncated page is "cannot determine", never READY:
  // a failing check or open thread past the first page must not be dropped silently.
  const combined = gh([`repos/${owner}/${name}/commits/${pull.head.sha}/status?per_page=100`]);
  if ((combined.total_count ?? 0) > (combined.statuses || []).length) throw new Error(`more than ${combined.statuses.length} commit statuses`);
  const runsDoc = gh([`repos/${owner}/${name}/commits/${pull.head.sha}/check-runs?per_page=100`]);
  const checkRuns = runsDoc.check_runs;
  if ((runsDoc.total_count ?? 0) > checkRuns.length) throw new Error(`more than ${checkRuns.length} check runs`);
  // userContentEdits is newest first. The first 20 come with this query; a longer history is read page by page (readBodyEdits).
  // Comments are read apart, page by page (readIssueComments). More than 100 review threads is "cannot determine".
  // commits(last:1) is the head commit, for the CodeRabbit notice date.
  const q = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){headRefOid reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved}} userContentEdits(first:20){pageInfo{hasNextPage endCursor} nodes{editor{__typename login}}} commits(last:1){nodes{commit{oid committedDate}}} allCommits: commits(first:100){totalCount nodes{commit{oid author{user{login}} signature{isValid wasSignedByGitHub}}}}}}}';
  const g = gh(['graphql', '-f', `query=${q}`, '-f', `o=${owner}`, '-f', `r=${name}`, '-F', `n=${pr}`]);
  const prq = g.data.repository.pullRequest;
  const rt = prq.reviewThreads;
  if (rt.pageInfo.hasNextPage) throw new Error('more than 100 review threads');
  // Issue comments carry the Greptile summary (and CodeRabbit's), so every PR reads them. All pages, through the reader cr-fix.mjs uses.
  // REST finds the candidates; only the GraphQL body is parsed.
  const { comments, commentEdits } = readIssueComments(gh, owner, name, pr);
  const greptileAuto = readGreptileAuto(pull.base.ref);
  // Every PR reads the reviews: outside-diff findings in a CodeRabbit review body block READY whatever the labels.
  const reviews = gh(['--paginate', '--slurp', `repos/${owner}/${name}/pulls/${pr}/reviews?per_page=100`]).flat();
  const headCommit = prq.commits.nodes[0]?.commit;
  const headCommittedAt = headCommit?.oid === pull.head.sha ? headCommit.committedDate : undefined;
  // The GraphQL read must describe the head the REST read saw; a push in between is "cannot determine".
  // headRefOid, not the commit list: an empty list must still reach evaluate, which then denies the exemption.
  if (prq.headRefOid !== pull.head.sha) throw new Error(`head moved during the read (${String(prq.headRefOid).slice(0, 7)} vs ${pull.head.sha.slice(0, 7)})`);
  // Every commit's author account and GitHub signature, for the Dependabot rule. More than 100 commits = unknown.
  const ac = prq.allCommits;
  // `sha` (oldest first) orders the CodeRabbit rounds by the reviewed commit (newestCodeRabbitRound); the Dependabot rule ignores it.
  const commits = prCommitList(ac);
  return {
    pull, combined, checkRuns, threads: rt.nodes, bodyEdits: readBodyEdits(prq.userContentEdits, bodyEditsPageReader(gh, owner, name, pr)), reviews, comments, commentEdits, headCommittedAt, greptileAuto, commits,
    proofGate: PROOF_REPOS.has(repo.toLowerCase()),
    appReviewers: readAppReviewers(),
    appContract: appContractFromMain(repo, path.dirname(fileURLToPath(import.meta.url))),
    engine: readLiveEngine(pull),
  };
}

async function main() {
  if (!pr && !fixturePath) { console.error('usage: review-status.mjs <pr-number> [--repo owner/name] [--json] [--fixture file]'); process.exit(2); }
  let result;
  try {
    result = fixturePath
      ? { ...(await evaluateWithCarry(JSON.parse(readFileSync(fixturePath, 'utf8')), () => null)), fixture: true }
      : await evaluateWithCarry(readLiveInputs(), readCarry);
  } catch (err) {
    console.error(`review-status: could not determine (${String(err.message).split('\n')[0]})`);
    process.exit(2);
  }
  if (args.includes('--json')) console.log(JSON.stringify(result));
  else {
    console.log(`PR #${result.pr} head ${result.headShort} (${result.branch}): ${result.ready ? 'READY' : 'NOT READY'}`);
    console.log(`  Greptile: ${result.greptile} | review of head: ${result.reviewedHead ? 'yes' : 'NO'} | confidence: ${result.confidence === null ? 'n/a' : `${result.confidence}/5`} | unresolved threads: ${result.unresolved}/${result.totalThreads} | mergeable: ${result.mergeable_state}`);
    console.log(`  Proof: ${result.proof.type ?? 'none'} (${result.proof.status})`);
    for (const r of result.reasons) console.log(`  - ${r}`);
    if (result.coderabbitCarryBlockers?.length > 0) {
      console.log('  Carry blockers (why the earlier CodeRabbit review does not stand for this head):');
      for (const b of result.coderabbitCarryBlockers) console.log(`    - ${b}`);
    }
  }
  process.exit(result.ready ? 0 : 1);
}

// Run main() when executed directly. Compare real paths (fileURLToPath decodes %20 and
// non-ASCII; realpath follows junctions/symlinks) so a direct run can never silently skip
// main() and exit 0 -- land-pr.ps1 treats exit 0 as READY.
function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}
if (isDirectRun()) {
  main().catch((err) => {
    console.error(`review-status: could not determine (${String(err?.message).split('\n')[0]})`);
    process.exit(2);
  });
}
