// Tests for review-status.mjs. Run: node --test scripts/github/review-status.test.mjs
// READY and NOT READY outcomes, plus the fields the pr-loop mod reads.
import { test } from 'node:test';
import { readFileSync, readdirSync, writeFileSync, symlinkSync, unlinkSync, rmdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  evaluate,
  parseSummary,
  codeRabbitHeadReview,
  needsCodeRabbitReview,
  summaryCoversHead,
  mergeGraphqlComments,
  codeRabbitOutsideDiff,
  requiredBots,
  FAILED_UNREQUIRED_REASON,
  greptileAutoFrom,
} from './review-status.mjs';
// P4b proof gate: parseProof, PROOF_REASON_PREFIX, PROOF_TYPES, PROOF_REPOS, docsHeadVerified.
import * as RS from './review-status.mjs';
import { matchGlob as matchGlobFn } from './review-router.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
// The commit a RED line names. The default fixture has no commit list ([] = not known), so any 7 to 40 hex
// characters that are not the head pass. With a complete list the RED commit must be one of the PR's commits.
const RED_SHA = 'c'.repeat(7);

// The Evidence block from pr-and-commit-style.md. Every body `input()` builds carries one, so the READY
// tests that are about the reviews stay READY. The proof tests below change or remove it.
const fenced = (text) => `\`\`\`text\n${text}\n\`\`\`\n`;
const proofField = (key, sha, out) => `${key}: \`node --test x.test.mjs\` @ ${sha}\n${fenced(out)}`;
const proof = (head, type = 'bugfix') => {
  const lines = ['', '', '## Evidence', '', `Proof type: ${type}`, ''];
  if (type === 'docs') return lines.join('\n');
  const first = type === 'refactor' ? proofField('BEFORE', RED_SHA, '# fail 0') : proofField('RED', RED_SHA, 'not ok 1 - x');
  return `${lines.join('\n')}${first}\n${proofField('GREEN', head, '# fail 0')}`;
};

const body = (sha, score) =>
  `Summary text.\n<!-- greptile_comment -->\n<h2>Confidence Score: ${score}/5</h2>\n` +
  `<!-- greptile_confidence_score:${score} -->\n` +
  `<sub>Reviews (2) · Last reviewed commit: ["fix"](https://github.com/o/r/commit/${sha})</sub>\n` +
  `<!-- /greptile_comment -->`;

const run = (conclusion, status = 'completed', id = 2) => ({
  id, name: 'Greptile Review', app: { slug: 'greptile-apps' }, status, conclusion, output: { summary: 'Greptile has reviewed the Pull Request.' },
});

const GREPTILE_EDIT = { editor: { __typename: 'Bot', login: 'greptile-apps' } };

// Lane ready-no-check-runs: the 8 github-actions jobs every PR to main runs (ccv3-checks, gitleaks, no-work-user), all green.
// input() adds them to every head, so the tests about reviews stay READY once READY asks for these jobs. ids 101-108: away from the Greptile ids.
const CI_JOBS = ['ratchets', 'hooks', 'agentic-os', 'coordination-db', 'trivy', 'semgrep', 'gitleaks', 'no-work-user'];
const ciJob = (name, k, over = {}) => ({
  id: 101 + k, name, app: { slug: 'github-actions' }, status: 'completed', conclusion: 'success', started_at: '2026-10-26T00:31:00Z', ...over,
});
const CI_GREEN = CI_JOBS.map((name, k) => ciJob(name, k));
// A repo that is not the CCv3 repo: the contract review-status reads from CCv3 main, and its one CI job.
const APP_ENTRY = Object.freeze({ remote: 'origin', required_checks: ['checks'], reviewers: 'none', cli_review: false, migrations: 'none' });
const APP_OK = Object.freeze({ contract: APP_ENTRY, problem: null });
const APP_CHECKS = Object.freeze(ciJob('checks', 0, { id: 301 }));
/** CI_GREEN without the named jobs: a test swaps in its own run for one job instead of adding a second run of that name. */
const ciExcept = (...names) => CI_GREEN.filter((j) => !names.includes(j.name));

function input({ prBody = body(HEAD, 5), proofBody = proof(HEAD), runs = [run('success')], ci = CI_GREEN, threads = [], statuses = [], bodyEdits = [GREPTILE_EDIT] } = {}) {
  return {
    pull: { number: 111, state: 'open', merged: false, mergeable_state: 'clean', body: `${prBody}${proofBody}`, head: { sha: HEAD, ref: 'feat/x' }, base: { ref: 'main' } },
    combined: { statuses },
    checkRuns: [...runs, ...ci],
    threads,
    bodyEdits,
  };
}

test('READY: Greptile check succeeded on the head, summary names the head, confidence 5', () => {
  const r = evaluate(input());
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.reviewedHead, true);
  assert.equal(r.confidence, 5);
});

test('READY: confidence 4 meets the bar', () => {
  assert.equal(evaluate(input({ prBody: body(HEAD, 4) })).ready, true);
});

test('NOT READY: confidence 3 is below the bar and is flagged lowConfidence', () => {
  const r = evaluate(input({ prBody: body(HEAD, 3) }));
  assert.equal(r.ready, false);
  assert.equal(r.lowConfidence, true);
});

test('NOT READY: no Greptile check on the head yet', () => {
  const r = evaluate(input({ runs: [] }));
  assert.equal(r.ready, false);
  assert.equal(r.greptile, 'absent');
  assert.equal(r.unavailable, false);
});

test('NOT READY: a cancelled review (completed/neutral) is not a review', () => {
  const r = evaluate(input({ runs: [run('neutral')] }));
  assert.equal(r.ready, false);
  assert.equal(r.reviewedHead, false);
  assert.equal(r.unavailable, true);
  assert.equal(r.rateLimited, true, 'older mod copies read rateLimited');
});

test('READY: the newest Greptile run decides when an older one was cancelled', () => {
  const r = evaluate(input({ runs: [run('neutral', 'completed', 1), run('success', 'completed', 2)] }));
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('NOT READY: a newer Greptile run is still in progress', () => {
  const r = evaluate(input({ runs: [run('success', 'completed', 1), run(null, 'in_progress', 2)] }));
  assert.equal(r.ready, false);
  assert.equal(r.greptile, 'pending');
});

test('NOT READY: a summary naming an older commit is UNAVAILABLE, not pending', () => {
  const r = evaluate(input({ prBody: body(OLD, 5) }));
  assert.equal(r.ready, false);
  assert.equal(r.reviewedHead, false);
  assert.equal(r.unavailable, true);
});

test('NOT READY: a summary without a score is UNAVAILABLE', () => {
  const noScore = body(HEAD, 5).replace(/<!-- greptile_confidence_score:5 -->/, '');
  const r = evaluate(input({ prBody: noScore }));
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
  assert.ok(r.reasons.some((x) => /no confidence score/.test(x)));
});

test('NOT READY: a person editing the PR body after Greptile makes the summary unconfirmed', () => {
  const r = evaluate(input({ bodyEdits: [{ editor: { __typename: 'User', login: 'someone' } }, GREPTILE_EDIT] }));
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
  assert.ok(r.reasons.some((x) => /edited by someone after Greptile/.test(x)));
});

test('READY: an app editing the PR body after Greptile keeps the summary', () => {
  const r = evaluate(input({ bodyEdits: [{ editor: { __typename: 'Bot', login: 'coderabbitai' } }, GREPTILE_EDIT] }));
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('NOT READY: no body edit history, or none by Greptile, is untrusted', () => {
  const noHistory = input();
  delete noHistory.bodyEdits;
  assert.equal(evaluate(noHistory).ready, false);
  assert.equal(evaluate(input({ bodyEdits: [{ editor: { __typename: 'User', login: 'Rev4nchist' } }] })).ready, false);
});

// BE-A..BE-C: bodyEditsFrom takes one userContentEdits page (first:20). Like the comment edit history
// (74962d04), a history with more pages is distrusted, so a person's edit past page 1 cannot hide.
// BE-A breaks if bodyEditsFrom ignores pageInfo.hasNextPage (the more-pages history then stays READY).
// BE-B breaks if a history with no pageInfo at all is taken as complete. BE-C breaks if a complete page is dropped.
const BODY_EDIT_PAGE = (hasNextPage) => ({ pageInfo: { hasNextPage }, nodes: [GREPTILE_EDIT] });

test('BE-A: a PR body edit history with more pages is distrusted: NOT READY', () => {
  assert.equal(typeof RS.bodyEditsFrom, 'function', 'review-status.mjs exports bodyEditsFrom');
  const r = evaluate(input({ bodyEdits: RS.bodyEditsFrom(BODY_EDIT_PAGE(true)) }));
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
  // D-b (Dave 11-01): keep NOT READY, and the reason names the cause, so Dave knows why. A single page with more pages behind
  // it is not complete: readBodyEdits (BE-D..) fetches the rest, bodyEditsFrom alone never trusts it.
  assert.equal(typeof RS.MAX_BODY_EDITS, 'number', 'review-status.mjs exports MAX_BODY_EDITS');
  assert.ok(r.reasons.some((x) => x.includes(`more than ${RS.MAX_BODY_EDITS} PR body edits`)), r.reasons.join('; '));
});

// BE-D..BE-H: a history of more than one page is read whole (readBodyEdits), page by page like readIssueComments.
// GitHub returns userContentEdits newest first, and `after: endCursor` continues in that order, so the pages append.
const CR_BODY_EDIT = { editor: { __typename: 'Bot', login: 'coderabbitai' } };
const BE_PERSON_EDIT ={ editor: { __typename: 'User', login: 'someone' } };
const bePage = (nodes, next) => ({ pageInfo: { hasNextPage: next !== undefined, endCursor: next ?? null }, nodes });
const pagesOf = (...pages) => { const calls = []; return { calls, fetchPage: (c) => { calls.push(c); return pages[calls.length - 1]; } }; };

test('BE-D: Greptile edit on page 2 with only bot edits after it: the history is read whole, READY', () => {
  assert.equal(typeof RS.readBodyEdits, 'function', 'review-status.mjs exports readBodyEdits');
  const { calls, fetchPage } = pagesOf(bePage([GREPTILE_EDIT], undefined));
  const edits = RS.readBodyEdits(bePage([CR_BODY_EDIT], 'c1'), fetchPage);
  assert.deepEqual(calls, ['c1']);
  assert.deepEqual(edits, [CR_BODY_EDIT, GREPTILE_EDIT]);
  assert.equal(evaluate(input({ bodyEdits: edits })).ready, true);
});

test('BE-E: a person edit on page 2, between Greptile and the newest edit, is found: NOT READY with that login', () => {
  assert.equal(typeof RS.readBodyEdits, 'function', 'review-status.mjs exports readBodyEdits');
  const { calls, fetchPage } = pagesOf(bePage([BE_PERSON_EDIT], 'c2'), bePage([GREPTILE_EDIT], undefined));
  const edits = RS.readBodyEdits(bePage([CR_BODY_EDIT], 'c1'), fetchPage);
  assert.deepEqual(calls, ['c1', 'c2'], 'each page continues from the end cursor of the one before');
  assert.deepEqual(edits, [CR_BODY_EDIT, BE_PERSON_EDIT, GREPTILE_EDIT]);
  const r = evaluate(input({ bodyEdits: edits }));
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => /edited by someone after Greptile/.test(x)), r.reasons.join('; '));
});

test('BE-F: a history beyond the page cap is untrusted, and the reason names the cause', () => {
  assert.equal(typeof RS.readBodyEdits, 'function', 'review-status.mjs exports readBodyEdits');
  const calls = [];
  const fetchPage = (c) => { calls.push(c); return bePage([CR_BODY_EDIT], `c${calls.length}`); };
  assert.equal(RS.readBodyEdits(bePage([CR_BODY_EDIT], 'c0'), fetchPage, 3), null);
  assert.equal(calls.length, 3, 'stops at the cap');
  const r = evaluate(input({ bodyEdits: null }));
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
  assert.ok(r.reasons.some((x) => x.includes(`more than ${RS.MAX_BODY_EDITS} PR body edits`)), r.reasons.join('; '));
});

test('BE-G: a failing page read is untrusted, not a crash', () => {
  assert.equal(typeof RS.readBodyEdits, 'function', 'review-status.mjs exports readBodyEdits');
  const fetchPage = () => { throw new Error('HTTP 502'); };
  assert.equal(RS.readBodyEdits(bePage([GREPTILE_EDIT], 'c1'), fetchPage), null);
});

test('BE-H: a page with no cursor, a repeated cursor or no nodes is untrusted', () => {
  assert.equal(typeof RS.readBodyEdits, 'function', 'review-status.mjs exports readBodyEdits');
  const never = () => { throw new Error('must not fetch'); };
  assert.equal(RS.readBodyEdits({ pageInfo: { hasNextPage: true }, nodes: [GREPTILE_EDIT] }, never), null, 'no cursor');
  assert.equal(RS.readBodyEdits(bePage([GREPTILE_EDIT], 'c1'), () => bePage([CR_BODY_EDIT], 'c1')), null, 'repeated cursor');
  assert.equal(RS.readBodyEdits(bePage([GREPTILE_EDIT], 'c1'), () => ({ pageInfo: { hasNextPage: false } })), null, 'no nodes');
  assert.equal(RS.readBodyEdits(undefined, never), null, 'no first page');
  assert.deepEqual(RS.readBodyEdits(bePage([GREPTILE_EDIT], undefined), never), [GREPTILE_EDIT], 'one complete page needs no fetch');
});

test('BE-B: a PR body edit history with no pageInfo is distrusted too', () => {
  assert.equal(typeof RS.bodyEditsFrom, 'function', 'review-status.mjs exports bodyEditsFrom');
  assert.equal(RS.bodyEditsFrom({ nodes: [GREPTILE_EDIT] }), null);
  assert.equal(RS.bodyEditsFrom(undefined), null);
});

test('BE-C: a PR body edit history that fits one page is read as before: READY', () => {
  assert.equal(typeof RS.bodyEditsFrom, 'function', 'review-status.mjs exports bodyEditsFrom');
  const edits = RS.bodyEditsFrom(BODY_EDIT_PAGE(false));
  assert.deepEqual(edits, [GREPTILE_EDIT]);
  assert.equal(evaluate(input({ bodyEdits: edits })).ready, true);
});

test('NOT READY: a missing summary block is UNAVAILABLE, and the check-only state stays visible', () => {
  const r = evaluate(input({ prBody: 'A body without the block.' }));
  assert.equal(r.ready, false);
  assert.equal(r.reviewedHead, false);
  assert.equal(r.unavailable, true);
  assert.equal(r.greptile, 'reviewed');
  assert.ok(r.reasons.some((x) => /summary block is missing.*@greptileai/.test(x)));
});

test('NOT READY: an unresolved review thread blocks even at 5/5', () => {
  assert.equal(evaluate(input({ threads: [{ isResolved: false }] })).ready, false);
});

test('NOT READY: another failing check, reported in the shape the mod parses', () => {
  const other = { id: 9, name: 'Lint', app: { slug: 'github-actions' }, status: 'completed', conclusion: 'failure' };
  const r = evaluate(input({ runs: [run('success'), other] }));
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => /^check "Lint" is completed\/failure$/.test(x)), r.reasons.join('; '));
});

test('READY: a CodeRabbit commit status no longer blocks', () => {
  const r = evaluate(input({ statuses: [{ context: 'CodeRabbit', state: 'pending', description: 'Review rate limited' }] }));
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('the result carries prState and merged for the watcher', () => {
  const i = input();
  i.pull.state = 'closed';
  i.pull.merged = true;
  const r = evaluate(i);
  assert.equal(r.prState, 'closed');
  assert.equal(r.merged, true);
  assert.equal(r.ready, false);
});

test('parseSummary reads the head SHA and score, and returns nulls without a block', () => {
  assert.deepEqual(parseSummary(body(HEAD, 5)), { present: true, sha: HEAD, confidence: 5 });
  assert.deepEqual(parseSummary('no block'), { present: false, sha: null, confidence: null });
});

test('Greptile-only input unchanged when no CodeRabbit labels', () => {
  const r = evaluate(input());
  assert.equal(r.coderabbit, null);
  assert.equal(r.ready, true);
});

test('CodeRabbit: head review object counts when label review:coderabbit', () => {
  const reviews = [{
    user: { login: 'coderabbitai[bot]', type: 'Bot' },
    commit_id: HEAD,
    body: 'Actionable comments posted: 2',
  }];
  const i = input();
  i.pull.labels = [{ name: 'review:coderabbit' }];
  const r = evaluate({ ...i, reviews, comments: [] });
  assert.equal(r.coderabbitReviewedHead, true);
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('CodeRabbit: stale commit review does not count', () => {
  const reviews = [{
    user: { login: 'coderabbitai[bot]', type: 'Bot' },
    commit_id: OLD,
    body: 'Actionable comments posted: 1',
  }];
  const i = input();
  i.pull.labels = [{ name: 'review:coderabbit' }];
  const r = evaluate({ ...i, reviews, comments: [] });
  assert.equal(r.coderabbitReviewedHead, false);
  assert.equal(r.ready, false);
});

test('CodeRabbit: rate limit on status does not count as reviewed', () => {
  const i = input({
    statuses: [{ context: 'CodeRabbit', state: 'success', description: 'Review rate limited' }],
  });
  i.pull.labels = [{ name: 'review:deep' }];
  const r = evaluate({ ...i, reviews: [], comments: [] });
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => /rate limited/i.test(x)));
});

test('CodeRabbit: CLI-shaped user review never counts', () => {
  const reviews = [{
    user: { login: 'Rev4nchist', type: 'User' },
    commit_id: HEAD,
    body: 'Actionable comments posted: 9',
  }];
  const i = input();
  i.pull.labels = [{ name: 'review:coderabbit' }];
  const r = evaluate({ ...i, reviews, comments: [] });
  assert.equal(r.coderabbitReviewedHead, false);
  assert.equal(r.ready, false);
});

test('summaryCoversHead respects limit warning', () => {
  const limited = `Review limit reached\nbetween ${OLD} and ${HEAD}`;
  assert.equal(summaryCoversHead(limited, HEAD), false);
  assert.equal(needsCodeRabbitReview(['review:coderabbit']), true);
  assert.equal(codeRabbitHeadReview({ head: HEAD, reviews: [], comments: [], statuses: [] }).reviewedHead, false);
});

// ---------------------------------------------------------------------------------------------
// Greptile summary posted as an ISSUE COMMENT (live PRs #152 and #154, 2026-10-25/26).
// Failure modes: the comment is ignored; a stale or foreign comment is trusted; a body-edit check
// voids a comment summary; a reply with the marker from a person or another bot counts.
// ---------------------------------------------------------------------------------------------
const GREPTILE_BOT = { login: 'greptile-apps[bot]', type: 'Bot' };

// Real shape of the #154 comment (badge markup shortened). It has an open marker and NO closing one.
const greptileComment = (sha, score, { user = GREPTILE_BOT, id = 1, updated = '2026-10-26T00:59:46Z', marker = true, scoreMarker = true } = {}) => ({
  id,
  user,
  updated_at: updated,
  body:
    `${marker ? '<!-- greptile_summary -->\n\n' : ''}Greptile review (advisory). Dev Reviewer's gate decides merge readiness; a human merges.\n\n` +
    `<h2><a href="https://app.greptile.com/api/retrigger?id=87727944"></a>Confidence Score: ${score}/5</h2>\n\n` +
    `**[Medium impact]** The reviewed head appears safe to merge.\n\n<details><summary><h3>Summary</h3></summary>\n\nRenames the hook.\n</details>\n\n` +
    `${scoreMarker ? `<!-- greptile_confidence_score:${score} -->\n\n` : ''}` +
    `<sub>Reviews (5) · Last reviewed commit: ["fix(review): keep hook dedup across the ..."](https://github.com/rev4nchist/continuous-claude-v3/commit/${sha}) · [Reviewed by Greptile](https://www.greptile.com/?utm_source=greptile_review&utm_medium=github&utm_campaign=review_private)</sub>`,
});

// The body carries no Greptile block, as on #154 after Greptile moved to comments.
// commentEdits maps a comment id to its GraphQL userContentEdits (newest first). [] = never edited.
const neverEdited = (comments) => Object.fromEntries(comments.map((c) => [c.id, []]));
const withComments = (comments, over = {}) => {
  const { commentEdits = neverEdited(comments), ...rest } = over;
  return { ...input({ prBody: 'A plain body.', ...rest }), comments, commentEdits };
};

test('Greptile comment: a summary comment on the head counts, with its confidence', () => {
  const r = evaluate(withComments([greptileComment(HEAD, 5)]));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.reviewedHead, true);
  assert.equal(r.confidence, 5);
  assert.equal(r.summarySource, 'comment');
});

test('Greptile comment: a low score from the comment is flagged lowConfidence', () => {
  const r = evaluate(withComments([greptileComment(HEAD, 3)]));
  assert.equal(r.ready, false);
  assert.equal(r.lowConfidence, true);
  assert.equal(r.confidence, 3);
});

test('Greptile comment: a comment naming an older commit does not count', () => {
  const r = evaluate(withComments([greptileComment(OLD, 5)]));
  assert.equal(r.ready, false);
  assert.equal(r.reviewedHead, false);
  assert.equal(r.unavailable, true);
  assert.ok(r.reasons.some((x) => /comment names commit bbbbbbb, not the head/.test(x) && /@greptileai/.test(x)), r.reasons.join('; '));
});

test('Greptile comment: a person posting the same marker never counts', () => {
  const human = greptileComment(HEAD, 5, { user: { login: 'Rev4nchist', type: 'User' } });
  const r = evaluate(withComments([human]));
  assert.equal(r.ready, false);
  assert.equal(r.reviewedHead, false);
  assert.equal(r.unavailable, true);
});

test('Greptile comment: a Bot from another login never counts', () => {
  const other = greptileComment(HEAD, 5, { user: { login: 'coderabbitai[bot]', type: 'Bot' } });
  assert.equal(evaluate(withComments([other])).reviewedHead, false);
  const lookalike = greptileComment(HEAD, 5, { user: { login: 'greptile-apps-evil[bot]', type: 'Bot' } });
  assert.equal(evaluate(withComments([lookalike])).reviewedHead, false);
});

test('Greptile comment: the right login with type User never counts', () => {
  const r = evaluate(withComments([greptileComment(HEAD, 5, { user: { login: 'greptile-apps[bot]', type: 'User' } })]));
  assert.equal(r.reviewedHead, false);
});

test('Greptile comment: a Greptile bot comment without the summary marker never counts', () => {
  const r = evaluate(withComments([greptileComment(HEAD, 5, { marker: false })]));
  assert.equal(r.reviewedHead, false);
});

test('Greptile comment: a summary without the confidence marker is UNAVAILABLE', () => {
  const r = evaluate(withComments([greptileComment(HEAD, 5, { scoreMarker: false })]));
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
});

test('Greptile comment: a 7 character SHA prefix of the head counts; 6 characters do not', () => {
  assert.equal(evaluate(withComments([greptileComment(HEAD.slice(0, 7), 5)])).ready, true);
  assert.equal(evaluate(withComments([greptileComment(HEAD.slice(0, 6), 5)])).ready, false);
});

test('Greptile comment: a human body edit and a missing body block do not void a comment summary', () => {
  const edits = [{ editor: { __typename: 'User', login: 'someone' } }];
  const r = evaluate(withComments([greptileComment(HEAD, 4)], { bodyEdits: edits }));
  assert.equal(r.ready, true, r.reasons.join('; '));
  const noHistory = withComments([greptileComment(HEAD, 4)]);
  delete noHistory.bodyEdits;
  assert.equal(evaluate(noHistory).ready, true);
});

test('Greptile comment: the newest trusted comment decides', () => {
  const stale = greptileComment(OLD, 5, { id: 2, updated: '2026-10-26T02:00:00Z' });
  const fresh = greptileComment(HEAD, 5, { id: 1, updated: '2026-10-26T01:00:00Z' });
  assert.equal(evaluate(withComments([fresh, stale])).ready, false, 'newer comment names an older commit');
  const newer = greptileComment(HEAD, 5, { id: 3, updated: '2026-10-26T03:00:00Z' });
  assert.equal(evaluate(withComments([stale, newer])).ready, true);
});

test('Greptile comment: the check run is still required', () => {
  const r = evaluate(withComments([greptileComment(HEAD, 5)], { runs: [] }));
  assert.equal(r.ready, false);
  assert.equal(r.greptile, 'absent');
});

test('Greptile body fallback: the PR-body block still works with no comments, and keeps its edit check', () => {
  const ok = evaluate({ ...input(), comments: [] });
  assert.equal(ok.ready, true, ok.reasons.join('; '));
  assert.equal(ok.summarySource, 'body');
  const edited = evaluate({ ...input({ bodyEdits: [{ editor: { __typename: 'User', login: 'someone' } }, GREPTILE_EDIT] }), comments: [] });
  assert.equal(edited.ready, false);
  assert.ok(edited.reasons.some((x) => /edited by someone after Greptile/.test(x)));
});

test('Greptile comment: a stale comment does not block a body block that names the head', () => {
  const r = evaluate({ ...input(), comments: [greptileComment(OLD, 5)] });
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.summarySource, 'body');
});

test('Greptile summary missing from body and comments stays UNAVAILABLE with the old reason', () => {
  const r = evaluate(withComments([]));
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
  assert.equal(r.summarySource, null);
  assert.ok(r.reasons.some((x) => /summary block is missing.*@greptileai/.test(x)));
});

// ---------------------------------------------------------------------------------------------
// P0: anyone with write access can EDIT the Greptile comment (viewerCanUpdate is true on #154) and
// REST still reports greptile-apps[bot] as the author. The edit history is the only evidence.
// ---------------------------------------------------------------------------------------------
const USER_EDIT = { editor: { __typename: 'User', login: 'Rev4nchist' } };
const BOT_EDIT = { editor: { __typename: 'Bot', login: 'greptile-apps' } };

test('Greptile comment: a person editing the comment after Greptile is never READY, even naming the head at 5/5', () => {
  const forged = greptileComment(HEAD, 5);
  const r = evaluate(withComments([forged], { commentEdits: { [forged.id]: [USER_EDIT, BOT_EDIT] } }));
  assert.equal(r.ready, false);
  assert.equal(r.reviewedHead, false);
  assert.equal(r.unavailable, true);
  assert.ok(r.reasons.some((x) => /edited by Rev4nchist after Greptile/.test(x) && /@greptileai/.test(x)), r.reasons.join('; '));
});

test('Greptile comment: a person editing a comment Greptile never edited is never READY', () => {
  const forged = greptileComment(HEAD, 5);
  const r = evaluate(withComments([forged], { commentEdits: { [forged.id]: [USER_EDIT] } }));
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
});

test('Greptile comment: no edit history for the comment is untrusted', () => {
  const c = greptileComment(HEAD, 5);
  const r = evaluate(withComments([c], { commentEdits: {} }));
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
  const none = withComments([c]);
  delete none.commentEdits;
  assert.equal(evaluate(none).ready, false);
});

// Round 3 tightened this: once edited, EVERY editor must be the Greptile app. Before, another app's
// edit, or Greptile editing after a person, stayed READY.
test('Greptile comment: only Greptile edits stay READY; another app, or a person anywhere in the history, does not', () => {
  const c = greptileComment(HEAD, 5);
  const other = { editor: { __typename: 'Bot', login: 'coderabbitai' } };
  assert.equal(evaluate(withComments([c], { commentEdits: { [c.id]: [BOT_EDIT, BOT_EDIT] } })).ready, true);
  assert.equal(evaluate(withComments([c], { commentEdits: { [c.id]: [other, BOT_EDIT] } })).ready, false);
  assert.equal(evaluate(withComments([c], { commentEdits: { [c.id]: [BOT_EDIT, USER_EDIT] } })).ready, false, 'a person edited it earlier');
});

test('Greptile comment: an edited comment falls back to a body block that names the head', () => {
  const c = greptileComment(HEAD, 5);
  const r = evaluate({ ...input(), comments: [c], commentEdits: { [c.id]: [USER_EDIT, BOT_EDIT] } });
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.summarySource, 'body');
});

// ---------------------------------------------------------------------------------------------
// CodeRabbit comment shapes, copied from live PRs #154 (reviewed), #155 (skipped), 2026-10-26.
// ---------------------------------------------------------------------------------------------
const CR_BOT = { login: 'coderabbitai[bot]', type: 'Bot' };
const HEAD154 = '547d9ae24987323a33ebd6357e0a8405d861feff';
const BASE154 = '6a2da911243d4cd550cf01db073faad6c654108e';
const SUMMARY_MARKER = '<!-- This is an auto-generated comment: summarize by coderabbit.ai -->';
// The head commit was committed at 00:30; CodeRabbit's comments land after it unless a test says otherwise.
const HEAD_DATE = '2026-10-26T00:30:00Z';
const CR_REVIEWED_154 = {
  id: 10,
  updated_at: '2026-10-26T01:30:00Z',
  user: CR_BOT,
  body:
    '<!-- coderabbit-ai-generated:v1 -->\n\n<!-- This is an auto-generated comment: summarize by coderabbit.ai -->\n' +
    '<!-- recent_review_start -->\n\nNo actionable comments were generated in the recent review.\n\n' +
    `Reviewing files that changed from the base of the PR and between ${BASE154} and ${HEAD154}.\n\n` +
    `<!-- final_review_risk_coverage:{"sourceCommitId":"${HEAD154}","coveredCommitId":"${HEAD154}","kind":"reviewed"} -->\n`,
};
// One fixture, trimmed from the live coderabbitai[bot] comment 6406282914 on PR #155 (head af41b70):
// the picture markup and the autofix footer are cut; the notice text, Run configuration and both
// commit links are verbatim. Only id and updated_at are set here so the timestamp tests stay relative to HEAD_DATE.
const HEAD155 = 'af41b70318f8d7591a27bd16a66e1d65697c2e3d';
const CR_SKIPPED_155 = {
  id: 11,
  updated_at: '2026-10-26T01:00:00Z',
  user: CR_BOT,
  body: [
    '<!-- coderabbit-ai-generated:v1 -->',
    '',
    '<!-- This is an auto-generated comment: summarize by coderabbit.ai -->',
    '<!-- This is an auto-generated comment: skip review by coderabbit.ai -->',
    '',
    '> [!IMPORTANT]',
    '> ## Review skipped',
    '> ',
    '> Auto reviews are limited based on label configuration.',
    '> ',
    '> <details>',
    '> <summary><strong>:label: Required labels (at least one): 2</strong></summary>',
    '> <dl>',
    '> <dd>',
    '> ',
    '> * review:coderabbit',
    '> * review:deep',
    '> ',
    '> </dd>',
    '> </dl>',
    '> </details>',
    '> ',
    '> Please check the settings in the CodeRabbit UI or the `.coderabbit.yaml` file in this repository. To trigger a single review, invoke the `@coderabbitai review` command.',
    '> ',
    '> <details>',
    '> <summary><strong>Run configuration</strong></summary>',
    '> <dl>',
    '> <dd>',
    '> ',
    '> - **Source mode**: Auto',
    '> - **Repository**: [Rev4nchist/Continuous-Claude-v3](<https://github.com/Rev4nchist/Continuous-Claude-v3>)',
    '> - **Branch**: [feat/ccv3-cr-install](<https://github.com/Rev4nchist/Continuous-Claude-v3/tree/feat%2Fccv3-cr-install>)',
    `> - **File**: [.coderabbit.yaml](<https://github.com/Rev4nchist/Continuous-Claude-v3/blob/${HEAD155}/.coderabbit.yaml>)`,
    `> - **Commit**: [${HEAD155.slice(0, 7)}](<https://github.com/Rev4nchist/Continuous-Claude-v3/commit/${HEAD155}>)`,
    '> - **Layers**: Repository YAML',
    '> - **Review profile**: CHILL',
    '> - **Plan**: Essentials',
    '> ',
    '> </dd>',
    '> </dl>',
    '> </details>',
    '> ',
    '> You can disable this status message by setting the `reviews.review_status` to `false` in the CodeRabbit configuration file.',
    '',
    '<!-- end of auto-generated comment: skip review by coderabbit.ai -->',
    '',
  ].join('\n'),
};
const crInput = (head, comments, reviews = [], over = {}) => {
  const i = input();
  i.pull.head.sha = head;
  i.pull.labels = [{ name: 'review:coderabbit' }];
  i.checkRuns = [run('success'), ...CI_GREEN];
  i.pull.body = body(head, 5) + proof(head);
  return { ...i, reviews, comments, commentEdits: neverEdited(comments), headCommittedAt: HEAD_DATE, ...over };
};

test('CodeRabbit: the real #154 summary comment covers its head', () => {
  assert.equal(summaryCoversHead(CR_REVIEWED_154.body, HEAD154), true);
  assert.equal(summaryCoversHead(CR_REVIEWED_154.body, HEAD), false);
  const r = evaluate(crInput(HEAD154, [CR_REVIEWED_154]));
  assert.equal(r.coderabbitReviewedHead, true);
  assert.equal(r.coderabbitLimited, false);
});

test('CodeRabbit: the real #155 "Review skipped" notice never counts, even though it names the head', () => {
  assert.equal(summaryCoversHead(CR_SKIPPED_155.body, HEAD155), false);
  const r = evaluate(crInput(HEAD155, [CR_SKIPPED_155]));
  assert.equal(r.coderabbitReviewedHead, false);
  assert.equal(r.coderabbitLimited, true);
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => /CodeRabbit skipped/i.test(x)), r.reasons.join('; '));
});

test('CodeRabbit: a notice that keeps the coverage marker but says "Review failed" or "Rate limit exceeded" never counts', () => {
  const marker = `<!-- final_review_risk_coverage:{"coveredCommitId":"${HEAD}","kind":"reviewed"} -->`;
  const failed = `> [!CAUTION]\n> ## Review failed\n> The pull request is closed.\n${marker}`;
  const limited = `> [!WARNING]\n> ## Rate limit exceeded\n> Please wait 12 minutes.\n${marker}`;
  for (const text of [failed, limited, 'Review failed - The pull request is closed.\n' + marker]) {
    assert.equal(summaryCoversHead(text, HEAD), false, text);
  }
  const r = evaluate(crInput(HEAD, [{ id: 12, updated_at: '2026-10-26T01:00:00Z', user: CR_BOT, body: `${SUMMARY_MARKER}
${limited}` }]));
  assert.equal(r.coderabbitReviewedHead, false);
  assert.equal(r.coderabbitLimited, true);
});

test('CodeRabbit: a person posting a skip notice or a coverage marker is not CodeRabbit', () => {
  const human = { user: { login: 'Rev4nchist', type: 'User' }, body: CR_REVIEWED_154.body };
  assert.equal(evaluate(crInput(HEAD154, [human])).coderabbitReviewedHead, false);
  const fakeSkip = { user: { login: 'Rev4nchist', type: 'User' }, body: CR_SKIPPED_155.body };
  assert.equal(evaluate(crInput(HEAD155, [fakeSkip])).coderabbitLimited, false);
});

test('CodeRabbit: a labelled PR with no CodeRabbit output at all is pending, not limited', () => {
  const r = evaluate(crInput(HEAD, []));
  assert.equal(r.coderabbitReviewedHead, false);
  assert.equal(r.coderabbitLimited, false);
});

test('CodeRabbit: a real review on the head wins over an older skip notice', () => {
  const review = { user: CR_BOT, commit_id: HEAD, body: 'Actionable comments posted: 1' };
  const r = evaluate(crInput(HEAD, [CR_SKIPPED_155], [review]));
  assert.equal(r.coderabbitReviewedHead, true);
  assert.equal(r.coderabbitLimited, false);
});

test('CodeRabbit: the status rate limit also sets coderabbitLimited', () => {
  const i = crInput(HEAD, []);
  i.combined = { statuses: [{ context: 'CodeRabbit', state: 'success', description: 'Review rate limited' }] };
  assert.equal(evaluate(i).coderabbitLimited, true);
});

test('CodeRabbit: an unlabelled PR reports coderabbitLimited null', () => {
  assert.equal(evaluate(input()).coderabbitLimited, null);
});

// ---------------------------------------------------------------------------------------------
// In-progress summary (live PR #285, head 7e84114, 2026-11-04 06:37Z). CodeRabbit writes "between <A> and <HEAD>" at
// review START, inside its in-progress block, so that line is no proof the head was reviewed. Trimmed from the live body.
// ---------------------------------------------------------------------------------------------
const HEAD285 = '7e8411488c61a426993cf91285edeff121cb02ee';
const PREV285 = '26ad0afe6d2a04bc729bf9a0a9e3f6266a656a0c';
const IN_PROGRESS_START = '<!-- This is an auto-generated comment: review in progress by coderabbit.ai -->';
const IN_PROGRESS_END = '<!-- end of auto-generated comment: review in progress by coderabbit.ai -->';
const coverageMark285 = (covered, kind = 'reviewed') =>
  `<!-- final_review_risk_coverage:{"sourceCommitId":"${covered}","coveredCommitId":"${covered}","kind":"${kind}"} -->`;
const betweenLine = `Reviewing files that changed from the base of the PR and between ${PREV285} and ${HEAD285}.`;
const IN_PROGRESS_BLOCK = [
  IN_PROGRESS_START,
  '',
  '> [!NOTE]',
  '> Currently processing new changes in this PR. This may take a few minutes, please wait...',
  '',
  '<details>',
  '<summary><strong>Commits</strong></summary>',
  '',
  betweenLine,
  '',
  '</details>',
  '',
  IN_PROGRESS_END,
].join('\n');
const LIVE_0637 = [
  '<!-- coderabbit-ai-generated:v1 -->',
  '',
  SUMMARY_MARKER,
  IN_PROGRESS_BLOCK,
  '',
  '<!-- walkthrough_start -->',
  'Walkthrough text.',
  '<!-- walkthrough_end -->',
  '<!-- final_review_risk_start -->',
  coverageMark285(PREV285),
  'The guard still allows an install hidden inside `npx -c`.',
  '<!-- final_review_risk_end -->',
].join('\n');

test('summaryCoversHead: an in-progress block that names the head is no review, whatever the coverage marker names (live #285 06:37)', () => {
  assert.equal(summaryCoversHead(LIVE_0637, HEAD285), false);
  assert.equal(summaryCoversHead(LIVE_0637, PREV285), true, 'the marker still covers the previous commit');
});

test('summaryCoversHead: an in-progress block with no coverage marker is no review of the head', () => {
  const text = [SUMMARY_MARKER, IN_PROGRESS_BLOCK, '<!-- walkthrough_start -->'].join('\n');
  assert.equal(summaryCoversHead(text, HEAD285), false);
});

test('summaryCoversHead: the coverage marker wins over a "between" line (marker names an older commit)', () => {
  const text = [SUMMARY_MARKER, 'No actionable comments were generated in the recent review.', betweenLine, coverageMark285(PREV285)].join('\n');
  assert.equal(summaryCoversHead(text, HEAD285), false);
});

test('summaryCoversHead: a coverage marker of kind reviewed that names the head covers it', () => {
  const text = [SUMMARY_MARKER, betweenLine, coverageMark285(HEAD285)].join('\n');
  assert.equal(summaryCoversHead(text, HEAD285), true);
  assert.equal(summaryCoversHead([SUMMARY_MARKER, coverageMark285(HEAD285, 'incremental')].join('\n'), HEAD285), false, 'kind must be reviewed');
});

test('summaryCoversHead: with no in-progress block and no marker, the last "between" still covers the head', () => {
  assert.equal(summaryCoversHead([SUMMARY_MARKER, betweenLine].join('\n'), HEAD285), true);
});

test('summaryCoversHead: an in-progress start marker with no end marker fails closed', () => {
  const text = [SUMMARY_MARKER, IN_PROGRESS_START, '> Currently processing new changes in this PR.', betweenLine].join('\n');
  assert.equal(summaryCoversHead(text, HEAD285), false);
});

test('summaryCoversHead: a finished review after an in-progress block still counts', () => {
  const text = [SUMMARY_MARKER, IN_PROGRESS_BLOCK, '', 'Reviewed.', coverageMark285(HEAD285)].join('\n');
  assert.equal(summaryCoversHead(text, HEAD285), true);
});

test('summaryCoversHead: the in-progress markers match in any case and with other spacing (B2)', () => {
  const upper = IN_PROGRESS_BLOCK.replace(IN_PROGRESS_START, IN_PROGRESS_START.toUpperCase()).replace(IN_PROGRESS_END, IN_PROGRESS_END.toUpperCase());
  const spaced = IN_PROGRESS_BLOCK.replace(IN_PROGRESS_START, '<!--   This is an auto-generated comment:  review  in progress by CodeRabbit.ai   -->')
    .replace(IN_PROGRESS_END, '<!--end of auto-generated comment:   review in   progress by coderabbit.ai-->');
  for (const [name, block] of [['upper-cased', upper], ['re-spaced', spaced]]) {
    const text = [SUMMARY_MARKER, block, '<!-- walkthrough_start -->'].join('\n');
    assert.equal(summaryCoversHead(text, HEAD285), false, `${name}: the between line inside the block is hidden`);
    const done = [SUMMARY_MARKER, block, 'Reviewed.', coverageMark285(HEAD285)].join('\n');
    assert.equal(summaryCoversHead(done, HEAD285), true, `${name}: the end marker closes the block, so a later marker counts`);
  }
  const noEnd = [SUMMARY_MARKER, '<!-- THIS IS AN AUTO-GENERATED COMMENT: REVIEW IN PROGRESS BY CODERABBIT.AI -->', betweenLine].join('\n');
  assert.equal(summaryCoversHead(noEnd, HEAD285), false, 'an upper-cased start with no end still fails closed');
});

test('summaryCoversHead: the start pattern does not match the end marker (B2)', () => {
  const onlyEnd = [SUMMARY_MARKER, IN_PROGRESS_END, betweenLine].join('\n');
  assert.equal(summaryCoversHead(onlyEnd, HEAD285), true, 'a lone end marker opens no block, so the later between line stands');
});

test('CodeRabbit: the live #285 in-progress summary on a head with no review is NOT READY, with the no-review reason', () => {
  const summary = { id: 285, updated_at: '2026-11-04T06:37:01Z', user: CR_BOT, body: LIVE_0637 };
  const prevReview = { id: 901, user: CR_BOT, commit_id: PREV285, submitted_at: '2026-11-04T03:21:00Z', body: 'Actionable comments posted: 1' };
  const i = crInput(HEAD285, [summary], [prevReview], { headCommittedAt: '2026-11-04T06:25:08Z' });
  assert.equal(codeRabbitHeadReview({ head: HEAD285, reviews: [prevReview], comments: [summary], commentEdits: i.commentEdits, headCommittedAt: i.headCommittedAt }).reviewedHead, false);
  const r = evaluate(i);
  assert.equal(r.coderabbitReviewedHead, false);
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => /no CodeRabbit PR-bot review of the head commit/.test(x)), r.reasons.join('; '));
});

// B1: evaluate() drops every CodeRabbit commit status from badStatuses. A summary that names the head can still be a review in
// progress, and CodeRabbit's own status is pending while it runs. A pending CodeRabbit status on a routed PR blocks READY.
const FINISHED_285 = { id: 286, updated_at: '2026-11-04T06:40:00Z', user: CR_BOT, body: [SUMMARY_MARKER, 'No actionable comments were generated in the recent review.', betweenLine, coverageMark285(HEAD285)].join('\n') };
const finished285 = (statuses) => {
  const i = crInput(HEAD285, [FINISHED_285], [], { headCommittedAt: '2026-11-04T06:25:08Z' });
  return evaluate({ ...i, combined: { statuses } });
};

test('CodeRabbit (B1): a summary that names the head with a PENDING CodeRabbit status is NOT READY; the same with success is READY', () => {
  const pending = finished285([{ context: 'CodeRabbit', state: 'pending', description: 'Review in progress' }]);
  assert.equal(pending.coderabbitReviewedHead, true, 'the summary names the head');
  assert.equal(pending.ready, false);
  assert.ok(pending.reasons.includes('CodeRabbit status "CodeRabbit" is pending: the review of the head is still running'), pending.reasons.join('; '));
  const done = finished285([{ context: 'CodeRabbit', state: 'success', description: 'Review completed' }]);
  assert.equal(done.ready, true, done.reasons.join('; '));
  for (const state of ['failure', 'error']) {
    const r = finished285([{ context: 'CodeRabbit', state, description: 'x' }]);
    assert.ok(!r.reasons.some((x) => /CodeRabbit status/.test(x)), `${state} adds no pending reason`);
  }
});

test('CodeRabbit (B1): a pending CodeRabbit status on a PR that does not need CodeRabbit does not block', () => {
  const i = crInput(HEAD285, [FINISHED_285], [], { headCommittedAt: '2026-11-04T06:25:08Z' });
  i.pull.labels = [];
  assert.ok(!evaluate({ ...i, combined: { statuses: [{ context: 'CodeRabbit', state: 'pending' }] } }).reasons.some((x) => /CodeRabbit status/.test(x)));
});

// B3: an in-progress block that names the head, beside a clean earlier round, must not look like a clean round of the head.
test('CodeRabbit (B3): the carry path does not read an in-progress head as a clean reviewed round', () => {
  const inProgress = { id: 287, updated_at: '2026-11-04T06:37:01Z', user: CR_BOT, body: [SUMMARY_MARKER, IN_PROGRESS_BLOCK, 'No actionable comments were generated in the recent review.'].join('\n') };
  const edits = { 287: [] };
  assert.equal(RS.cleanSummaryCommit([inProgress], edits), null, 'the between line inside the block names the head but is no covered commit');
  assert.equal(RS.newestCodeRabbitRound({ reviews: [], comments: [inProgress], commentEdits: edits, head: HEAD285 }), null, 'no round to carry');
  const earlier = { id: 901, user: CR_BOT, commit_id: PREV285, submitted_at: '2026-11-04T03:21:00Z', body: 'No actionable comments were generated in the recent review.' };
  const round = RS.newestCodeRabbitRound({ reviews: [earlier], comments: [inProgress], commentEdits: edits, head: HEAD285 });
  assert.equal(round?.commit_id, PREV285, 'the clean earlier round stays the newest round');
  assert.notEqual(round?.commit_id, HEAD285);
  assert.equal(evaluate(crInput(HEAD285, [inProgress], [earlier], { headCommittedAt: '2026-11-04T06:25:08Z' })).coderabbitReviewedHead, false);
});

// ---------------------------------------------------------------------------------------------
// Review round: the notice and the coverage marker come only from the newest CodeRabbit SUMMARY
// comment (marker "summarize by coderabbit.ai"), the notice only when newer than the head commit,
// and the coverage only when nobody but an app edited the comment.
// ---------------------------------------------------------------------------------------------
// A notice with its commit line removed: only the date can tie it to the head.
const NO_SHA_SKIPPED = { ...CR_SKIPPED_155, body: CR_SKIPPED_155.body.replace(/\n> - \*\*(?:File|Commit)\*\*:.*(?=\n)/g, '') };

test('CodeRabbit: a notice with no commit, from before the head commit, is stale and does not report LIMITED', () => {
  const stale = { ...NO_SHA_SKIPPED, updated_at: '2026-10-26T00:10:00Z' };
  const r = evaluate(crInput(HEAD155, [stale]));
  assert.equal(r.coderabbitReviewedHead, false);
  assert.equal(r.coderabbitLimited, false);
  assert.ok(r.reasons.some((x) => /no CodeRabbit PR-bot review of the head/.test(x)), r.reasons.join('; '));
});

test('CodeRabbit: a chat reply that says "Review limit reached" is not a notice', () => {
  const reply = { id: 13, updated_at: '2026-10-26T02:00:00Z', user: CR_BOT, body: 'Review limit reached for this plan, as you asked.' };
  const r = evaluate(crInput(HEAD155, [reply]));
  assert.equal(r.coderabbitLimited, false);
});

test('CodeRabbit: only the NEWEST summary comment decides the notice', () => {
  const newer = { ...CR_REVIEWED_154, id: 14, updated_at: '2026-10-26T03:00:00Z' };
  const r = evaluate(crInput(HEAD155, [CR_SKIPPED_155, newer]));
  assert.equal(r.coderabbitLimited, false);
});

test('CodeRabbit: with no head commit date a notice with no commit cannot be tied to the head, so it does not count', () => {
  const r = evaluate(crInput(HEAD155, [NO_SHA_SKIPPED], [], { headCommittedAt: undefined }));
  assert.equal(r.coderabbitLimited, false);
  assert.equal(r.ready, false);
});

test('CodeRabbit: a chat reply echoing the coverage text never counts as a review', () => {
  const echo = { id: 15, updated_at: '2026-10-26T02:00:00Z', user: CR_BOT, body: CR_REVIEWED_154.body.replace(SUMMARY_MARKER, '') };
  assert.equal(evaluate(crInput(HEAD154, [echo])).coderabbitReviewedHead, false);
});

test('CodeRabbit: a person editing the summary comment after CodeRabbit voids its coverage', () => {
  const cr = { editor: { __typename: 'Bot', login: 'coderabbitai' } };
  const person = { editor: { __typename: 'User', login: 'Rev4nchist' } };
  const edited = evaluate(crInput(HEAD154, [CR_REVIEWED_154], [], { commentEdits: { 10: [person, cr] } }));
  assert.equal(edited.coderabbitReviewedHead, false);
  const earlier = evaluate(crInput(HEAD154, [CR_REVIEWED_154], [], { commentEdits: { 10: [cr, person] } }));
  assert.equal(earlier.coderabbitReviewedHead, false, 'a person edited it earlier: the history is no longer app-only');
  const unknown = evaluate(crInput(HEAD154, [CR_REVIEWED_154], [], { commentEdits: {} }));
  assert.equal(unknown.coderabbitReviewedHead, false);
});

// XR-b7e03c4-2: once the summary comment has edits, every editor must be the CodeRabbit app
// (GraphQL login coderabbitai, type Bot), the same rule as the Greptile comment.
const CR_EDIT = { editor: { __typename: 'Bot', login: 'coderabbitai' } };
const crEdits = (edits) => evaluate(crInput(HEAD154, [CR_REVIEWED_154], [], { commentEdits: { 10: edits } }));

test('CodeRabbit comment editors: a human anywhere in the edit history of an edited summary is not counted', () => {
  const person = { editor: { __typename: 'User', login: 'Rev4nchist' } };
  for (const edits of [[person], [person, CR_EDIT], [CR_EDIT, person], [CR_EDIT, person, CR_EDIT]]) {
    assert.equal(crEdits(edits).coderabbitReviewedHead, false, JSON.stringify(edits));
  }
});

test('CodeRabbit comment editors: another app in the edit history is not counted', () => {
  const other = { editor: { __typename: 'Bot', login: 'greptile-apps' } };
  for (const edits of [[other], [other, CR_EDIT], [CR_EDIT, other]]) {
    assert.equal(crEdits(edits).coderabbitReviewedHead, false, JSON.stringify(edits));
  }
});

test('CodeRabbit comment editors: a coderabbitai editor that is a User, not a Bot, and a deleted editor are not counted', () => {
  const lookalike = { editor: { __typename: 'User', login: 'coderabbitai' } };
  const deleted = { editor: null };
  assert.equal(crEdits([lookalike]).coderabbitReviewedHead, false);
  assert.equal(crEdits([CR_EDIT, deleted]).coderabbitReviewedHead, false);
});

test('CodeRabbit comment editors: coderabbitai Bot-only edits are counted', () => {
  assert.equal(crEdits([CR_EDIT, CR_EDIT]).coderabbitReviewedHead, true);
  assert.equal(crEdits([CR_EDIT]).coderabbitReviewedHead, true);
});

test('CodeRabbit comment editors: a summary with no edits is counted', () => {
  assert.equal(crEdits([]).coderabbitReviewedHead, true);
});

test('CodeRabbit comment editors: the rule also holds through mergeGraphqlComments (one GraphQL node)', () => {
  const node = (edits) => ({
    databaseId: 10, body: CR_REVIEWED_154.body, author: { login: 'coderabbitai', __typename: 'Bot' },
    lastEditedAt: edits.length ? '2026-10-26T01:10:00Z' : null, updatedAt: CR_REVIEWED_154.updated_at,
    userContentEdits: { nodes: edits },
  });
  const reviewed = (edits) => {
    const { comments, commentEdits } = mergeGraphqlComments([CR_REVIEWED_154], [node(edits)]);
    return evaluate({ ...crInput(HEAD154, comments), commentEdits }).coderabbitReviewedHead;
  };
  assert.equal(reviewed([]), true);
  assert.equal(reviewed([CR_EDIT]), true);
  assert.equal(reviewed([{ editor: { __typename: 'User', login: 'Rev4nchist' } }, CR_EDIT]), false);
});

test('CodeRabbit comment editors: an edit history with more pages is untrusted (a person edit may sit past page 1, #225 round 1)', () => {
  const node = (hasNextPage) => ({
    databaseId: 10, body: CR_REVIEWED_154.body, author: { login: 'coderabbitai', __typename: 'Bot' },
    lastEditedAt: '2026-10-26T01:10:00Z', updatedAt: CR_REVIEWED_154.updated_at,
    userContentEdits: { pageInfo: { hasNextPage }, nodes: Array(20).fill(CR_EDIT) },
  });
  const reviewed = (more) => {
    const { comments, commentEdits } = mergeGraphqlComments([CR_REVIEWED_154], [node(more)]);
    return evaluate({ ...crInput(HEAD154, comments), commentEdits }).coderabbitReviewedHead;
  };
  assert.equal(reviewed(false), true, 'a complete page of CodeRabbit edits is trusted');
  assert.equal(reviewed(true), false, 'an incomplete history is untrusted');
});

test('outside-diff count: a notice that quotes an outside-diff heading adds nothing (#225 round 1)', () => {
  const cr = { login: 'coderabbitai[bot]', type: 'Bot' };
  const quoted = `> ## Review skipped\n> Auto reviews are disabled.\n\n**Outside diff range comments (3)**`;
  assert.equal(codeRabbitOutsideDiff({ reviews: [{ id: 1, user: cr, body: quoted }] }), 0);
  assert.equal(codeRabbitOutsideDiff({ reviews: [{ id: 2, user: cr, body: '**Outside diff range comments (3)**' }] }), 3);
});

test('CodeRabbit: a missing review tells the agent to post @coderabbitai review after a push; a rate limit does not', () => {
  // PR D: an unrouted head gets "re-run the review-router workflow" instead (RC14); this test is about a routed head.
  const missing = evaluate(crInput(HEAD, [routerComment(HEAD)]));
  assert.ok(missing.reasons.some((x) => /no CodeRabbit PR-bot review of the head/.test(x) && /@coderabbitai review/.test(x)), missing.reasons.join('; '));
  const limited = evaluate(crInput(HEAD, [], [], { combined: { statuses: [{ context: 'CodeRabbit', state: 'success', description: 'Review rate limited' }] } }));
  assert.ok(limited.reasons.length > 0);
  assert.ok(!limited.reasons.some((x) => /@coderabbitai review/.test(x)), limited.reasons.join('; '));
  const skipped = evaluate(crInput(HEAD155, [CR_SKIPPED_155]));
  assert.ok(!skipped.reasons.some((x) => /@coderabbitai review/.test(x)), skipped.reasons.join('; '));
});

// ---------------------------------------------------------------------------------------------
// Greptile finding 4376918068: a commit can exist locally before CodeRabbit posts a notice for the
// PREVIOUS head, then be pushed. The commit date alone would tie that old notice to the new head.
// When the notice names a commit (link or SHA), that commit decides; the date is only a fallback.
// ---------------------------------------------------------------------------------------------
test('CodeRabbit: a notice naming the previous head, posted after the new head was committed, does not count for the new head', () => {
  const NEW_HEAD = 'c'.repeat(40);
  const OLD_HEAD = HEAD155; // the notice names this commit
  // Notice posted 01:00, new head committed 00:30 (earlier), pushed after the notice.
  const r = evaluate(crInput(NEW_HEAD, [CR_SKIPPED_155, routerComment(NEW_HEAD)]));
  assert.equal(r.coderabbitLimited, false, r.reasons.join('; '));
  assert.equal(r.coderabbitReviewedHead, false);
  assert.ok(r.reasons.some((x) => /no CodeRabbit PR-bot review of the head/.test(x) && /@coderabbitai review/.test(x)), r.reasons.join('; '));
  assert.ok(OLD_HEAD !== NEW_HEAD);
});

test('CodeRabbit: a notice naming the head by a 7 character prefix counts; a different 7 character prefix does not', () => {
  const bare = (sha) => ({ ...CR_SKIPPED_155, body: CR_SKIPPED_155.body.replaceAll(HEAD155, sha) });
  assert.equal(evaluate(crInput(HEAD155, [bare(HEAD155.slice(0, 7))])).coderabbitLimited, true);
  assert.equal(evaluate(crInput(HEAD155, [bare('af41b7f')])).coderabbitLimited, false);
});

test('CodeRabbit: the real #155 notice names its head in the Commit line and File link; it is for that head only', () => {
  assert.equal((CR_SKIPPED_155.body.match(/- \*\*Commit\*\*:/g) ?? []).length, 1, 'one Commit line');
  const other = HEAD155.replace(/^af41b70/, '0000000');
  assert.equal(evaluate(crInput(HEAD155, [CR_SKIPPED_155])).coderabbitLimited, true);
  assert.equal(evaluate(crInput(other, [CR_SKIPPED_155])).coderabbitLimited, false);
});

test('CodeRabbit: a notice that names no commit still falls back to the timestamp', () => {
  const noSha = NO_SHA_SKIPPED;
  assert.ok(!/\/(?:commit|blob)\//.test(noSha.body), 'fixture names no commit in a Commit line or File link');
  const after = evaluate(crInput(HEAD, [noSha]));
  assert.equal(after.coderabbitLimited, true, 'newer than the head commit: counts');
  const before = evaluate(crInput(HEAD, [{ ...noSha, updated_at: '2026-10-26T00:10:00Z' }]));
  assert.equal(before.coderabbitLimited, false, 'older than the head commit: stale');
});

// ---------------------------------------------------------------------------------------------
// Greptile round 3 (thread 4377276379): the REST body and the GraphQL edit history come from two
// requests. An edit between them pairs a new body with a stale history. The body that is parsed
// must be the body GraphQL returned in the same response as the edit history.
// ---------------------------------------------------------------------------------------------
const gqlNode = (c, { body = c.body, edits = [], lastEditedAt = null, author = { login: 'greptile-apps', __typename: 'Bot' } } = {}) => ({
  databaseId: c.id,
  body,
  author,
  lastEditedAt,
  updatedAt: c.updated_at,
  userContentEdits: { nodes: edits },
});
const fromGraphql = (rest, node) => ({ ...input({ prBody: 'A plain body.' }), ...mergeGraphqlComments([rest], [node]) });
const EDITED_AT = '2026-10-26T01:10:00Z';

test('Greptile GraphQL: the GraphQL body wins over a stale REST body that names the head', () => {
  const rest = greptileComment(HEAD, 5);
  const edited = greptileComment(OLD, 5).body;
  const r = evaluate(fromGraphql(rest, gqlNode(rest, { body: edited, edits: [BOT_EDIT], lastEditedAt: EDITED_AT })));
  assert.equal(r.ready, false, 'the newer GraphQL text names an older commit');
  assert.ok(r.reasons.some((x) => /names commit bbbbbbb, not the head/.test(x)), r.reasons.join('; '));
});

test('Greptile GraphQL: the GraphQL body is used when it is the one that names the head', () => {
  const rest = greptileComment(OLD, 3);
  const r = evaluate(fromGraphql(rest, gqlNode(rest, { body: greptileComment(HEAD, 5).body, edits: [BOT_EDIT], lastEditedAt: EDITED_AT })));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.summarySource, 'comment');
  assert.equal(r.confidence, 5);
});

test('Greptile GraphQL: a score raised in the GraphQL body is read from GraphQL, not REST', () => {
  const rest = greptileComment(HEAD, 5);
  const r = evaluate(fromGraphql(rest, gqlNode(rest, { body: greptileComment(HEAD, 2).body, edits: [BOT_EDIT], lastEditedAt: EDITED_AT })));
  assert.equal(r.confidence, 2, 'the score comes from the GraphQL body');
  assert.equal(r.lowConfidence, true);
  assert.equal(r.ready, false);
});

test('Greptile GraphQL: a person in the edit history of an edited comment is not trusted', () => {
  const rest = greptileComment(HEAD, 5);
  for (const edits of [[USER_EDIT], [USER_EDIT, BOT_EDIT], [BOT_EDIT, USER_EDIT]]) {
    const r = evaluate(fromGraphql(rest, gqlNode(rest, { edits, lastEditedAt: EDITED_AT })));
    assert.equal(r.ready, false, JSON.stringify(edits));
    assert.equal(r.unavailable, true);
    assert.ok(r.reasons.some((x) => /edited by Rev4nchist/.test(x)), r.reasons.join('; '));
  }
});

test('Greptile GraphQL: another app in the edit history of an edited comment is not trusted', () => {
  const rest = greptileComment(HEAD, 5);
  const other = { editor: { __typename: 'Bot', login: 'coderabbitai' } };
  assert.equal(evaluate(fromGraphql(rest, gqlNode(rest, { edits: [other, BOT_EDIT], lastEditedAt: EDITED_AT }))).ready, false);
});

test('Greptile GraphQL: a greptile-apps editor that is a User, not a Bot, is not trusted', () => {
  const rest = greptileComment(HEAD, 5);
  const lookalike = { editor: { __typename: 'User', login: 'greptile-apps' } };
  assert.equal(evaluate(fromGraphql(rest, gqlNode(rest, { edits: [lookalike], lastEditedAt: EDITED_AT }))).ready, false);
});

test('Greptile GraphQL: Greptile-only edits are trusted', () => {
  const rest = greptileComment(HEAD, 5);
  const r = evaluate(fromGraphql(rest, gqlNode(rest, { edits: [BOT_EDIT, BOT_EDIT], lastEditedAt: EDITED_AT })));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.summarySource, 'comment');
});

test('Greptile GraphQL: a fresh comment with no edits is trusted', () => {
  const rest = greptileComment(HEAD, 5);
  const r = evaluate(fromGraphql(rest, gqlNode(rest)));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.confidence, 5);
});

test('Greptile GraphQL: a comment missing from the GraphQL page is not trusted', () => {
  const rest = greptileComment(HEAD, 5);
  const r = evaluate({ ...input({ prBody: 'A plain body.' }), ...mergeGraphqlComments([rest], []) });
  assert.equal(r.ready, false);
  assert.equal(r.unavailable, true);
});

test('Greptile GraphQL: a GraphQL author that is not the REST author is not trusted', () => {
  const rest = greptileComment(HEAD, 5);
  const r = evaluate(fromGraphql(rest, gqlNode(rest, { author: { login: 'Rev4nchist', __typename: 'User' } })));
  assert.equal(r.ready, false);
});

test('mergeGraphqlComments keeps the REST fields and takes the body, stamp and edits from GraphQL', () => {
  const rest = greptileComment(HEAD, 5);
  const node = { ...gqlNode(rest, { body: 'new text', edits: [BOT_EDIT], lastEditedAt: EDITED_AT }), updatedAt: EDITED_AT };
  const { comments, commentEdits } = mergeGraphqlComments([rest], [node]);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].body, 'new text');
  assert.equal(comments[0].updated_at, EDITED_AT);
  assert.equal(comments[0].lastEditedAt, EDITED_AT);
  assert.deepEqual(comments[0].user, rest.user);
  assert.deepEqual(commentEdits[rest.id], [BOT_EDIT]);
});

// ---------------------------------------------------------------------------------------------
// P3b READY v2: the labels decide which bots must have reviewed the head. A PR with no review: and
// no risk: label keeps today's rule exactly (Greptile required, CodeRabbit not).
// ---------------------------------------------------------------------------------------------
const HELD_NOTE = 'deep review held (Apex billing, D3)';
// The review router's own comment for a head (P3c). `routed` adds one for HEAD unless `router: false`
// or `router: <sha>`, so the routing tests describe a PR the router has classified.
// cls: the class the router saved. A lone risk:docs relaxes review only when it is docs (aegis M1, 2026-11-03).
const routerComment = (sha, { id = 900, user = { login: 'github-actions[bot]', type: 'Bot' }, cls = 'infra' } = {}) => ({
  id, user, body: `<!-- review-router -->\n<!-- review-router-state class=${cls} head=${sha} -->\nNo open router notes.`,
});
const routed = (labels, over = {}) => {
  const i = input(over.input);
  i.pull.labels = labels.map((name) => ({ name }));
  if (over.draft !== undefined) i.pull.draft = over.draft;
  const router = over.router === false ? [] : [routerComment(over.router ?? HEAD, { cls: over.cls })];
  const { comments = [], ...rest } = over.eval ?? {};
  return { ...i, reviews: [], ...rest, comments: [...router, ...comments] };
};

test('router check: relaxing labels count only when the router classified the current head', () => {
  const crOnly = (o) => evaluate(routed(['review:coderabbit'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] }, ...o }));
  assert.equal(crOnly({}).ready, true, crOnly({}).reasons.join('; '));
  for (const [name, o] of [['no router comment', { router: false }], ['router saw an older head', { router: OLD }]]) {
    const r = crOnly(o);
    assert.equal(r.ready, false, `${name}: a stale or unrouted label must not drop Greptile`);
    assert.deepEqual(r.routing.required, ['greptile', 'coderabbit'], name);
    assert.match(r.routing.unverified, /has not classified this head/, name);
  }
  const docs = evaluate(routed(['risk:docs'], { input: NO_GREPTILE, router: false }));
  assert.equal(docs.ready, false, 'a code push after a docs routing that failed to re-route keeps Greptile');
});

test('router check: a person-authored or pasted router marker is ignored', () => {
  const forged = routerComment(HEAD, { id: 1, user: { login: 'someone', type: 'User' } });
  const r = evaluate(routed(['risk:docs'], { input: NO_GREPTILE, router: false, eval: { comments: [forged] } }));
  assert.equal(r.ready, false);
  assert.deepEqual(r.routing.required, ['greptile']);
  const bot = { ...routerComment(HEAD, { id: 5 }), body: 'quoted: <!-- review-router -->\n<!-- review-router-state class=docs head=' + HEAD + ' -->' };
  assert.equal(evaluate(routed(['risk:docs'], { input: NO_GREPTILE, router: false, eval: { comments: [bot] } })).ready, false, 'the marker must start the body');
});

test('router check: the lowest-id bot comment is the state; a later bot comment cannot override it', () => {
  const first = routerComment(OLD, { id: 10 });
  const later = routerComment(HEAD, { id: 20 });
  const r = evaluate(routed(['review:coderabbit'], { input: NO_GREPTILE, router: false, eval: { reviews: [CR_REVIEW], comments: [later, first] } }));
  assert.equal(r.ready, false, 'the router\'s own (first) comment names an older head');
  assert.match(r.routing.unverified, /has not classified this head/);
});

test('router check: a saved hold after the head (held=apex_d3) still verifies the head', () => {
  const heldState = { ...routerComment(HEAD, { id: 3 }), body: `<!-- review-router -->\n<!-- review-router-state class=steering head=${HEAD} held=apex_d3 -->\nHeld.` };
  const r = evaluate(routed(['risk:steering', 'review:coderabbit', 'review:deep-held'], { input: NO_GREPTILE, router: false, eval: { reviews: [CR_REVIEW], comments: [heldState] } }));
  assert.equal(r.routing.unverified, undefined, 'the trailing held attribute must not hide the state');
  assert.deepEqual(r.routing.required, ['coderabbit']);
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('router check: a comment from a User account named github-actions[bot] is not the router', () => {
  const fake = routerComment(HEAD, { id: 1, user: { login: 'github-actions[bot]', type: 'User' } });
  const r = evaluate(routed(['review:coderabbit'], { input: NO_GREPTILE, router: false, eval: { reviews: [CR_REVIEW], comments: [fake] } }));
  assert.equal(r.ready, false);
});

test('router check: a person risk label above the saved class keeps Greptile until the router routes it', () => {
  const r = evaluate(routed(['review:coderabbit', 'risk:r3'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(r.ready, false, 'the saved class is infra; risk:r3 was added after the router ran');
  assert.match(r.routing.unverified, /higher than the class the review router saved/);
  assert.ok(r.reasons.some((x) => /^Greptile is required because a risk label is higher/.test(x)), r.reasons.join('; '));
  const same = evaluate(routed(['review:coderabbit', 'risk:infra'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(same.ready, true, `a label at the saved class is fine: ${same.reasons.join('; ')}`);
});

test('router check: labels that already require Greptile are untouched by the router check', () => {
  const r = evaluate(routed(['review:deep'], { router: false, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.routing.unverified, undefined);
  const plain = evaluate(routed([], { router: false }));
  assert.equal(plain.ready, true, 'a no-label PR is evaluated exactly as before');
});
const CR_REVIEW = { user: CR_BOT, commit_id: HEAD, body: 'Actionable comments posted: 1' };
const NO_GREPTILE = { runs: [] };

test('requiredBots: the label table', () => {
  const only = (r) => [r.greptile, r.coderabbit, r.held, r.source];
  assert.deepEqual(only(requiredBots([])), [true, false, null, 'default']);
  assert.deepEqual(only(requiredBots(['unrelated'])), [true, false, null, 'default']);
  assert.deepEqual(only(requiredBots(['risk:normal'])), [true, false, null, 'labels'], 'a risk label alone keeps Greptile');
  assert.deepEqual(only(requiredBots(['risk:docs'])), [false, false, null, 'labels']);
  assert.deepEqual(only(requiredBots(['review:coderabbit'])), [false, true, null, 'labels']);
  assert.deepEqual(only(requiredBots(['review:deep'])), [true, true, null, 'labels']);
  assert.deepEqual(only(requiredBots(['review:deep-held'])), [false, true, HELD_NOTE, 'labels']);
  assert.deepEqual(only(requiredBots(['review:deep-held', 'review:coderabbit'])), [false, true, HELD_NOTE, 'labels']);
  assert.deepEqual(only(requiredBots(['review:deep', 'review:deep-held'])), [true, true, null, 'labels'], 'review:deep wins');
  assert.deepEqual(only(requiredBots(['risk:docs', 'review:coderabbit'])), [false, true, null, 'labels']);
});

test('requiredBots: risk:docs skips review only when no heavier risk label is present', () => {
  for (const heavier of ['risk:normal', 'risk:steering', 'risk:infra', 'risk:high', 'risk:r3']) {
    const r = requiredBots(['risk:docs', heavier]);
    assert.equal(r.greptile, true, heavier);
    assert.equal(r.coderabbit, false, heavier);
  }
});

test('routing: review:deep needs CodeRabbit AND Greptile on the head', () => {
  const both = evaluate(routed(['review:deep'], { eval: { reviews: [CR_REVIEW] } }));
  assert.equal(both.ready, true, both.reasons.join('; '));
  const noCr = evaluate(routed(['review:deep']));
  assert.equal(noCr.ready, false);
  assert.ok(noCr.reasons.some((x) => /no CodeRabbit PR-bot review/.test(x)), noCr.reasons.join('; '));
  const noGr = evaluate(routed(['review:deep'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(noGr.ready, false);
  assert.equal(noGr.greptile, 'absent');
  assert.deepEqual(noGr.routing.required, ['greptile', 'coderabbit']);
});

test('routing: review:deep-held needs CodeRabbit only and carries the held note, not a reason', () => {
  const r = evaluate(routed(['review:deep-held'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.deepEqual(r.routing, { required: ['coderabbit'], held: HELD_NOTE, source: 'labels' });
  assert.equal(r.greptile, 'absent', 'Greptile state is still reported');
  assert.ok(!r.reasons.some((x) => /held|Greptile/.test(x)), r.reasons.join('; '));
  const lowGreptile = evaluate(routed(['review:deep-held'], { input: { prBody: body(HEAD, 2) }, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(lowGreptile.ready, false, 'a Greptile review of the head under the bar blocks even when Greptile is not required');
  assert.equal(lowGreptile.confidence, 2);
  const noCr = evaluate(routed(['review:deep-held']));
  assert.equal(noCr.ready, false, 'CodeRabbit is still required');
  const upgraded = evaluate(routed(['review:deep', 'review:deep-held'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(upgraded.ready, false, 'review:deep wins: Greptile is required again');
  assert.equal(upgraded.routing.held, null);
});

test('routing: review:coderabbit alone needs CodeRabbit; a cancelled Greptile does not block or read as LIMITED', () => {
  const r = evaluate(routed(['review:coderabbit'], { input: { runs: [run('neutral')] }, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.greptile, 'cancelled', 'raw Greptile state is reported');
  assert.equal(r.rateLimited, false, 'the mod must not alert LIMITED for a bot that does not block');
  assert.deepEqual(r.routing.required, ['coderabbit']);
});

test('routing: risk:docs with no review label needs no bot review', () => {
  const r = evaluate(routed(['risk:docs'], { input: NO_GREPTILE, cls: 'docs' }));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.coderabbit, null);
  assert.deepEqual(r.routing, { required: [], held: null, source: 'labels' });
  const failing = evaluate(routed(['risk:docs'], { input: { runs: [], threads: [{ isResolved: false }] }, cls: 'docs' }));
  assert.equal(failing.ready, false, 'threads still block');
});

test('routing: a lone risk:docs on a head the router classed above docs keeps a bot required (the label swap)', () => {
  const r = evaluate(routed(['risk:docs'], { input: NO_GREPTILE }));
  assert.equal(r.ready, false);
  assert.match(r.routing.unverified, /risk:docs/);
});

test('routing: no review or risk label is the old rule (Greptile required, CodeRabbit not)', () => {
  const none = evaluate(routed([], { input: NO_GREPTILE }));
  assert.equal(none.ready, false);
  assert.equal(none.greptile, 'absent');
  assert.deepEqual(none.routing, { required: ['greptile'], held: null, source: 'default' });
  assert.equal(none.coderabbit, null);
  const withRisk = evaluate(routed(['risk:high'], { input: NO_GREPTILE }));
  assert.equal(withRisk.ready, false, 'risk:high alone still needs Greptile');
});

test('G-R1: a draft PR is never READY, whatever the labels', () => {
  const msg = 'PR is a draft (no bot review on drafts)';
  assert.ok(evaluate(routed([], { draft: true })).reasons.includes(msg));
  assert.equal(evaluate(routed([], { draft: true })).ready, false);
  const docs = evaluate(routed(['risk:docs'], { input: NO_GREPTILE, draft: true }));
  assert.equal(docs.ready, false);
  assert.ok(docs.reasons.includes(msg));
  assert.equal(evaluate(routed([], { draft: false })).ready, true);
});

test('G-R4: Greptile summary names an older SHA than the final head: not READY', () => {
  const r = evaluate(withComments([greptileComment(OLD, 5)]));
  assert.equal(r.ready, false);
  assert.equal(r.reviewedHead, false);
  assert.ok(r.reasons.some((x) => /not the head/.test(x)), r.reasons.join('; '));
});

test('G-R5: confidence 3/5 is not READY, and one unresolved thread at 5/5 is not READY', () => {
  const low = evaluate(input({ prBody: body(HEAD, 3) }));
  assert.equal(low.ready, false);
  assert.ok(low.reasons.some((x) => /confidence 3\/5 is below 4/.test(x)), low.reasons.join('; '));
  const thread = evaluate(input({ threads: [{ isResolved: false }, { isResolved: true }] }));
  assert.equal(thread.ready, false);
  assert.equal(thread.unresolved, 1);
});

test('G-R8: a CodeRabbit rate-limit notice on a review:coderabbit PR is not READY and reports limited', () => {
  const notice = { id: 20, updated_at: '2026-10-26T01:00:00Z', user: CR_BOT, body: `${SUMMARY_MARKER}\n> [!WARNING]\n> ## Rate limit exceeded\n> Please wait 12 minutes.` };
  const r = evaluate(crInput(HEAD, [notice]));
  assert.equal(r.ready, false);
  assert.equal(r.coderabbitLimited, true);
  assert.ok(r.reasons.some((x) => /CodeRabbit rate limited/.test(x)), r.reasons.join('; '));
});

test('G-R9: the rate-limit notice gives coderabbitRateLimited and the minutes CodeRabbit names', () => {
  const notice = { id: 20, updated_at: '2026-10-26T01:00:00Z', user: CR_BOT, body: `${SUMMARY_MARKER}\n> [!WARNING]\n> ## Rate limit exceeded\n> Please wait 12 minutes.` };
  const r = evaluate({ ...crInput(HEAD, [notice]), nowMs: Date.parse(notice.updated_at) });
  assert.equal(r.coderabbitRateLimited, true);
  assert.equal(r.coderabbitRetryMinutes, 12);
});

test('G-R9: a notice with no figure gives null minutes; a skipped notice is not a rate limit', () => {
  const bare = { id: 21, updated_at: '2026-10-26T01:00:00Z', user: CR_BOT, body: `${SUMMARY_MARKER}\n> [!WARNING]\n> ## Review limit reached` };
  const a = evaluate(crInput(HEAD, [bare]));
  assert.equal(a.coderabbitRateLimited, true);
  assert.equal(a.coderabbitRetryMinutes, null);
  const skipped = { id: 22, updated_at: '2026-10-26T01:00:00Z', user: CR_BOT, body: `${SUMMARY_MARKER}\n> ## Review skipped\n> Please wait 12 minutes.` };
  const b = evaluate(crInput(HEAD, [skipped]));
  assert.equal(b.coderabbitLimited, true);
  assert.equal(b.coderabbitRateLimited, false);
  assert.equal(b.coderabbitRetryMinutes, null);
});

test('G-R10: a rate-limited status with no figure takes the minutes from a summary notice that applies to the head', () => {
  const notice = { id: 23, updated_at: '2026-10-26T01:00:00Z', user: CR_BOT, body: `${SUMMARY_MARKER}\n> [!WARNING]\n> ## Rate limit exceeded\n> Please wait 12 minutes.` };
  const statuses = { combined: { statuses: [{ context: 'CodeRabbit', state: 'success', description: 'Review rate limited' }] } };
  const r = evaluate({ ...crInput(HEAD, [notice], [], statuses), nowMs: Date.parse(notice.updated_at) });
  assert.equal(r.coderabbitRateLimited, true);
  assert.equal(r.coderabbitRetryMinutes, 12);
  // A status that names its own figure keeps it.
  const own = { combined: { statuses: [{ context: 'CodeRabbit', state: 'success', description: 'Review rate limited. Next included review available in 7 minutes' }] } };
  assert.equal(evaluate(crInput(HEAD, [notice], [], own)).coderabbitRetryMinutes, 7);
});

test('G-R11: the retry minutes count down from the time the notice or status was written (CodeRabbit #193)', () => {
  const at = Date.parse('2026-10-26T01:00:00Z');
  const notice = { id: 24, updated_at: '2026-10-26T01:00:00Z', user: CR_BOT, body: `${SUMMARY_MARKER}\n> [!WARNING]\n> ## Rate limit exceeded\n> Please wait 12 minutes.` };
  const ev = (statuses, nowMs) => evaluate({ ...crInput(HEAD, [notice], [], statuses), nowMs }).coderabbitRetryMinutes;
  const bare = { combined: { statuses: [{ context: 'CodeRabbit', state: 'success', description: 'Review rate limited', updated_at: '2026-10-26T01:00:00Z' }] } };
  // Summary notice written 10 minutes ago: 2 minutes left.
  assert.equal(ev({}, at + 10 * 60_000), 2);
  assert.equal(ev(bare, at + 10 * 60_000), 2);
  // A status with its own figure, written 3 minutes ago: 4 of 7 left.
  const own = { combined: { statuses: [{ context: 'CodeRabbit', state: 'success', description: 'Review rate limited. Next included review available in 7 minutes', updated_at: '2026-10-26T01:00:00Z' }] } };
  assert.equal(ev(own, at + 3 * 60_000), 4);
  // The wait has passed: no figure (null), so the alert states no wait; never 0 or a negative number.
  assert.equal(ev({}, at + 60 * 60_000), null);
  assert.equal(ev({}, at + 12 * 60_000), null);
  assert.equal(ev({}, at + 11 * 60_000), 1);
  // No date on the status: its own figure is kept as written.
  const undated = { combined: { statuses: [{ context: 'CodeRabbit', state: 'success', description: 'Review rate limited. Next included review available in 7 minutes' }] } };
  assert.equal(ev(undated, at + 3 * 60_000), 7);
});

test('G-R9: a PR that does not need CodeRabbit reports null for both fields', () => {
  const r = evaluate(input());
  assert.equal(r.coderabbitRateLimited, null);
  assert.equal(r.coderabbitRetryMinutes, null);
});

test('G-R9: codeRabbitRetryMinutes reads the wordings and folds hours and seconds', () => {
  assert.equal(RS.codeRabbitRetryMinutes('Next included review available in 12 minutes'), 12);
  assert.equal(RS.codeRabbitRetryMinutes('> Please wait 12 minutes.'), 12);
  assert.equal(RS.codeRabbitRetryMinutes('Please wait for 1 minute.'), 1);
  assert.equal(RS.codeRabbitRetryMinutes('available in 7 minutes and 30 seconds.'), 8);
  assert.equal(RS.codeRabbitRetryMinutes('available in 1 hour and 5 minutes'), 65);
  assert.equal(RS.codeRabbitRetryMinutes('available in 45 seconds'), 1);
  assert.equal(RS.codeRabbitRetryMinutes('Review limit reached'), null);
  assert.equal(RS.codeRabbitRetryMinutes('please wait a while'), null);
  assert.equal(RS.codeRabbitRetryMinutes(undefined), null);
  assert.equal(RS.codeRabbitRetryMinutes(null), null);
});

// A Greptile check that ends "failure" DID review: the score is under the repo bar (4/5).
test('Greptile failure with a summary on the head: reviewed, low confidence blocks, not "did not finish"', () => {
  const r = evaluate(input({ runs: [run('failure')], prBody: body(HEAD, 3) }));
  assert.equal(r.ready, false);
  assert.equal(r.reviewedHead, true);
  assert.equal(r.lowConfidence, true);
  assert.equal(r.unavailable, false);
  assert.equal(r.rateLimited, false);
  assert.ok(r.reasons.some((x) => /Greptile confidence 3\/5 is below 4/.test(x)), r.reasons.join('; '));
  assert.ok(!r.reasons.some((x) => /did not finish/.test(x)), r.reasons.join('; '));
});

test('Greptile failure reads the comment summary too', () => {
  const r = evaluate(withComments([greptileComment(HEAD, 2)], { runs: [run('failure')] }));
  assert.equal(r.reviewedHead, true);
  assert.equal(r.confidence, 2);
  assert.equal(r.ready, false);
});

test('Greptile failure with no usable summary stays unavailable', () => {
  const r = evaluate(input({ runs: [run('failure')], prBody: body(OLD, 3) }));
  assert.equal(r.reviewedHead, false);
  assert.equal(r.unavailable, true);
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => /did not finish a review of the head \(completed\/failure/.test(x)), r.reasons.join('; '));
});

test('Greptile failure never reads READY, even when the summary scores 5/5', () => {
  const r = evaluate(input({ runs: [run('failure')], prBody: body(HEAD, 5) }));
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => /ended failure/.test(x)), r.reasons.join('; '));
});

test('Greptile neutral (cancelled by a newer push) gets its own reason, keeps unavailable for older mod copies', () => {
  const r = evaluate(input({ runs: [run('neutral')] }));
  assert.equal(r.ready, false);
  assert.equal(r.greptile, 'cancelled');
  assert.equal(r.unavailable, true);
  assert.equal(r.rateLimited, true);
  assert.ok(r.reasons.includes('Greptile review of the head was cancelled (superseded by a push); wait for the review of the new head'), r.reasons.join('; '));
  assert.ok(!r.reasons.some((x) => /did not finish/.test(x)), r.reasons.join('; '));
});

// ---------------------------------------------------------------------------------------------
// routedReviewed: every bot in routing.required has reviewed the head. The mod keys on it.
// ---------------------------------------------------------------------------------------------
test('routedReviewed: a review:coderabbit PR counts CodeRabbit, not Greptile', () => {
  const reviewed = evaluate(routed(['review:coderabbit'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(reviewed.routedReviewed, true);
  assert.equal(reviewed.reviewedHead, false, 'the Greptile field keeps its meaning');
  const notYet = evaluate(routed(['review:coderabbit'], { eval: { reviews: [] } }));
  assert.equal(notYet.routedReviewed, false, 'Greptile reviewed the head, CodeRabbit did not');
  assert.equal(notYet.reviewedHead, true);
});

test('routedReviewed: review:deep-held counts CodeRabbit only', () => {
  assert.equal(evaluate(routed(['review:deep-held'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] } })).routedReviewed, true);
  assert.equal(evaluate(routed(['review:deep-held'], { input: NO_GREPTILE })).routedReviewed, false);
});

test('routedReviewed: review:deep needs both bots', () => {
  assert.equal(evaluate(routed(['review:deep'], { eval: { reviews: [CR_REVIEW] } })).routedReviewed, true);
  assert.equal(evaluate(routed(['review:deep'], { input: NO_GREPTILE, eval: { reviews: [CR_REVIEW] } })).routedReviewed, false, 'no Greptile review');
  assert.equal(evaluate(routed(['review:deep'])).routedReviewed, false, 'no CodeRabbit review');
});

test('routedReviewed: risk:docs alone requires no bot, so it is true', () => {
  const r = evaluate(routed(['risk:docs'], { input: NO_GREPTILE, cls: 'docs' }));
  assert.equal(r.routedReviewed, true);
  assert.equal(r.reviewedHead, false);
});

test('routedReviewed: a PR with no router label follows Greptile exactly', () => {
  assert.equal(evaluate(routed([])).routedReviewed, true);
  assert.equal(evaluate(routed([], { input: NO_GREPTILE })).routedReviewed, false);
  assert.equal(evaluate(routed([], { input: { prBody: body(HEAD, 2) } })).routedReviewed, true, 'a low score is still a review');
});

// ---------------------------------------------------------------------------------------------
// Critic round: "Greptile not required" means a MISSING Greptile review does not block. A Greptile review
// of the head that scored under the bar, or a check that ended failure, blocks whatever the labels say.
// ---------------------------------------------------------------------------------------------
test('Greptile reviewed the head at 2/5 on a review:coderabbit PR: blocks, lowConfidence stays true', () => {
  const r = evaluate(routed(['review:coderabbit'], { input: { prBody: body(HEAD, 2) }, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(r.ready, false);
  assert.equal(r.lowConfidence, true);
  assert.equal(r.confidence, 2);
  assert.ok(r.reasons.some((x) => /Greptile confidence 2\/5 is below 4/.test(x)), r.reasons.join('; '));
  assert.equal(r.rateLimited, false, 'it did review: not a missing review');
});

test('Greptile reviewed at 3/5 on risk:docs and on review:deep-held: blocks too', () => {
  for (const labels of [['risk:docs'], ['review:deep-held']]) {
    const r = evaluate(routed(labels, { input: { prBody: body(HEAD, 3) }, eval: { reviews: [CR_REVIEW] } }));
    assert.equal(r.ready, false, labels.join());
    assert.equal(r.lowConfidence, true, labels.join());
  }
});

test('Greptile check failure with a head summary blocks on a PR that does not require Greptile', () => {
  const low = evaluate(routed(['review:coderabbit'], { input: { runs: [run('failure')], prBody: body(HEAD, 3) }, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(low.ready, false);
  assert.equal(low.lowConfidence, true);
  const high = evaluate(routed(['review:coderabbit'], { input: { runs: [run('failure')], prBody: body(HEAD, 5) }, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(high.ready, false);
  assert.ok(high.reasons.some((x) => /^Greptile check ended failure/.test(x)), high.reasons.join('; '));
});

test('a MISSING or unusable Greptile review still does not block a PR that does not require it', () => {
  for (const input of [{ runs: [] }, { runs: [run('neutral')] }, { prBody: body(OLD, 5) }]) {
    const r = evaluate(routed(['review:coderabbit'], { input, eval: { reviews: [CR_REVIEW] } }));
    assert.equal(r.ready, true, r.reasons.join('; '));
  }
});

test('run through a junction, the script still runs main (a plain path compare would skip it and exit 0)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rs-junction-'));
  const link = path.join(dir, 'github-link');
  try {
    symlinkSync(path.dirname(fileURLToPath(import.meta.url)), link, 'junction');
    const r = spawnSync(process.execPath, [path.join(link, 'review-status.mjs')], { encoding: 'utf8' });
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /usage: review-status\.mjs/);
  } finally {
    // Remove the link itself first, so the recursive remove never follows it into the repo.
    try { unlinkSync(link); } catch { try { rmdirSync(link); } catch { /* no link was made */ } }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a Greptile check that ended failure on the head blocks even when its summary is unusable or a re-run is pending', () => {
  const cases = {
    'summary names an older SHA': { runs: [run('failure')], prBody: body(OLD, 3) },
    'a re-run is pending after the failure': { runs: [run('failure', 'completed', 2), run(null, 'in_progress', 3)], prBody: body(OLD, 3) },
  };
  for (const [name, input] of Object.entries(cases)) {
    const r = evaluate(routed(['review:coderabbit'], { input, eval: { reviews: [CR_REVIEW] } }));
    assert.equal(r.ready, false, name);
    assert.ok(r.reasons.includes(FAILED_UNREQUIRED_REASON), `${name}: ${r.reasons.join('; ')}`);
  }
  const cleared = evaluate(routed(['review:coderabbit'], { input: { runs: [run('failure', 'completed', 2), run('success', 'completed', 3)] }, eval: { reviews: [CR_REVIEW] } }));
  assert.equal(cleared.ready, true, `a later successful review clears it: ${cleared.reasons.join('; ')}`);
});

test('REVIEW.md labels: .coderabbit.yaml auto_review.labels lists every label that requires CodeRabbit', () => {
  const yamlText = readFileSync(new URL('../../.coderabbit.yaml', import.meta.url), 'utf8');
  const block = /auto_review:[\s\S]*?labels:\s*\r?\n((?:\s+-\s*"[^"]+"\s*\r?\n)+)/.exec(yamlText);
  assert.ok(block, 'auto_review.labels list found');
  const listed = [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  for (const label of ['review:coderabbit', 'review:deep', 'review:deep-held']) {
    assert.equal(requiredBots([label]).coderabbit, true, label);
    assert.ok(listed.includes(label), `${label} is missing from .coderabbit.yaml auto_review.labels (${listed.join(', ')})`);
  }
});

// ---------------------------------------------------------------------------------------------
// Greptile off (Dave, 2026-10-26): main's .greptile/config.json has autoReview []. Every path that
// required Greptile requires CodeRabbit instead. CI, threads and a failed manual Greptile run still block.
// Failure modes: an unrouted, stale, review:deep or person-raised PR still waits for Greptile forever;
// a PR with autoReview [] on its own branch lowers its bar; CI stops gating; a config read error is READY.
// ---------------------------------------------------------------------------------------------
const OFF = (labels, over = {}) => ({ ...routed(labels, { input: NO_GREPTILE, ...over }), greptileAuto: false });

test('greptileAutoFrom: only an empty autoReview list turns Greptile off', () => {
  assert.equal(greptileAutoFrom({ autoReview: [] }), false);
  assert.equal(greptileAutoFrom({ autoReview: ['open', 'push'] }), true);
  assert.equal(greptileAutoFrom({ autoReview: ['open'] }), true);
  assert.equal(greptileAutoFrom({}), true, 'no key: the dashboard default reviews');
  assert.equal(greptileAutoFrom(null), true, 'no file: the dashboard default reviews');
  assert.equal(greptileAutoFrom({ autoReview: 'never' }), true, 'junk keeps the stricter rule');
});

test('Greptile off: every path that needed Greptile needs CodeRabbit instead', () => {
  const cases = [
    ['no labels at all', [], { router: false }],
    ['risk label without review label', ['risk:normal'], {}],
    ['review:deep', ['risk:infra', 'review:deep'], {}],
    ['no router comment on a docs PR', ['risk:docs'], { router: false }],
    ['router saw an older head', ['risk:normal', 'review:coderabbit'], { router: OLD }],
    ['person risk label above the saved class', ['risk:r3', 'review:coderabbit'], {}],
  ];
  for (const [name, labels, over] of cases) {
    const waiting = evaluate(OFF(labels, over));
    assert.deepEqual(waiting.routing.required, ['coderabbit'], name);
    assert.equal(waiting.ready, false, `${name}: no CodeRabbit review yet`);
    assert.ok(!waiting.reasons.some((x) => /Greptile/.test(x)), `${name}: no Greptile reason: ${waiting.reasons.join('; ')}`);
    const done = evaluate(OFF(labels, { ...over, eval: { reviews: [CR_REVIEW] } }));
    assert.equal(done.ready, true, `${name}: ${done.reasons.join('; ')}`);
  }
});

test('Greptile off: a docs PR the router classified on this head needs no bot', () => {
  const r = evaluate(OFF(['risk:docs'], { cls: 'docs' }));
  assert.deepEqual(r.routing.required, []);
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('Greptile off: CI and threads still gate, and a failed manual Greptile run still blocks', () => {
  const semgrep = { name: 'semgrep', status: 'completed', conclusion: 'failure', app: { slug: 'github-actions' } };
  const ci = evaluate({ ...OFF(['review:coderabbit'], { eval: { reviews: [CR_REVIEW] } }), checkRuns: [semgrep, ...ciExcept('semgrep')] });
  assert.equal(ci.ready, false);
  assert.ok(ci.reasons.some((x) => /semgrep/.test(x)), ci.reasons.join('; '));
  const failed = evaluate({ ...OFF(['review:coderabbit'], { eval: { reviews: [CR_REVIEW] } }), checkRuns: [run('failure'), ...CI_GREEN] });
  assert.equal(failed.ready, false, 'a low or failed manual Greptile review is still a finding');
});

test('Greptile on (default input): the old rule is unchanged', () => {
  assert.deepEqual(evaluate(routed([], { router: false })).routing.required, ['greptile']);
  assert.deepEqual(evaluate(routed(['review:deep'])).routing.required, ['greptile', 'coderabbit']);
});

// ---------------------------------------------------------------------------------------------
// Dependabot (Dave, 2026-10-26): CodeRabbit refuses bot-authored PRs (no seat), so a Dependabot PR
// needs no bot review. CI, threads and mergeable still gate. Failure modes: a person's commit on a
// Dependabot branch rides the exemption; a User account named dependabot[bot] gets it; CI stops
// gating; an unknown commit list (no authors read) counts as all-Dependabot.
// ---------------------------------------------------------------------------------------------
const DEPENDABOT = { login: 'dependabot[bot]', type: 'Bot' };
const DEP = (over = {}) => {
  const base = OFF(['risk:infra', 'review:coderabbit', 'review:deep-held', 'dependencies']);
  return { ...base, pull: { ...base.pull, user: over.user ?? DEPENDABOT }, commits: over.commits ?? [DEP_COMMIT], ...(over.extra ?? {}) };
};
const DEP_COMMIT = { author: 'dependabot[bot]', githubSigned: true };

test('Dependabot: a PR opened and only committed by dependabot[bot] needs no bot review', () => {
  const r = evaluate(DEP());
  assert.deepEqual(r.routing.required, []);
  assert.equal(r.routing.source, 'dependabot');
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('Dependabot: a person commit, an unknown commit list, or a User account named dependabot[bot] gets no exemption', () => {
  for (const [name, over] of [
    ['person commit on the branch', { commits: [DEP_COMMIT, { author: 'Rev4nchist', githubSigned: true }] }],
    ['spoofed author, not signed by GitHub', { commits: [{ author: 'dependabot[bot]', githubSigned: false }] }],
    ['signature missing', { commits: [{ author: 'dependabot[bot]' }] }],
    ['no commits read', { commits: [] }],
    ['commit with no linked account', { commits: [{ author: null, githubSigned: true }] }],
    ['User account named dependabot[bot]', { user: { login: 'dependabot[bot]', type: 'User' } }],
    ['another bot', { user: { login: 'renovate[bot]', type: 'Bot' }, commits: [{ author: 'renovate[bot]', githubSigned: true }] }],
  ]) {
    const r = evaluate(DEP(over));
    assert.deepEqual(r.routing.required, ['coderabbit'], name);
    assert.equal(r.ready, false, name);
  }
});

test('Dependabot: CI and threads still gate', () => {
  const semgrep = { name: 'semgrep', status: 'completed', conclusion: 'failure', app: { slug: 'github-actions' } };
  const ci = evaluate(DEP({ extra: { checkRuns: [semgrep, ...ciExcept('semgrep')] } }));
  assert.equal(ci.ready, false);
  assert.ok(ci.reasons.some((x) => /semgrep/.test(x)), ci.reasons.join('; '));
  const thread = evaluate(DEP({ extra: { threads: [{ isResolved: false }] } }));
  assert.equal(thread.ready, false);
});

// ---------------------------------------------------------------------------------------------
// P4b proof gate (DW-102): a PR body names one proof type and shows RED and GREEN evidence. READY
// reads it from the PR body only. Each test names the failure it guards; the mutation check
// (.claude/cache/p4b-tmp/mutate.mjs) breaks the code and confirms the matching test fails.
// ---------------------------------------------------------------------------------------------
const proofReasons = (r) => r.reasons.filter((x) => x.startsWith(RS.PROOF_REASON_PREFIX));
const check = (proofBody, over = {}) => evaluate(input({ proofBody, ...over }));
const GOOD = proof(HEAD);
const CMD = '`node --test x.test.mjs`';
const RED_F = proofField('RED', RED_SHA, 'not ok 1 - x');
const GREEN_F = proofField('GREEN', HEAD, '# fail 0');
const BEFORE_F = proofField('BEFORE', RED_SHA, '# fail 0');
const preamble = (type) => `\n\nProof type: ${type}\n\n`;
const readyOrWhy = (r) => r.reasons.join('; ');

test('proof: a body with no proof is NOT READY; the default fixture is READY only through its Evidence block', () => {
  assert.equal(evaluate(input()).ready, true);
  const r = check('');
  assert.equal(r.ready, false);
  assert.equal(r.proof.status, 'missing');
  assert.ok(proofReasons(r).some((x) => /"Proof type:" line/.test(x)), readyOrWhy(r));
});

test('proof: a block left inside an HTML comment does not count; a comment before a real block does not hide it', () => {
  const hidden = {
    'one-line comment': '\n\n<!-- Proof type: bugfix -->\n',
    'multi-line comment around a whole block': `\n\n<!--\n${GOOD}\n-->\n`,
    'comment opened mid-line': '\n\ntext <!-- start\nProof type: bugfix\n-->\n',
  };
  for (const [name, p] of Object.entries(hidden)) {
    const r = check(p);
    assert.equal(r.proof.status, 'missing', name);
    assert.equal(r.ready, false, name);
  }
  const visible = check(`\n<!-- note -->\n<!-- another\nnote -->${GOOD}`);
  assert.equal(visible.ready, true, readyOrWhy(visible));
});

test('proof: a block inside the Greptile or CodeRabbit body block does not count; one after the block does', () => {
  const greptile = (inner) => `\n<!-- greptile_comment -->\n${inner}\n<!-- /greptile_comment -->\n`;
  const rabbit = (inner) => `\n<!-- This is an auto-generated comment: summarize by coderabbit.ai -->\n${inner}\n<!-- end of auto-generated comment: summarize by coderabbit.ai -->\n`;
  for (const [name, wrap] of [['greptile', greptile], ['coderabbit', rabbit]]) {
    const hidden = check(wrap(GOOD));
    assert.equal(hidden.proof.status, 'missing', name);
    assert.equal(hidden.ready, false, name);
    const after = check(`${wrap('Summary text.')}${GOOD}`);
    assert.equal(after.ready, true, `${name}: ${readyOrWhy(after)}`);
  }
});

test('proof: field lines inside a code fence are not fields (4-backtick and ~~~ fences too)', () => {
  const fencedBlocks = { 'four backticks around three': `\n\n\`\`\`\`markdown\n${GOOD}\n\`\`\`\`\n`, 'tilde fence': `\n\n~~~\n${GOOD}\n~~~\n` };
  for (const [name, p] of Object.entries(fencedBlocks)) {
    assert.equal(check(p).proof.status, 'missing', name);
  }
  const trick = `${preamble('bugfix')}RED: ${CMD} @ ${RED_SHA}\n\`\`\`text\nnot ok 1\nGREEN: ${CMD} @ ${HEAD}\n\`\`\`\n`;
  const r = check(trick);
  assert.equal(r.ready, false);
  assert.ok(proofReasons(r).some((x) => /needs a GREEN line/.test(x)), `a GREEN line inside the RED output is not a GREEN field: ${readyOrWhy(r)}`);
});

test('proof: "<!--" inside fenced output does not hide the GREEN line', () => {
  const p = `${preamble('bugfix')}${proofField('RED', RED_SHA, 'not ok 1\n<div><!-- never closed')}\n${GREEN_F}`;
  const r = check(p);
  assert.equal(r.ready, true, readyOrWhy(r));
});

test('proof: an unknown type is rejected, and the reason lists the six types', () => {
  const r = check(GOOD.replace('Proof type: bugfix', 'Proof type: tests'));
  assert.equal(r.ready, false);
  assert.equal(r.proof.status, 'invalid');
  const why = proofReasons(r).find((x) => /unknown proof type "tests"/.test(x));
  assert.ok(why, readyOrWhy(r));
  for (const t of ['bugfix', 'feature', 'refactor', 'ui', 'harness', 'docs']) assert.ok(why.includes(t), `${t} listed`);
});

test('proof: two Proof type lines are NOT READY', () => {
  const r = check(`${GOOD}\nProof type: feature\n`);
  assert.equal(r.ready, false);
  assert.ok(proofReasons(r).some((x) => /2 "Proof type:" lines/.test(x)), readyOrWhy(r));
});

test('proof: the type line must hold one clean type (no list, no extra words); a parenthetical is fine', () => {
  for (const v of ['bugfix, feature', 'bugfix | feature', 'bugfix feature', 'bugfix and feature']) {
    const r = check(GOOD.replace('Proof type: bugfix', `Proof type: ${v}`));
    assert.equal(r.ready, false, v);
    assert.ok(proofReasons(r).some((x) => /Name one type/.test(x)), `${v}: ${readyOrWhy(r)}`);
  }
  const note = check(GOOD.replace('Proof type: bugfix', 'Proof type: bugfix (fixes #12)'));
  assert.equal(note.ready, true, readyOrWhy(note));
});

test('proof: the template placeholder and an empty type value have no type', () => {
  for (const v of ['<bugfix | feature | refactor | ui | harness | docs>', '']) {
    const r = check(GOOD.replace('Proof type: bugfix', `Proof type: ${v}`));
    assert.equal(r.ready, false, `"${v}"`);
    assert.ok(proofReasons(r).some((x) => /has no type/.test(x)), `"${v}": ${readyOrWhy(r)}`);
  }
});

test('proof: bugfix, feature, ui and harness each need a RED line', () => {
  for (const type of ['bugfix', 'feature', 'ui', 'harness']) {
    const r = check(preamble(type) + GREEN_F);
    assert.equal(r.ready, false, type);
    assert.ok(proofReasons(r).some((x) => /needs a RED line/.test(x)), `${type}: ${readyOrWhy(r)}`);
    assert.equal(check(preamble(type) + RED_F + GREEN_F).ready, true, `${type} with RED and GREEN`);
  }
});

test('proof: a missing GREEN line is NOT READY', () => {
  const r = check(preamble('bugfix') + RED_F);
  assert.equal(r.ready, false);
  assert.ok(proofReasons(r).some((x) => /needs a GREEN line/.test(x)), readyOrWhy(r));
});

test('proof: a refactor needs BEFORE and GREEN; RED does not stand in for BEFORE', () => {
  const noBefore = check(preamble('refactor') + RED_F + GREEN_F);
  assert.equal(noBefore.ready, false);
  assert.ok(proofReasons(noBefore).some((x) => /needs a BEFORE line/.test(x)), readyOrWhy(noBefore));
  const ok = check(preamble('refactor') + BEFORE_F + GREEN_F);
  assert.equal(ok.ready, true, readyOrWhy(ok));
});

test('proof: the Pocock "**Before:**" line is not a BEFORE field (keys are upper case)', () => {
  const r = check(preamble('refactor') + BEFORE_F.replace('BEFORE:', '- **Before:**') + GREEN_F);
  assert.equal(r.ready, false);
  assert.ok(proofReasons(r).some((x) => /needs a BEFORE line/.test(x)), readyOrWhy(r));
});

test('proof: a field needs a command in backticks, and a placeholder command is no command', () => {
  const none = check(preamble('bugfix') + RED_F.replace(CMD, '') + GREEN_F);
  assert.equal(none.ready, false);
  assert.ok(proofReasons(none).some((x) => /RED line has no command in backticks/.test(x)), readyOrWhy(none));
  const holder = check(preamble('bugfix') + RED_F.replace(CMD, '`<command>`') + GREEN_F);
  assert.equal(holder.ready, false);
  assert.ok(proofReasons(holder).some((x) => /RED line has a placeholder command/.test(x)), readyOrWhy(holder));
});

test('proof: a field needs a commit of 7 to 40 hex characters; case does not matter', () => {
  for (const [name, sha] of [['none', ''], ['6 characters', 'cccccc'], ['not hex', 'zzzzzzz'], ['placeholder', '<red-sha>']]) {
    const r = check(preamble('bugfix') + RED_F.replace(`@ ${RED_SHA}`, sha === '' ? '' : `@ ${sha}`) + GREEN_F);
    assert.equal(r.ready, false, name);
    assert.ok(proofReasons(r).some((x) => /RED line names no commit/.test(x)), `${name}: ${readyOrWhy(r)}`);
  }
  const short = check(preamble('bugfix') + RED_F + proofField('GREEN', HEAD.slice(0, 7), '# fail 0'));
  assert.equal(short.ready, true, `a 7-character prefix of the head: ${readyOrWhy(short)}`);
  const upper = check(preamble('bugfix') + RED_F + proofField('GREEN', 'A'.repeat(7), '# fail 0'));
  assert.equal(upper.ready, true, `an upper-case prefix of the head: ${readyOrWhy(upper)}`);
});

test('proof: a field needs a fenced output block that is not empty', () => {
  const none = check(`${preamble('bugfix')}RED: ${CMD} @ ${RED_SHA}\n\nsome prose, no fence\n\n${GREEN_F}`);
  assert.equal(none.ready, false);
  assert.ok(proofReasons(none).some((x) => /RED line has no fenced output block/.test(x)), readyOrWhy(none));
  const empty = check(preamble('bugfix') + proofField('RED', RED_SHA, '  ') + GREEN_F);
  assert.equal(empty.ready, false);
  assert.ok(proofReasons(empty).some((x) => /RED output block is empty/.test(x)), readyOrWhy(empty));
  const gap = check(preamble('bugfix') + RED_F.replace('\n```text', '\n\n\n```text') + GREEN_F);
  assert.equal(gap.ready, true, `blank lines before the fence are fine: ${readyOrWhy(gap)}`);
});

test('proof: GREEN must name the head; a GREEN from an older commit is stale after a push', () => {
  const r = check(preamble('bugfix') + RED_F + proofField('GREEN', OLD, '# fail 0'));
  assert.equal(r.ready, false);
  assert.ok(proofReasons(r).some((x) => /bbbbbbb/.test(x) && /aaaaaaa/.test(x) && /not the head/.test(x)), readyOrWhy(r));
});

test('proof: a duplicate RED or GREEN line is NOT READY, not "first wins" or "last wins"', () => {
  const twoGreen = check(preamble('bugfix') + RED_F + proofField('GREEN', OLD, '# fail 0') + GREEN_F);
  assert.equal(twoGreen.ready, false);
  assert.ok(proofReasons(twoGreen).some((x) => /2 GREEN lines/.test(x)), readyOrWhy(twoGreen));
  const twoRed = check(preamble('bugfix') + RED_F + RED_F + GREEN_F);
  assert.ok(proofReasons(twoRed).some((x) => /2 RED lines/.test(x)), readyOrWhy(twoRed));
});

test('proof: a body with CRLF line endings parses (GitHub web edits save CRLF)', () => {
  const r = check(GOOD.replace(/\n/g, '\r\n'));
  assert.equal(r.ready, true, readyOrWhy(r));
});

test('proof: Markdown forms of the keys parse', () => {
  const forms = {
    'bold key, colon inside': GOOD.replace('Proof type: bugfix', '**Proof type:** `bugfix`').replace('RED:', '**RED:**').replace('GREEN:', '**GREEN:**'),
    'bold key, colon outside': GOOD.replace('Proof type: bugfix', '**Proof type**: bugfix').replace('RED:', '**RED**:').replace('GREEN:', '**GREEN**:'),
    'list items': GOOD.replace('Proof type:', '- Proof type:').replace('RED:', '- RED:').replace('GREEN:', '* GREEN:'),
    'mixed-case Proof type': GOOD.replace('Proof type: bugfix', 'proof TYPE: BugFix'),
    'at in place of @': GOOD.replaceAll(' @ ', ' at '),
  };
  for (const [name, p] of Object.entries(forms)) {
    const r = check(p);
    assert.equal(r.ready, true, `${name}: ${readyOrWhy(r)}`);
  }
});

// docs: the author must still write "Proof type: docs", and the review router must have classed THIS head docs.
const docsRouter = (sha, cls = 'docs') => ({ ...routerComment(sha), body: routerComment(sha).body.replace('class=infra', `class=${cls}`) });
const docsPr = (over = {}) => {
  const { labels = ['risk:docs'], router = docsRouter(HEAD), body: proofBody = proof(HEAD, 'docs') } = over;
  return routed(labels, { input: { ...NO_GREPTILE, proofBody }, router: false, eval: { comments: router ? [router] : [] } });
};

test('proof: "Proof type: docs" needs no RED or GREEN when the router classed this head docs and every risk label is risk:docs', () => {
  const r = evaluate(docsPr());
  assert.equal(r.ready, true, readyOrWhy(r));
  assert.equal(r.proof.status, 'ok');
  assert.equal(r.proof.type, 'docs');
});

test('proof: a docs claim fails when any docs condition is missing', () => {
  const cases = {
    'router class is not docs': { router: docsRouter(HEAD, 'infra') },
    'router saw an older head': { router: docsRouter(OLD) },
    'a higher risk label is on the PR': { labels: ['risk:docs', 'risk:normal'] },
    'no risk label at all': { labels: [] },
    'no router comment': { router: null },
  };
  for (const [name, over] of Object.entries(cases)) {
    const r = evaluate(docsPr(over));
    assert.equal(r.ready, false, name);
    assert.ok(proofReasons(r).some((x) => /docs/.test(x) && /router/.test(x)), `${name}: ${readyOrWhy(r)}`);
  }
  const noLine = evaluate(docsPr({ body: '' }));
  assert.equal(noLine.proof.status, 'missing', 'docs still needs the Proof type line');
});

// Dependabot: DEP() goes through input(), so its body carries the default Evidence block. Strip it.
const depNoProof = (over = {}) => {
  const r = DEP(over);
  r.pull.body = body(HEAD, 5);
  return r;
};

test('proof: a Dependabot PR (signed, all commits by the bot) is exempt', () => {
  const r = evaluate(depNoProof());
  assert.equal(r.ready, true, readyOrWhy(r));
  assert.equal(r.proof.status, 'exempt');
  assert.equal(r.proof.required, false);
});

test('proof: no exemption for a person commit, an unsigned commit, a User account or another bot', () => {
  for (const [name, over] of [
    ['person commit on the branch', { commits: [DEP_COMMIT, { author: 'Rev4nchist', githubSigned: true }] }],
    ['unsigned commit', { commits: [{ author: 'dependabot[bot]', githubSigned: false }] }],
    ['User account named dependabot[bot]', { user: { login: 'dependabot[bot]', type: 'User' } }],
    ['another bot', { user: { login: 'renovate[bot]', type: 'Bot' }, commits: [{ author: 'renovate[bot]', githubSigned: true }] }],
  ]) {
    const r = evaluate(depNoProof(over));
    assert.equal(r.proof.status, 'missing', name);
    assert.ok(proofReasons(r).length > 0, name);
    assert.equal(r.ready, false, name);
  }
});

test('proof: proofGate false (a repo other than CCv3) skips the check', () => {
  const r = evaluate({ ...input({ proofBody: '', ci: [APP_CHECKS] }), proofGate: false, appContract: APP_OK });
  assert.equal(r.ready, true, readyOrWhy(r));
  assert.equal(r.proof.status, 'off');
  assert.equal(proofReasons(r).length, 0);
});

test('proof: the Evidence template in pr-and-commit-style.md parses once filled, and fails while its placeholders remain', () => {
  const doc = readFileSync(new URL('../../.claude/rules-ondemand/pr-and-commit-style.md', import.meta.url), 'utf8').split(/\r?\n/);
  const start = doc.findIndex((l) => l.trim() === '~~~markdown');
  assert.ok(start >= 0, 'the "~~~markdown" template opener exists');
  const end = doc.indexOf('~~~', start + 1);
  assert.ok(end > start, 'the template closer exists');
  const template = doc.slice(start + 1, end).join('\n');
  const raw = check(`\n\n${template}\n`);
  assert.equal(raw.ready, false, 'a pasted template with its placeholders is not proof');
  const filled = template
    .replace(/Proof type: <[^>]*>/, 'Proof type: bugfix')
    .replaceAll('<command>', 'node --test x.test.mjs')
    .replace('<red-sha>', RED_SHA)
    .replace('<head-sha>', HEAD)
    .replace(/<failing output[^>]*>/, 'not ok 1 - x')
    .replace(/<passing output[^>]*>/, '# fail 0');
  const r = check(`\n\n${filled}\n`);
  assert.equal(r.ready, true, readyOrWhy(r));
  // Type, commands and SHAs filled; both output placeholders left in their fences.
  const keptOutputs = template
    .replace(/Proof type: <[^>]*>/, 'Proof type: bugfix')
    .replaceAll('<command>', 'node --test x.test.mjs')
    .replace('<red-sha>', RED_SHA)
    .replace('<head-sha>', HEAD);
  const kept = check(`\n\n${keptOutputs}\n`);
  assert.equal(kept.ready, false, 'an output placeholder left in its fence is not proof');
  const reasons = proofReasons(kept);
  assert.ok(reasons.some((x) => /RED output block is a placeholder/.test(x)), reasons.join(' | '));
  assert.ok(reasons.some((x) => /GREEN output block is a placeholder/.test(x)), reasons.join(' | '));
});

test('proof: every proof reason starts with the prefix and matches none of the pr-loop mod reason patterns', () => {
  // Copies of the patterns in .claude/plugins/ccv3-mods/hooks/pr-loop/model.ts (PER_PR_ERROR line 82,
  // FAILED_CHECK 110, GREPTILE_FAILED 129, CANCELLED_REVIEW 250). Update them when the mod changes.
  const modPatterns = [
    /HTTP 404|Not Found \(HTTP|Could not resolve to|more than \d+ /i,
    /^status ".*" is (failure|error)$|^check ".*" is completed\//,
    /^Greptile check ended failure/,
    /was cancelled \(superseded by a push\)/,
  ];
  const bad = [
    '', GOOD.replace('Proof type: bugfix', 'Proof type: tests'), `${GOOD}\nProof type: feature\n`, preamble('bugfix') + GREEN_F,
    preamble('bugfix') + RED_F, preamble('bugfix') + RED_F.replace(CMD, '') + GREEN_F, preamble('bugfix') + RED_F + proofField('GREEN', OLD, 'x'),
    preamble('bugfix') + RED_F + GREEN_F + GREEN_F, preamble('docs'), GOOD.replace('Proof type: bugfix', 'Proof type: bugfix, feature'),
  ];
  for (const p of bad) {
    const reasons = proofReasons(check(p));
    assert.ok(reasons.length > 0, 'a bad body gives a proof reason');
    for (const reason of reasons) for (const re of modPatterns) assert.equal(re.test(reason), false, `${re}: ${reason}`);
  }
});

test('proof: a GREEN sha with a typo past the 7th character shows as written, and the head at the same length (RC10)', () => {
  // Breaks when: the message cuts both shas to 7 characters, so "c9866d2, not the head c9866d2" hides which character is wrong.
  const typo = `${HEAD.slice(0, 11)}b${HEAD.slice(12, 20)}`;
  const reasons = proofReasons(check(proof(typo)));
  assert.ok(reasons.some((x) => x.includes(`GREEN names commit ${typo}, not the head ${HEAD.slice(0, 20)}.`)), reasons.join(' | '));
  const short = proofReasons(check(proof(OLD.slice(0, 7))));
  assert.ok(short.some((x) => x.includes(`GREEN names commit ${OLD.slice(0, 7)}, not the head ${HEAD.slice(0, 7)}.`)), short.join(' | '));
});

test('proof: a null PR body is "missing", never a throw', () => {
  assert.deepEqual(RS.parseProof(null).types, []);
  assert.deepEqual(RS.parseProof(undefined).types, []);
  const i = input();
  i.pull.body = null;
  const r = evaluate(i);
  assert.equal(r.proof.status, 'missing');
  assert.equal(r.ready, false);
});

// ---------------------------------------------------------------------------------------------
// PR2: CodeRabbit "Outside diff range comments (N)". The findings sit in the REVIEW BODY and make no
// review thread, so `unresolved` stays 0. READY reads only the count N from the newest CodeRabbit
// review of the head. Heading shape copied from the live bodies of PR #193 (reviews on 8491cd23 and 41f3dbe4).
// Failure modes:
//  F1 N > 0 on the head review does not block READY (the #193 miss)
//  F2 a review of an older commit counts against the new head
//  F3 a body with no heading (or only "Outside diff comments:" prompt text, or a number in finding text) reads as N > 0
//  F4 an older head review wins over the newest one (either direction)
//  F5 a review by a person, or by a User account named like the bot, counts
//  F6 the count is read only when the labels require CodeRabbit (an unlabelled PR slips)
//  F7 the "Outside-diff: handled" list is not honoured, or fewer than N entries are honoured
//  F8 the list counts what is not an entry: empty bullets, a fenced or commented example, bullets of another section
//  F9 the count is missing from the JSON the pr_watch mod reads
// ---------------------------------------------------------------------------------------------
const OD_HEADING = (n) => [
  '> [!CAUTION]',
  '> Some comments are outside the diff and can’t be posted inline due to GitHub limitations.',
  '> ',
  `> **⚠️ Outside diff range comments (${n})**`,
  '> ',
  '> <details>',
  '> <summary><strong>Major</strong> · Deny PR creates without a verifiable body · <code>pre-pr-gate.ts:201-204</code></summary><blockquote>',
].join('\n');
const odReview = (commit, n, at, over = {}) => ({
  user: CR_BOT,
  commit_id: commit,
  submitted_at: at,
  body: `<!-- coderabbit-ai-generated:v1 -->\n\n**Actionable comments posted: 1**\n\n${n === null ? '' : OD_HEADING(n)}\n\n---\n\nReview info\n`,
  ...over,
});
const T1 = '2026-10-28T10:00:00Z';
const T2 = '2026-10-28T11:00:00Z';
const odEval = (reviews, proofExtra = '') => evaluate({ ...input({ proofBody: `${proof(HEAD)}${proofExtra}` }), reviews, comments: [] });
const HANDLED = (n, heading = '## Outside-diff: handled') => `\n\n${heading}\n\n${Array.from({ length: n }, (_, i) => `- finding ${i + 1}: fixed in abc123${i}`).join('\n')}\n`;
const odFn = (name) => {
  assert.equal(typeof RS[name], 'function', `review-status.mjs must export ${name}`);
  return RS[name];
};

test('outside-diff F1: N > 0 on the head review is NOT READY, and the reason names N and the head', () => {
  const r = odEval([odReview(HEAD, 3, T1)]);
  assert.equal(r.unresolved, 0, 'no review thread exists for these findings');
  assert.equal(r.ready, false, 'READY must fail closed while the head review lists outside-diff findings');
  const why = r.reasons.find((x) => /outside.diff/i.test(x));
  assert.ok(why, r.reasons.join('; '));
  assert.match(why, /\b3\b/);
  assert.ok(why.includes(HEAD.slice(0, 7)), `reason names the head: ${why}`);
});

test('outside-diff F6: the count blocks an unlabelled (Greptile-only) PR as well', () => {
  const r = odEval([odReview(HEAD, 1, T1)]);
  assert.equal(r.coderabbit, null, 'the fixture PR does not require CodeRabbit');
  assert.equal(r.ready, false);
});

test('outside-diff F6: the count blocks a review:coderabbit PR too', () => {
  const i = routed(['review:coderabbit'], { input: NO_GREPTILE, eval: { reviews: [odReview(HEAD, 2, T2)] } });
  const r = evaluate(i);
  assert.equal(r.coderabbitOutsideDiff, 2);
  assert.equal(r.ready, false, r.reasons.join('; '));
});

test('outside-diff F2: findings on an older commit still count after a push (a push must not clear them)', () => {
  // A review of a new head covers only the new commits, so it never repeats the old outside-diff findings.
  const r = odEval([odReview(OLD, 4, T1)]);
  assert.equal(r.coderabbitOutsideDiff, 4);
  assert.equal(r.ready, false, 'unread findings on an older commit keep READY failing');
  assert.equal(odEval([odReview(OLD, 4, T1)], HANDLED(4)).ready, true, 'a handled list that covers them clears it');
});

test('outside-diff F3: no heading means N = 0 and the field is still present', () => {
  const r = odEval([odReview(HEAD, null, T1)]);
  assert.equal(r.coderabbitOutsideDiff, 0);
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(odEval([]).coderabbitOutsideDiff, 0, 'no review at all');
});

test('outside-diff F3: the details/summary heading shape is read too', () => {
  const count = odFn('codeRabbitOutsideDiff');
  const shapes = [
    '<details>\n<summary>⚠️ Outside diff range comments (2)</summary><blockquote>\n\nfinding\n</blockquote></details>',
    '> <summary>⚠️ Outside diff range comments (2)</summary><blockquote>',
    '<details><summary>Outside diff range comments (2)</summary>',
  ];
  for (const shape of shapes) {
    const review = odReview(HEAD, null, T1, { body: `**Actionable comments posted: 1**\n\n${shape}\n` });
    assert.equal(count({ head: HEAD, reviews: [review] }), 2, shape);
  }
});

test('outside-diff F3: only the heading count is read, not finding text or the prompt block', () => {
  const count = odFn('codeRabbitOutsideDiff');
  const texts = {
    'prompt block, no count': 'Outside diff comments:\nReview comments at @a.ts:\n- Around line 191-206: fix it (5 places).',
    'finding text with a number in brackets': '**Check the checkout (2) before accepting `--repo`.**\nThere are comments (7) outside the diff.',
    'a different heading': '**Nitpick comments (4)**',
  };
  for (const [name, text] of Object.entries(texts)) {
    assert.equal(count({ head: HEAD, reviews: [odReview(HEAD, null, T1, { body: `Actionable comments posted: 1\n${text}` })] }), 0, name);
  }
});

test('outside-diff F3: the heading is read in the live shape and its plain variants', () => {
  const count = odFn('codeRabbitOutsideDiff');
  const bodies = {
    'live blockquote with bold and emoji': [OD_HEADING(1), 1],
    'two digits': [OD_HEADING(12), 12],
    'plain line': ['Outside diff range comments (2)', 2],
    'bold, no emoji, mixed case': ['**Outside Diff Range Comments (5)**', 5],
    'CRLF line endings': [OD_HEADING(3).replace(/\n/g, '\r\n'), 3],
  };
  for (const [name, [text, n]] of Object.entries(bodies)) {
    assert.equal(count({ head: HEAD, reviews: [odReview(HEAD, null, T1, { body: `**Actionable comments posted: 1**\n\n${text}\n` })] }), n, name);
  }
});

test('outside-diff F4: the count is the sum over every CodeRabbit review, whatever the array order', () => {
  const count = odFn('codeRabbitOutsideDiff');
  const newerClean = [odReview(HEAD, 3, T1), odReview(HEAD, null, T2)];
  const newerDirty = [odReview(HEAD, null, T1), odReview(HEAD, 2, T2)];
  const both = [odReview(OLD, 3, T1), odReview(HEAD, 2, T2)];
  for (const [name, reviews, n] of [['a newer clean review does not clear earlier findings', newerClean, 3], ['newer review has findings', newerDirty, 2], ['old and new commits add up', both, 5]]) {
    assert.equal(count({ head: HEAD, reviews }), n, `${name}, API order`);
    assert.equal(count({ head: HEAD, reviews: [...reviews].reverse() }), n, `${name}, reversed order`);
  }
});

test('outside-diff F4: a newer CodeRabbit review of the head with no review sentence (a thread reply) does not reset N', () => {
  // GitHub can record a reply to a review comment as an extra COMMENTED review with an empty body.
  // A reply review holds no "Outside diff range comments (N)" heading, so it adds 0 and cannot reset the sum.
  const count = odFn('codeRabbitOutsideDiff');
  const reply = (body) => odReview(HEAD, null, T2, { body });
  for (const [name, body] of [['empty body', ''], ['null body', null], ['short text without the sentence', 'Thanks, noted.']]) {
    const reviews = [odReview(HEAD, 3, T1), reply(body)];
    assert.equal(count({ head: HEAD, reviews }), 3, `${name}, API order`);
    assert.equal(count({ head: HEAD, reviews: [...reviews].reverse() }), 3, `${name}, reversed order`);
  }
  const r = odEval([odReview(HEAD, 3, T1), reply('')]);
  assert.equal(r.ready, false, 'an empty reply review must not make the head READY');
});

test('outside-diff F4: a newer review of an OLDER commit does not hide the findings on the head', () => {
  const r = odEval([odReview(HEAD, 2, T1), odReview(OLD, null, T2)]);
  assert.equal(r.coderabbitOutsideDiff, 2);
  assert.equal(r.ready, false);
});

test('outside-diff F4b: the same review listed twice by the API is counted once', () => {
  const count = odFn('codeRabbitOutsideDiff');
  const review = { ...odReview(OLD, 3, T1), id: 9001 };
  assert.equal(count({ head: HEAD, reviews: [review, { ...review }] }), 3);
});

test('outside-diff F5: only the CodeRabbit app counts', () => {
  const count = odFn('codeRabbitOutsideDiff');
  const person = odReview(HEAD, 3, T1, { user: { login: 'someone', type: 'User' } });
  const lookalike = odReview(HEAD, 3, T1, { user: { login: 'coderabbitai[bot]', type: 'User' } });
  assert.equal(count({ head: HEAD, reviews: [person] }), 0);
  assert.equal(count({ head: HEAD, reviews: [lookalike] }), 0);
});

test('outside-diff F7: an "Outside-diff: handled" list with N entries makes it READY again', () => {
  const r = odEval([odReview(HEAD, 3, T1)], HANDLED(3));
  assert.equal(r.coderabbitOutsideDiff, 3, 'the count stays visible when handled');
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('outside-diff F7: more entries than N is fine; fewer than N keeps READY failing and the reason shows both numbers', () => {
  assert.equal(odEval([odReview(HEAD, 2, T1)], HANDLED(4)).ready, true);
  const r = odEval([odReview(HEAD, 3, T1)], HANDLED(2));
  assert.equal(r.ready, false);
  const why = r.reasons.find((x) => /outside.diff/i.test(x));
  assert.ok(why, r.reasons.join('; '));
  assert.match(why, /\b3\b/);
  assert.match(why, /\b2\b/);
});

test('outside-diff F7: a list written for an earlier, smaller N does not cover a new head review with more', () => {
  const r = odEval([odReview(OLD, 2, T1), odReview(HEAD, 4, T2)], HANDLED(2));
  assert.equal(r.ready, false);
});

test('outside-diff F7: a handled list with no review findings changes nothing', () => {
  const r = odEval([odReview(HEAD, null, T1)], HANDLED(2));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.reasons.some((x) => /outside.diff/i.test(x)), false);
});

test('outside-diff F7/F8: outsideDiffHandled counts the bullet entries under the heading', () => {
  const handled = odFn('outsideDiffHandled');
  const entries = '- one: fixed in abc1234\n* two: dismissed, not a bug\n- three';
  const cases = {
    'h2 heading': [`## Outside-diff: handled\n${entries}`, 3],
    'plain heading line': [`Outside-diff: handled\n${entries}`, 3],
    'bold heading': [`**Outside-diff: handled**\n${entries}`, 3],
    'lower case': [`outside-diff: handled\n${entries}`, 3],
    'blank line after the heading': [`## Outside-diff: handled\n\n${entries}`, 3],
    'CRLF': [`## Outside-diff: handled\r\n${entries.replace(/\n/g, '\r\n')}\r\n`, 3],
    'text before and after the section': [`Intro.\n\n## Outside-diff: handled\n${entries}\n\n## Next section\n- not mine\n`, 3],
    'no section': ['## Summary\n- a\n- b\n', 0],
    'null body': [null, 0],
  };
  for (const [name, [text, n]] of Object.entries(cases)) assert.equal(handled(text), n, name);
});

test('outside-diff F8: empty bullets, a fenced or commented example and bullets under another heading are not entries', () => {
  const handled = odFn('outsideDiffHandled');
  const cases = {
    'empty bullets': '## Outside-diff: handled\n-\n- \n*\n',
    'placeholder only': '## Outside-diff: handled\n- <finding and what you did>\n',
    'inside a code fence': '```md\n## Outside-diff: handled\n- one\n- two\n```\n',
    'inside an HTML comment': '<!--\n## Outside-diff: handled\n- one\n- two\n-->\n',
    'bullets above the heading': '- one\n- two\n## Outside-diff: handled\n',
    'bullets under the next heading': '## Outside-diff: handled\n## Evidence\n- one\n- two\n',
    'prose line ends the list': '## Outside-diff: handled\nNone yet.\n- one\n- two\n',
  };
  for (const [name, text] of Object.entries(cases)) assert.equal(handled(text), 0, name);
});

test('outside-diff F8: indented detail lines under one entry are not extra entries', () => {
  const handled = odFn('outsideDiffHandled');
  assert.equal(handled('## Outside-diff: handled\n- one\n  - why\n  - how\n'), 1, 'two-space sub-bullets');
  assert.equal(handled('## Outside-diff: handled\n- one\n\t- why\n    - how\n'), 1, 'tab and four-space sub-bullets');
  assert.equal(handled('## Outside-diff: handled\n- one\n  - why\n- two\n  - why\n'), 2, 'each top-level entry counts once');
  const r = odEval([odReview(HEAD, 3, T1)], '\n\n## Outside-diff: handled\n- one\n  - why\n  - how\n');
  assert.equal(r.ready, false, 'one entry with sub-bullets must not cover N = 3');
});

test('outside-diff F8: blank lines between top-level bullets keep the list going', () => {
  const handled = odFn('outsideDiffHandled');
  assert.equal(handled('## Outside-diff: handled\n\n- one\n\n- two\n\n- three\n'), 3);
});

test('outside-diff F9: the JSON result carries the count as a number, 0 included', () => {
  for (const [reviews, n] of [[[], 0], [[odReview(HEAD, 5, T1)], 5]]) {
    const r = odEval(reviews);
    assert.equal(typeof r.coderabbitOutsideDiff, 'number');
    assert.equal(r.coderabbitOutsideDiff, n);
  }
});

// ---------------------------------------------------------------------------------------------
// PR checkpoint (PR A, spec sections 3.4 and 6): review:none, the raise reason, G1 and the state attributes.
//
// New contract, written before the code:
//   routerState(comments) -> { class, head, pathway, pclass } | null    pathway/pclass null when absent or not on the list
//   requiredBots(['review:none'], auto) -> { greptile: false, coderabbit: false }   after the deep and coderabbit checks
//   evaluate: review:none with no router state on the head -> no bot, NOT READY, reason
//     "the router has not classified this head; re-run the router workflow"
//   evaluate: state pathway=none and class above pclass -> NOT READY, reason "class raised after the checkpoint"
//   evaluate: state pathway=both keeps Greptile required while greptileAuto is false (G1)
//
// How it can fail, and the test that catches it:
//   review:none still asks for Greptile (the old default) or CodeRabbit               -> RN1, RN2
//   a stricter label next to review:none is overridden                                 -> RN1b (passes before the change)
//   review:none with no state on the head is READY (or falls to CodeRabbit)            -> RN3
//   the raise after the checkpoint is READY                                            -> RN4
//   the raise reason fires on a pathway that is not none                              -> RN4
//   G1 drops Greptile on a both PR when auto is off, or forces it when no state says both -> RN5
//   G1 is skipped when the pathway=both state is for an older head (a stale state never relaxes) -> RN5
//   RN2, RN3, RN4 hold only with Greptile auto on: with auto off, keep() asks for CodeRabbit -> loops over greptileAuto
//   a person risk label above the saved class on a review:none PR asks for a bot (keep())   -> RN8
//   a forged pathway= in a person comment steers READY                                 -> RN6
//   routerState does not return the attributes, or accepts junk                        -> RN7
const stateComment = (sha, attrs, { id = 900, user = { login: 'github-actions[bot]', type: 'Bot' } } = {}) => ({
  id, user, body: `<!-- review-router -->\n<!-- review-router-state ${attrs.replace('HEAD', sha)} -->\nNo open router notes.`,
});
const noRouter = (labels, comments, over = {}) => routed(labels, { router: false, input: NO_GREPTILE, ...over, eval: { ...over.eval, comments } });
const NONE_STATE = (sha = HEAD) => stateComment(sha, 'class=normal head=HEAD pathway=none pclass=normal');

test('RN1: review:none needs no bot, with Greptile auto on or off', () => {
  for (const auto of [true, false]) {
    const r = requiredBots(['review:none'], auto);
    assert.equal(r.greptile, false, `auto ${auto}`);
    assert.equal(r.coderabbit, false, `auto ${auto}`);
    assert.equal(r.source, 'labels');
  }
  const risk = requiredBots(['review:none', 'risk:normal'], true);
  assert.deepEqual([risk.greptile, risk.coderabbit], [false, false], 'a risk label next to review:none keeps no bot');
});

test('RN1b: a stricter review label next to review:none wins (passes before the change)', () => {
  const only = (r) => [r.greptile, r.coderabbit];
  assert.deepEqual(only(requiredBots(['review:none', 'review:deep'])), [true, true]);
  assert.deepEqual(only(requiredBots(['review:none', 'review:coderabbit'])), [false, true]);
  assert.deepEqual(only(requiredBots(['review:none', 'review:deep-held'])), [false, true]);
});

const AUTO = (auto) => ({ eval: { greptileAuto: auto } });

test('RN2: a review:none PR with the router state on the head is READY with no bot review, with Greptile auto on or off', () => {
  for (const auto of [true, false]) {
    const r = evaluate(noRouter(['review:none', 'risk:normal'], [NONE_STATE()], AUTO(auto)));
    assert.equal(r.ready, true, `auto ${auto}: ${r.reasons.join('; ')}`);
    assert.deepEqual(r.routing.required, [], `auto ${auto}`);
    assert.equal(r.routing.unverified, undefined, `auto ${auto}`);
    assert.equal(r.coderabbit, null, `auto ${auto}: no CodeRabbit review is asked for`);
  }
});

test('RN3: review:none with no router state on the head needs no bot and is NOT READY with the router reason', () => {
  const reason = 'the router has not classified this head; re-run the router workflow';
  for (const auto of [true, false]) {
    for (const [name, comments] of [['no comment', []], ['state of an older head', [NONE_STATE(OLD)]]]) {
      const r = evaluate(noRouter(['review:none'], comments, AUTO(auto)));
      const at = `${name}, auto ${auto}`;
      assert.equal(r.ready, false, at);
      assert.deepEqual(r.routing.required, [], `${at}: no bot is requested`);
      assert.equal(r.coderabbit, null, at);
      assert.ok(r.reasons.some((x) => x.includes(reason)), `${at}: ${r.reasons.join('; ')}`);
    }
  }
});

test('RN4: pathway none with a class above pclass is NOT READY with the raise reason; other cases are READY', () => {
  const raised = stateComment(HEAD, `class=infra head=${HEAD} pathway=none pclass=normal`);
  for (const auto of [true, false]) {
    const r = evaluate(noRouter(['review:none', 'risk:infra'], [raised], AUTO(auto)));
    assert.equal(r.ready, false, `auto ${auto}`);
    assert.deepEqual(r.routing.required, [], `auto ${auto}`);
    assert.ok(r.reasons.some((x) => /class raised after the checkpoint/.test(x)), `auto ${auto}: ${r.reasons.join('; ')}`);
  }
  const same = stateComment(HEAD, `class=infra head=${HEAD} pathway=none pclass=infra`);
  assert.equal(evaluate(noRouter(['review:none', 'risk:infra'], [same])).ready, true, 'class equal to pclass is fine');
  // A coderabbit pathway can rise freely: the raise reason is for pathway none only.
  const cr = stateComment(HEAD, `class=infra head=${HEAD} pathway=coderabbit pclass=normal`);
  const withCr = evaluate(routed(['review:coderabbit', 'risk:infra'], { router: false, input: NO_GREPTILE, eval: { reviews: [CR_REVIEW], comments: [cr] } }));
  assert.ok(!withCr.reasons.some((x) => /class raised after the checkpoint/.test(x)), withCr.reasons.join('; '));
  assert.equal(withCr.ready, true, withCr.reasons.join('; '));
});

test('RN5 (G1): pathway=both in the state keeps Greptile required while Greptile auto is off', () => {
  const both = stateComment(HEAD, `class=infra head=${HEAD} pathway=both pclass=infra`);
  const r = evaluate(routed(['review:deep'], { router: false, input: NO_GREPTILE, eval: { reviews: [CR_REVIEW], comments: [both], greptileAuto: false } }));
  assert.deepEqual(r.routing.required, ['greptile', 'coderabbit']);
  assert.equal(r.ready, false, 'Greptile has not reviewed the head');
  // Control: the same PR with no pathway=both in the state still drops Greptile while auto is off.
  const plain = stateComment(HEAD, `class=infra head=${HEAD}`);
  const c = evaluate(routed(['review:deep'], { router: false, input: NO_GREPTILE, eval: { reviews: [CR_REVIEW], comments: [plain], greptileAuto: false } }));
  assert.deepEqual(c.routing.required, ['coderabbit']);
  assert.equal(c.ready, true, c.reasons.join('; '));
});

test('RN5b (G1): a pathway=both state for an older head still keeps Greptile required (stricter, never relaxes); READY stays false', () => {
  const stale = stateComment(OLD, `class=infra head=${OLD} pathway=both pclass=infra`);
  const r = evaluate(routed(['review:deep'], { router: false, input: NO_GREPTILE, eval: { reviews: [CR_REVIEW], comments: [stale], greptileAuto: false } }));
  assert.deepEqual(r.routing.required, ['greptile', 'coderabbit']);
  assert.equal(r.ready, false);
});

test('RN6: a forged pathway= in a person comment is ignored, even with a lower id than the router comment', () => {
  const real = stateComment(HEAD, `class=infra head=${HEAD} pathway=both pclass=infra`, { id: 900 });
  const forged = stateComment(HEAD, `class=infra head=${HEAD} pathway=none pclass=infra`, { id: 1, user: { login: 'someone', type: 'User' } });
  const r = evaluate(routed(['review:deep'], { router: false, input: NO_GREPTILE, eval: { reviews: [CR_REVIEW], comments: [forged, real], greptileAuto: false } }));
  assert.deepEqual(r.routing.required, ['greptile', 'coderabbit'], 'only the bot comment says both');
  // A forged "none" state cannot make a review:none PR READY either.
  const lone = evaluate(noRouter(['review:none'], [stateComment(HEAD, `class=normal head=${HEAD} pathway=none pclass=normal`, { id: 1, user: { login: 'someone', type: 'User' } })]));
  assert.equal(lone.ready, false);
  assert.ok(lone.reasons.some((x) => /has not classified this head/.test(x)), lone.reasons.join('; '));
});

test('RN8: a person risk label above the saved class on a review:none PR still names no bot, and the PR is NOT READY', () => {
  for (const auto of [true, false]) {
    const r = evaluate(noRouter(['review:none', 'risk:high'], [NONE_STATE()], AUTO(auto)));
    assert.deepEqual(r.routing.required, [], `auto ${auto}: review:none wants no bot, so keep() must not add one`);
    assert.equal(r.coderabbit, null, `auto ${auto}`);
    assert.equal(r.ready, false, `auto ${auto}: the router has not routed the higher label`);
  }
});

test('RN7: routerState returns pathway and pclass from a bot comment, null when absent or not on the list', () => {
  const s = RS.routerState([stateComment(HEAD, `class=infra head=${HEAD} pathway=none pclass=normal`)]);
  assert.deepEqual(s, { class: 'infra', head: HEAD, pathway: 'none', pclass: 'normal' });
  const held = RS.routerState([stateComment(HEAD, `class=steering head=${HEAD} held=apex_d3 pathway=both pclass=steering`)]);
  assert.equal(held.pathway, 'both');
  assert.equal(held.pclass, 'steering');
  const old = RS.routerState([stateComment(HEAD, `class=infra head=${HEAD}`)]);
  assert.deepEqual(old, { class: 'infra', head: HEAD, pathway: null, pclass: null });
  const junk = RS.routerState([stateComment(HEAD, `class=infra head=${HEAD} pathway=evil pclass=nonsense`)]);
  assert.equal(junk.class, 'infra');
  assert.equal(junk.pathway, null);
  assert.equal(junk.pclass, null);
  assert.equal(RS.routerState([stateComment(HEAD, `class=infra head=${HEAD} pathway=none pclass=normal`, { user: { login: 'someone', type: 'User' } })]), null);
});

test('RN5c (G1): pathway=both with no review:* label requires CodeRabbit too, not Greptile alone', () => {
  const both = stateComment(HEAD, `class=infra head=${HEAD} pathway=both pclass=infra`);
  const r = evaluate(routed(['risk:infra'], { router: false, input: NO_GREPTILE, eval: { reviews: [CR_REVIEW], comments: [both], greptileAuto: false } }));
  assert.deepEqual(r.routing.required, ['greptile', 'coderabbit'], 'auto off adds CodeRabbit; G1 must not drop it');
});

test('RN9z: no note review-status.mjs exports tells a person to run /checkpoint, a built-in of Claude Code; the notes name pr_checkpoint', () => {
  const notes = Object.entries(RS).filter(([, v]) => typeof v === 'string');
  assert.ok(notes.length >= 3, 'review-status.mjs exports its note texts as strings');
  for (const [name, text] of notes) assert.ok(!text.includes('/checkpoint'), `${name} names /checkpoint: ${text}`);
  assert.match(RS.CLASS_RAISED_NOTE, /Call pr_checkpoint \{pr\}: it asks Dave whether to return the PR to draft and pick again/);
  assert.match(RS.NONE_NO_CHECKPOINT_NOTE, /call pr_checkpoint \{pr\} /);
  for (const [name, text] of notes) assert.doesNotMatch(text, /run \/pathway|\/slot pay/i, `${name} tells a person to type a command: ${text}`);
});

test('RN9: review:none whose router state on the head saved no pathway=none checkpoint is NOT READY and asks no bot', () => {
  const reason = 'review:none has no saved checkpoint (pathway=none) on this head; call pr_checkpoint {pr} or re-run the router workflow';
  const states = [
    ['no pathway', stateComment(HEAD, 'class=normal head=HEAD')],
    ['pathway none, no pclass', stateComment(HEAD, 'class=normal head=HEAD pathway=none')],
    ['pathway coderabbit', stateComment(HEAD, 'class=normal head=HEAD pathway=coderabbit pclass=normal')],
  ];
  for (const auto of [true, false]) {
    for (const [name, comment] of states) {
      const r = evaluate(noRouter(['review:none', 'risk:normal'], [comment], AUTO(auto)));
      const at = `${name}, auto ${auto}`;
      assert.equal(r.ready, false, at);
      assert.deepEqual(r.routing.required, [], `${at}: no bot is requested`);
      assert.ok(r.reasons.some((x) => x.includes(reason)), `${at}: ${r.reasons.join('; ')}`);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// PR checkpoint (PR C, spec section 4): additive JSON fields the pr-loop mod reads. No READY logic changes.
//
// New contract, written before the code:
//   evaluate(...).isDraft               boolean, pull.draft === true
//   evaluate(...).labels                the label names on the PR (strings)
//   evaluate(...).coderabbitRequests    number: issue comments by a NON-bot author whose trimmed body starts with
//                                       "@coderabbitai review" or "@coderabbitai full review"
//   evaluate(...).coderabbitRounds      coderabbitRoundsOf({ reviews, comments })
//   export coderabbitRoundsOf({ reviews = [], comments = [] }) -> number: the CodeRabbit PR reviews bought so far
//       no bot review and no request                                        0
//       else max(botReviews, requests + (first bot review older than the first request ? 1 : 0))
//       botReviews = distinct commit_id values among the coderabbitai[bot] review objects
//   export DRAFT_REASON = 'PR is a draft (no bot review on drafts)'   the reason evaluate pushes for a draft
//
// How it can fail, and the test that catches it:
//   isDraft or labels missing, or isDraft true for a non-draft                    -> RS1
//   a request counted from a bot, from a rate-limit comment or from "reviewer"    -> RS2
//   "full review" not counted, or leading whitespace breaks the match             -> RS2
//   coderabbitRoundsOf missing, or the auto opening plus 2 requests is not 3      -> RS3
//   a request before the first review is counted twice                            -> RS3
//   two review objects of one commit count as two rounds (the round ask fires early) -> RS4
//   an empty-body thread-reply review counts as a round                                       -> RS4
//   a non-empty review body without 'Actionable comments posted' is skipped as a round        -> RS4
//   the JSON drops the fields, or they are not numbers/booleans                   -> RS5
//   DRAFT_REASON not exported, or evaluate writes another text                    -> RS6
const REQ_USER = { login: 'Rev4nchist', type: 'User' };
const reqComment = (id, body, createdAt, user = REQ_USER) => ({ id, user, body, created_at: createdAt });
const crBotReview = (commit, at) => ({ user: CR_BOT, commit_id: commit, submitted_at: at, body: 'Actionable comments posted: 0' });
const rsFn = (name) => {
  assert.equal(typeof RS[name], 'function', `review-status.mjs must export ${name}`);
  return RS[name];
};

test('RS1: isDraft and labels are in the result; a non-draft is false', () => {
  const draft = evaluate(routed(['review:coderabbit', 'risk:infra'], { draft: true }));
  assert.equal(draft.isDraft, true);
  assert.deepEqual(draft.labels, ['review:coderabbit', 'risk:infra']);
  const open = evaluate(routed(['review:none'], { draft: false }));
  assert.equal(open.isDraft, false);
  assert.deepEqual(open.labels, ['review:none']);
  assert.equal(evaluate(routed([], {})).isDraft, false, 'no draft key on the pull is not a draft');
});

test('RS2: coderabbitRequests counts only a person asking for a review', () => {
  const comments = [
    reqComment(1, '@coderabbitai review', '2026-10-28T10:00:00Z'),
    reqComment(2, '  @coderabbitai full review\n', '2026-10-28T11:00:00Z'),
    reqComment(3, '@coderabbitai rate limit', '2026-10-28T11:30:00Z'),
    reqComment(4, '@coderabbitai reviewer please', '2026-10-28T11:40:00Z'),
    reqComment(5, '> @coderabbitai review', '2026-10-28T11:50:00Z'),
    reqComment(6, '@coderabbitai review', '2026-10-28T12:00:00Z', { login: 'coderabbitai[bot]', type: 'Bot' }),
    reqComment(7, '@coderabbitai review', '2026-10-28T12:10:00Z', { login: 'github-actions[bot]', type: 'Bot' }),
    reqComment(8, 'looks good, ask @coderabbitai review later', '2026-10-28T12:20:00Z'),
  ];
  const r = evaluate(routed(['review:coderabbit'], { eval: { comments, reviews: [] } }));
  assert.equal(r.coderabbitRequests, 2, 'comments 1 and 2 only');
});

test('RS3: coderabbitRoundsOf counts the opening once and each request after it', () => {
  const rounds = rsFn('coderabbitRoundsOf');
  const A = 'a'.repeat(40);
  assert.equal(rounds({ reviews: [], comments: [] }), 0, 'no review and no request');
  assert.equal(rounds({ reviews: [crBotReview(A, '2026-10-28T10:00:00Z')], comments: [] }), 1, 'the automatic opening review');
  assert.equal(
    rounds({ reviews: [crBotReview(A, '2026-10-28T10:05:00Z')], comments: [reqComment(1, '@coderabbitai review', '2026-10-28T10:00:00Z')] }),
    1,
    'a request posted before the first review is the opening, not a second round',
  );
  assert.equal(
    rounds({
      reviews: [crBotReview(A, '2026-10-28T10:00:00Z')],
      comments: [reqComment(1, '@coderabbitai review', '2026-10-28T11:00:00Z'), reqComment(2, '@coderabbitai full review', '2026-10-28T12:00:00Z')],
    }),
    3,
    'an auto opening and 2 requests (their reviews not in yet)',
  );
  assert.equal(
    rounds({ reviews: [], comments: [reqComment(1, '@coderabbitai review', '2026-10-28T11:00:00Z')] }),
    1,
    'a request with no review yet is one bought round',
  );
  assert.equal(
    rounds({ reviews: [], comments: [reqComment(1, '@coderabbitai rate limit', '2026-10-28T11:00:00Z'), reqComment(2, 'review', '2026-10-28T11:01:00Z', CR_BOT)] }),
    0,
    'a rate-limit query and bot comments are not rounds',
  );
});

test('RS4: two CodeRabbit review objects on one commit are one round', () => {
  const rounds = rsFn('coderabbitRoundsOf');
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  assert.equal(rounds({ reviews: [crBotReview(A, '2026-10-28T10:00:00Z'), crBotReview(A, '2026-10-28T10:01:00Z')], comments: [] }), 1);
  assert.equal(rounds({ reviews: [crBotReview(A, '2026-10-28T10:00:00Z'), crBotReview(B, '2026-10-28T11:00:00Z'), crBotReview(B, '2026-10-28T11:02:00Z')], comments: [] }), 2);
  assert.equal(rounds({ reviews: [{ user: { login: 'someone', type: 'User' }, commit_id: A, submitted_at: '2026-10-28T10:00:00Z', body: 'x' }], comments: [] }), 0, 'only the CodeRabbit app counts');
  // A thread reply makes a COMMENTED review with an empty body on the head commit: it buys no round.
  const reply = (commit, at) => ({ user: CR_BOT, commit_id: commit, submitted_at: at, body: '' });
  assert.equal(rounds({ reviews: [crBotReview(A, '2026-10-28T10:00:00Z'), reply(B, '2026-10-28T11:00:00Z')], comments: [] }), 1, 'an empty-body reply on commit B is not a round');
  assert.equal(rounds({ reviews: [reply(A, '2026-10-28T10:00:00Z')], comments: [] }), 0, 'a reply alone is no round');
  assert.equal(
    rounds({ reviews: [reply(A, '2026-10-28T09:00:00Z'), crBotReview(A, '2026-10-28T10:30:00Z')], comments: [reqComment(1, '@coderabbitai review', '2026-10-28T10:00:00Z')] }),
    1,
    'an early reply does not make the first review older than the request',
  );
  // A real round can carry no "Actionable comments posted" line (outside-diff and nitpick findings only): it still counts.
  const C = 'c'.repeat(40);
  const noSentence = (commit, at) => ({ user: CR_BOT, commit_id: commit, submitted_at: at, body: '**Outside diff range comments (2)**\n'.padEnd(8258, 'x') });
  assert.equal(
    rounds({ reviews: [crBotReview(A, '2026-10-28T10:00:00Z'), crBotReview(B, '2026-10-28T11:00:00Z'), noSentence(C, '2026-10-28T12:00:00Z')], comments: [] }),
    3,
    'a long body with no review sentence on commit C is a round',
  );
  const blank = (commit, at) => ({ user: CR_BOT, commit_id: commit, submitted_at: at, body: ' \n\t ' });
  assert.equal(
    rounds({ reviews: [crBotReview(A, '2026-10-28T10:00:00Z'), reply(B, '2026-10-28T11:00:00Z'), blank(C, '2026-10-28T12:00:00Z')], comments: [] }),
    1,
    'an empty and a whitespace-only review on other commits add no round',
  );
});

test('RS5: the JSON result carries isDraft, labels, coderabbitRequests and coderabbitRounds, whatever the labels', () => {
  for (const labels of [[], ['review:none'], ['review:coderabbit'], ['risk:docs']]) {
    const r = evaluate(routed(labels, { eval: { reviews: [crBotReview(HEAD, '2026-10-28T10:00:00Z')], comments: [reqComment(1, '@coderabbitai review', '2026-10-28T11:00:00Z')] } }));
    assert.equal(typeof r.isDraft, 'boolean', labels.join());
    assert.ok(Array.isArray(r.labels), labels.join());
    assert.equal(typeof r.coderabbitRequests, 'number', labels.join());
    assert.equal(typeof r.coderabbitRounds, 'number', labels.join());
    assert.equal(r.coderabbitRounds, 2, `${labels.join()}: an auto opening plus 1 request`);
  }
});

test('RS5b: coderabbitReviews counts finished reviews only: a request with no review (rate limited or skipped) adds none', () => {
  const A = 'a'.repeat(40);
  const r = evaluate(routed(['review:coderabbit'], { eval: { reviews: [crBotReview(A, '2026-10-28T10:00:00Z')], comments: [reqComment(1, '@coderabbitai review', '2026-10-28T11:00:00Z')] } }));
  assert.equal(r.coderabbitRounds, 2, 'the request still counts as a bought round');
  assert.equal(r.coderabbitReviews, 1, 'one review finished');
  const none = evaluate(routed(['review:coderabbit'], { eval: { reviews: [], comments: [reqComment(1, '@coderabbitai review', '2026-10-28T11:00:00Z')] } }));
  assert.equal(none.coderabbitReviews, 0);
  const reply = { user: CR_BOT, commit_id: A, submitted_at: '2026-10-28T10:00:00Z', body: '' };
  assert.equal(evaluate(routed(['review:coderabbit'], { eval: { reviews: [reply], comments: [] } })).coderabbitReviews, 0, 'an empty-body thread reply is no review');
});

test('RS6: DRAFT_REASON is exported and is the reason a draft carries; a draft is still never READY', () => {
  assert.equal(RS.DRAFT_REASON, 'PR is a draft (no bot review on drafts)');
  const draft = evaluate(routed(['review:none'], { draft: true, eval: { comments: [NONE_STATE()] } }));
  assert.ok(draft.reasons.includes(RS.DRAFT_REASON), draft.reasons.join('; '));
  assert.equal(draft.ready, false);
});

// ---------------------------------------------------------------------------------------------
// PR D: READY accepts a CodeRabbit review of an earlier head (the carry), and the missing-review reason text.
// Ways it can fail, one test each:
//   the severity reader calls a Major finding minor (a Major fix then merges unreviewed)   -> SV1
//   it calls a Minor finding major, or reads the word "Major" in prose as a marker           -> SV2, SV4
//   it reads the REVIEW BODY of a round for a marker (the body has none; only inline ones do) -> SV4
//   an outside-diff or nitpick finding in the body is missed                                  -> SV3, RC3
//   the carry is not built (a Minor-only round plus a small push still asks for a new review) -> RC1
//   a Major, Critical or unmarked finding is carried                                          -> RC2, RC3, RC4
//   the 30-line limit is off by one, or counts only additions                                 -> RC5
//   a force-push (diverged) or a behind compare is carried                                    -> RC6
//   a critical, parser or renamed critical file is carried                                    -> RC7
//   an r3 or risk:high PR is carried                                                          -> RC8
//   a router state of another head, or a pending CodeRabbit status, is carried               -> RC9, RC10
//   the carry hides an unresolved thread, or drops the Greptile need of a both PR             -> RC11, RC13
//   a missing or failed input is read as eligible                                             -> RC12
//   a newer CodeRabbit review without the review sentence is skipped for an older one         -> RC15
//   the draft or unrouted reason tells a person to post "@coderabbitai review"                -> RC14
// ---------------------------------------------------------------------------------------------
const fixtureText = (name) => readFileSync(new URL(`./fixtures/coderabbit-severity/${name}`, import.meta.url), 'utf8');
const MAJOR_206 = fixtureText('pr206-inline-major.md');
const MINOR_205 = fixtureText('pr205-inline-minor.md');
const BODY_204 = fixtureText('pr204-body-outside-minor-nitpick-trivial.md');
const BODY_206 = fixtureText('pr206-review-body-no-marker.md');
// No real Critical sample was available; this one has the shape of the real Major header with the word changed.
const CRITICAL = MAJOR_206.replace('</picture> Major**', '</picture> Critical**');
const UNMARKED = '<!-- coderabbit-ai-generated:v1 -->\n\nA finding with no severity header.';
const REAL_CONFIG = JSON.parse(readFileSync(new URL('../../review-router.config.json', import.meta.url), 'utf8'));

const sevFn = () => {
  assert.equal(typeof RS.codeRabbitSeverity, 'function', 'review-status.mjs must export codeRabbitSeverity');
  return RS.codeRabbitSeverity;
};

test('SV1: the real PR #206 inline comment (Major) reads as major', () => {
  assert.equal(sevFn()(MAJOR_206), 'major');
});

test('SV2: the real PR #205 inline comment (Minor) reads as minor', () => {
  assert.equal(sevFn()(MINOR_205), 'minor');
});

test('SV3: the real PR #204 review body (outside-diff Minor, nitpick Trivial) reads as minor; Trivial and Nitpick are minor', () => {
  assert.equal(sevFn()(BODY_204), 'minor');
  assert.equal(sevFn()('<picture></picture> Trivial** and <picture></picture> Nitpick**'), 'minor');
});

test('SV4: a marker is the severity after the icon; prose, a review body with no marker and an empty text are unknown; the highest wins', () => {
  const sev = sevFn();
  assert.equal(sev(BODY_206), 'unknown', 'the #206 review body has no marker (the Major one is inline)');
  assert.equal(sev('This is a Major problem and a Critical one.'), 'unknown', 'prose is not a marker');
  assert.equal(sev(''), 'unknown');
  assert.equal(sev(null), 'unknown');
  assert.equal(sev(CRITICAL), 'critical');
  assert.equal(sev(`${MINOR_205}\n${MAJOR_206}`), 'major', 'the highest marker in a text wins');
  assert.equal(sev(`${MAJOR_206}\n${CRITICAL}`), 'critical');
  assert.equal(sev('**\u{1F7E0} Major**'), 'major', 'the emoji form of the outside-diff blockquote');
  assert.equal(sev('**\u{1F7E1} Minor**'), 'minor');
});

// The scenario of a Minor-only round plus a small fix push. routed() builds a PR the router classed on HEAD.
const CR_OLD_REVIEW = { id: 701, user: CR_BOT, commit_id: OLD, submitted_at: '2026-10-28T10:00:00Z', body: 'Actionable comments posted: 1' };
const compareOf = (lines, over = {}) => ({ status: 'ahead', ahead_by: 1, files: [{ filename: 'scripts/x.mjs', additions: lines, deletions: 0 }], ...over });
const carryOf = (over = {}) => ({
  reviewComments: [{ id: 1, body: MINOR_205 }], compare: compareOf(12), prFiles: [{ filename: 'scripts/x.mjs' }], config: REAL_CONFIG,
  matchGlob: matchGlobFn, ...over,
});
// PR D (2026-10-30): the carry also needs a "CLI fix review: <from>..<head> clean" line in the PR body (RC16 to RC21). Every
// carry test below runs with that line, so each keeps testing its own blocker. `cli: null` leaves the line out.
const CLI_LINE = (from = OLD, head = HEAD, verdict = 'clean') => `CLI fix review: ${from.slice(0, 7)}..${head.slice(0, 7)} ${verdict}`;
const carryEval = ({ labels = ['review:coderabbit', 'risk:normal'], carry = carryOf(), evalOver = {}, cli = CLI_LINE(), ...over } = {}) => {
  const i = routed(labels, { input: NO_GREPTILE, eval: { reviews: [CR_OLD_REVIEW], carry, ...evalOver }, ...over });
  if (cli !== null) i.pull.body = `${i.pull.body}
${cli}
`;
  return evaluate(i);
};
const CARRY_REASON = /no CodeRabbit PR-bot review of the head commit/;

// Lane review-status-severity: an inline comment's severity is its headline mark. The #252 Minor comments quote a "🟠 Major"
// example in their prose, and the old reader (highest mark anywhere) called them major, so the carry failed for 3 Minors.
const MINOR_252_A = fixtureText('pr252-inline-minor-quotes-major-4446534119.md');
const MINOR_252_B = fixtureText('pr252-inline-minor-quotes-major-4446534151.md');
const inlineSevFn = () => {
  assert.equal(typeof RS.inlineCommentSeverity, 'function', 'review-status.mjs must export inlineCommentSeverity');
  return RS.inlineCommentSeverity;
};

test('SV5: the real #252 Minor inline comments that quote a Major example read as minor', () => {
  assert.equal(RS.codeRabbitSeverity(MINOR_252_A), 'major', 'precondition: the body text holds a Major mark outside the headline');
  assert.equal(inlineSevFn()(MINOR_252_A), 'minor');
  assert.equal(inlineSevFn()(MINOR_252_B), 'minor');
});

test('SV6: the headline decides both ways; the real #205 and #206 inline comments keep their severity', () => {
  const sev = inlineSevFn();
  assert.equal(sev(MAJOR_206), 'major');
  assert.equal(sev(MINOR_205), 'minor');
  assert.equal(sev(CRITICAL), 'critical');
  assert.equal(sev(`${MAJOR_206}\nAn example: **<picture></picture> Minor**`), 'major', 'a Minor quoted under a Major headline stays major');
  assert.equal(sev('<!-- coderabbit-ai-generated:v1 -->\n\n**\u{1F7E0} Major** · x'), 'major', 'the emoji headline form');
});

test('SV7: no headline fails closed to the highest mark anywhere, and no mark at all is unknown', () => {
  const sev = inlineSevFn();
  assert.equal(sev(UNMARKED), 'unknown');
  assert.equal(sev(''), 'unknown');
  assert.equal(sev(null), 'unknown');
  assert.equal(sev('<!-- coderabbit-ai-generated:v1 -->\n\nProse first. Then `\u{1F7E0} Major` and **<picture></picture> Minor**'), 'major',
    'a mark that is not on the first content line is not a headline: the highest mark wins');
});

test('RC0: the real #252 round (two Minor inline comments that quote a Major example) is carried: READY, no inline blocker', () => {
  const r = carryEval({ carry: carryOf({ reviewComments: [{ id: 4446534119, body: MINOR_252_A }, { id: 4446534151, body: MINOR_252_B }] }),
    evalOver: { reviews: [{ ...CR_OLD_REVIEW, body: 'Actionable comments posted: 2' }] } });
  assert.deepEqual(r.coderabbitCarryBlockers, []);
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('RC1: a Minor-only round on an earlier head plus a 12-line push is READY, with the carry named', () => {
  const r = carryEval();
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(r.coderabbitReviewedHead, false, 'the head itself was not reviewed');
  assert.deepEqual(r.coderabbitCarried, { from: OLD, deltaLines: 12 });
  assert.equal(r.routedReviewed, true);
  assert.equal(r.routing.unverified, undefined);
});

test('RC1b: every other result carries coderabbitCarried: null (a head review, no CodeRabbit need, no carry)', () => {
  const onHead = carryEval({ evalOver: { reviews: [{ ...CR_OLD_REVIEW, commit_id: HEAD }] } });
  assert.equal(onHead.coderabbitCarried, null);
  assert.equal(onHead.ready, true, onHead.reasons.join('; '));
  assert.equal(evaluate(input()).coderabbitCarried, null, 'Greptile-only PR');
  assert.equal(carryEval({ carry: null }).coderabbitCarried, null);
});

test('RC2: an inline Major is not carried: NOT READY with the missing-review reason', () => {
  const r = carryEval({ carry: carryOf({ reviewComments: [{ id: 1, body: MAJOR_206 }] }) });
  assert.equal(r.ready, false);
  assert.equal(r.coderabbitCarried, null);
  assert.ok(r.reasons.some((x) => CARRY_REASON.test(x)), r.reasons.join('; '));
  assert.equal(r.routedReviewed, false);
});

test('RC3: a Critical inline, or a Major in the outside-diff or nitpick part of the body, is not carried', () => {
  assert.equal(carryEval({ carry: carryOf({ reviewComments: [{ id: 1, body: CRITICAL }] }) }).ready, false);
  const outside = 'Actionable comments posted: 1\n> **Outside diff range comments (1)**\n> <summary><strong><picture></picture> Major</strong> x</summary>';
  const r = carryEval({ evalOver: { reviews: [{ ...CR_OLD_REVIEW, body: outside }] } });
  assert.equal(r.ready, false);
  assert.equal(r.coderabbitCarried, null);
  const nit = 'Actionable comments posted: 1\n<summary><picture></picture> Nitpick comments: 1</summary>\n`5-9`: **<picture></picture> Critical** · x';
  assert.equal(carryEval({ evalOver: { reviews: [{ ...CR_OLD_REVIEW, body: nit }] } }).coderabbitCarried, null);
});

test('RC4: a finding with no marker, or fewer markers than "Actionable comments posted", is not carried (unknown counts as Major)', () => {
  assert.equal(carryEval({ carry: carryOf({ reviewComments: [{ id: 1, body: UNMARKED }] }) }).coderabbitCarried, null);
  const two = { evalOver: { reviews: [{ ...CR_OLD_REVIEW, body: 'Actionable comments posted: 2' }] } };
  assert.equal(carryEval({ ...two, carry: carryOf({ reviewComments: [{ id: 1, body: MINOR_205 }] }) }).coderabbitCarried, null, '1 of 2 comments read');
  assert.equal(carryEval({ ...two, carry: carryOf({ reviewComments: [{ id: 1, body: MINOR_205 }, { id: 2, body: MINOR_205 }] }) }).ready, true, 'both read and marked');
  const outside = { evalOver: { reviews: [{ ...CR_OLD_REVIEW, body: 'Actionable comments posted: 1\n> **Outside diff range comments (1)**\n> a finding with no marker' }] } };
  assert.equal(carryEval(outside).coderabbitCarried, null, 'an outside-diff finding without a marker');
  // N counts inline comments only (live PR 204: N 1, one inline comment, one more finding outside the diff): an outside-diff marker is no inline comment.
  const marked = { evalOver: { reviews: [{ ...CR_OLD_REVIEW, body: 'Actionable comments posted: 1\n> **Outside diff range comments (1)**\n> <summary><strong><picture></picture> Minor</strong> x</summary>' }] } };
  assert.equal(carryEval({ ...marked, carry: carryOf({ reviewComments: [] }) }).coderabbitCarried, null, 'N 1 but no inline comment read');
  const both = carryEval({ ...marked, carry: carryOf() });
  assert.deepEqual(both.coderabbitCarried, { from: OLD, deltaLines: 12 }, 'one inline Minor plus one outside-diff Minor is carried');
  assert.ok(both.reasons.some((x) => /outside-diff finding/.test(x)), 'the outside-diff count still needs its handled list');
});

test('RC5: the carry limit is 30 lines of additions plus deletions: 30 is READY, 31 is not', () => {
  assert.equal(carryEval({ carry: carryOf({ compare: compareOf(30) }) }).ready, true);
  const over = carryEval({ carry: carryOf({ compare: compareOf(31) }) });
  assert.equal(over.ready, false);
  assert.equal(over.coderabbitCarried, null);
  // PR D: only PR files count, so the compare files a and b are PR files here.
  const mixed = (a, d) => carryOf({ prFiles: [{ filename: 'a' }, { filename: 'b' }], compare: compareOf(0, { files: [{ filename: 'a', additions: a, deletions: d }, { filename: 'b', additions: 5, deletions: 5 }] }) });
  assert.deepEqual(carryEval({ carry: mixed(10, 10) }).coderabbitCarried, { from: OLD, deltaLines: 30 }, 'deletions and a second file count');
  assert.equal(carryEval({ carry: mixed(10, 11) }).coderabbitCarried, null);
  assert.equal(carryEval({ carry: carryOf({ prFiles: [{ filename: 'a' }], compare: compareOf(0, { files: [{ filename: 'a', additions: 0, deletions: 30 }] }) }) }).ready, true, 'a deletion-only push of 30');
});

test('RC5b: a file that counts no lines (binary, pure rename) counts as one, and a full compare file list is not trusted', () => {
  const binaries = Array.from({ length: 31 }, (_, i) => ({ filename: `img${i}.png`, additions: 0, deletions: 0 }));
  const binaryFiles = binaries.map((b) => ({ filename: b.filename }));
  assert.equal(carryEval({ carry: carryOf({ prFiles: binaryFiles, compare: compareOf(0, { files: binaries }) }) }).coderabbitCarried, null, '31 binary files are 31 lines');
  const capped = Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}`, additions: 0, deletions: 0 }));
  assert.equal(carryEval({ carry: carryOf({ prFiles: capped.map((c) => ({ filename: c.filename })), compare: compareOf(0, { files: capped }) }) }).coderabbitCarried, null);
  assert.equal(carryEval({ carry: carryOf({ prFiles: [{ filename: 'a' }], compare: compareOf(0, { files: [{ filename: 'a', additions: 'x', deletions: 0 }] }) }) }).coderabbitCarried, null, 'a non-number');
});

test('RC6: a force-push (diverged), a behind compare and any status but ahead are not carried', () => {
  for (const status of ['diverged', 'behind', 'identical', undefined]) {
    const r = carryEval({ carry: carryOf({ compare: compareOf(3, { status }) }) });
    assert.equal(r.ready, false, String(status));
    assert.equal(r.coderabbitCarried, null, String(status));
  }
});

test('RC7: a PR file that matches a critical or parser glob, or the old name of a renamed one, is not carried', () => {
  const only = (prFiles) => carryEval({ carry: carryOf({ prFiles }) });
  assert.equal(only([{ filename: 'scripts/x.mjs' }, { filename: 'scripts/github/land-pr.ps1' }]).coderabbitCarried, null, 'critical');
  assert.equal(only([{ filename: '.claude/hooks/src/package-install-guard.ts' }]).coderabbitCarried, null, 'parser');
  assert.equal(only([{ filename: 'scripts/old-name.ps1', previous_filename: 'scripts/github/land-pr.ps1' }]).coderabbitCarried, null, 'renamed away from a critical file');
  assert.equal(only([{ filename: '.claude/hooks/src/other-guard.ts' }]).coderabbitCarried, null, 'a *-guard.ts glob');
  assert.equal(only([{ filename: 'scripts/x.mjs' }]).ready, true);
});

test('RC8: an r3 class or a risk:high label is not carried', () => {
  const r3 = carryEval({ router: false, evalOver: { comments: [stateComment(HEAD, 'class=r3 head=HEAD')] } });
  assert.equal(r3.coderabbitCarried, null);
  const high = carryEval({ labels: ['review:coderabbit', 'risk:high'] });
  assert.equal(high.coderabbitCarried, null);
  assert.equal(high.ready, false);
});

test('RC9: a router state of another head is not carried (Greptile stays required)', () => {
  const r = carryEval({ router: OLD });
  assert.equal(r.ready, false);
  assert.equal(r.coderabbitCarried, null);
});

test('RC10: a pending CodeRabbit status is not carried; a success or absent status is', () => {
  const status = (state) => ({ context: 'CodeRabbit', state, description: 'x' });
  const pending = carryEval({ input: { ...NO_GREPTILE, statuses: [status('pending')] } });
  assert.equal(pending.coderabbitCarried, null);
  assert.equal(pending.coderabbit, 'pending');
  assert.equal(carryEval({ input: { ...NO_GREPTILE, statuses: [status('success')] } }).ready, true);
});

test('RC11: a carry does not clear an unresolved thread or a failing check', () => {
  const r = carryEval({ input: { ...NO_GREPTILE, threads: [{ isResolved: false }] } });
  assert.equal(r.ready, false);
  assert.deepEqual(r.coderabbitCarried, { from: OLD, deltaLines: 12 });
  assert.ok(r.reasons.some((x) => /review thread\(s\) unresolved/.test(x)), r.reasons.join('; '));
  assert.ok(!r.reasons.some((x) => CARRY_REASON.test(x)), 'the carry removes only the missing-review reason');
  const ci = carryEval({ input: { ...NO_GREPTILE, statuses: [{ context: 'ci', state: 'failure' }] } });
  assert.equal(ci.ready, false);
  assert.ok(ci.reasons.some((x) => /status "ci" is failure/.test(x)));
});

test('RC12: any missing input or failed fetch is not eligible, never an error', () => {
  for (const [name, carry] of [
    ['no carry', null],
    ['no inline comments', carryOf({ reviewComments: null })],
    ['no compare', carryOf({ compare: null })],
    ['no PR files', carryOf({ prFiles: null })],
    ['no config', carryOf({ config: null })],
    ['a config with no checkpoint lists', carryOf({ config: {} })],
    ['no matchGlob', carryOf({ matchGlob: undefined })],
    ['a matchGlob that throws', carryOf({ matchGlob: () => { throw new Error('bad glob'); } })],
  ]) {
    const r = carryEval({ carry });
    assert.equal(r.ready, false, name);
    assert.equal(r.coderabbitCarried, null, name);
    assert.ok(r.reasons.some((x) => CARRY_REASON.test(x)), `${name}: ${r.reasons.join('; ')}`);
  }
  assert.equal(typeof RS.carryBlockers, 'function', 'review-status.mjs must export carryBlockers');
  const direct = RS.carryBlockers({});
  assert.ok(Array.isArray(direct) && direct.length > 0, 'carryBlockers({}) returns reasons and does not throw');
});

test('RC13: the carry does not drop the Greptile need of a pathway=both PR', () => {
  const both = stateComment(HEAD, 'class=infra head=HEAD pathway=both');
  const r = carryEval({ router: false, evalOver: { comments: [both] } });
  assert.equal(r.routing.required.includes('greptile'), true);
  assert.equal(r.ready, false, 'Greptile has not reviewed');
  assert.ok(r.reasons.some((x) => /Greptile/.test(x)), r.reasons.join('; '));
});

test('RC15: when a newer CodeRabbit review has no review sentence, an older Minor-only round is not carried', () => {
  const newer = { id: 702, user: CR_BOT, commit_id: 'd'.repeat(40), submitted_at: '2026-10-28T11:00:00Z', body: 'Outside diff range comments (1) only, no sentence' };
  const r = carryEval({ evalOver: { reviews: [CR_OLD_REVIEW, newer] } });
  assert.equal(r.coderabbitCarried, null);
  assert.equal(r.ready, false);
  const empty = { id: 703, user: CR_BOT, commit_id: HEAD, submitted_at: '2026-10-28T12:00:00Z', body: '' };
  assert.equal(carryEval({ evalOver: { reviews: [CR_OLD_REVIEW, empty] } }).ready, true, 'an empty thread-reply review is no round');
  const person = { id: 704, user: { login: 'Rev4nchist', type: 'User' }, commit_id: HEAD, submitted_at: '2026-10-28T12:00:00Z', body: 'x' };
  assert.equal(carryEval({ evalOver: { reviews: [CR_OLD_REVIEW, person] } }).ready, true, 'a person review is not CodeRabbit');
});

test('RC14: the missing-review reason names /pathway for a draft and the router workflow for an unrouted PR; a routed PR keeps the old text', () => {
  assert.equal(RS.NO_REVIEW_DRAFT_REASON, 'no CodeRabbit PR-bot review of the head commit. Draft: call pr_checkpoint {pr}; do not request a review');
  assert.equal(RS.NO_REVIEW_UNVERIFIED_REASON, 'no CodeRabbit PR-bot review of the head commit; re-run the review-router workflow for this head; do not request a review');
  const noReview = (r) => r.reasons.find((x) => CARRY_REASON.test(x));
  const draft = evaluate(routed(['review:coderabbit'], { input: NO_GREPTILE, draft: true }));
  assert.equal(noReview(draft), RS.NO_REVIEW_DRAFT_REASON);
  const unrouted = evaluate(routed(['review:coderabbit'], { input: NO_GREPTILE, router: false }));
  assert.equal(noReview(unrouted), RS.NO_REVIEW_UNVERIFIED_REASON);
  const routedPr = evaluate(routed(['review:coderabbit'], { input: NO_GREPTILE }));
  assert.equal(noReview(routedPr), 'no CodeRabbit PR-bot review of the head commit (CLI/plugin output does not count). After a push, post "@coderabbitai review" once to start one');
  for (const r of [draft, unrouted]) {
    assert.ok(!r.reasons.some((x) => CARRY_REASON.test(x) && /@coderabbitai review/.test(x)), 'no text asks for a review');
    assert.ok(!r.reasons.some((x) => x.includes('/checkpoint')), '/checkpoint is a built-in of Claude Code');
  }
});

// ---------------------------------------------------------------------------------------------
// PR D follow-up (Dave, 2026-10-30): two more carry conditions. One test per way each can fail:
//   a carry without a CLI review of the fix (the body line is missing)                       -> RC16
//   a line for another from-commit or another head (an old line after a new push)             -> RC17
//   a line that is not "clean" (1 major, 2 critical, incomplete, extra text) is accepted       -> RC18
//   a 6-character prefix, or a full 40-character sha, is read wrongly                          -> RC19
//   a line inside a code fence or an HTML comment (a pasted example) counts                    -> RC20
//   two matching lines, one not clean, pass; a stale line next to a good one blocks            -> RC21
//   the parser is not exported, or reads fields wrongly (cr-fix.mjs prints the same line)      -> RC22
//   an old pasted `incomplete` line blocks after a clean line for the same range; a clean line
//     hides a major or critical line                                                            -> RC21b
//   a merge of main counts toward the 30 lines                                                 -> RC23
//   main's changes inside a PR file stop counting (accepted: they do count)                    -> RC24
//   a compare capped at 300 files hides a PR file, so a small delta is read                    -> RC25
//   a rename from a PR path is not matched, or a missing PR list is read as eligible           -> RC26
// ---------------------------------------------------------------------------------------------
const carried = (r) => r.coderabbitCarried !== null;
const MISSING_LINE = /no CodeRabbit PR-bot review of the head commit/;

test('RC16: a carry needs the CLI fix review line in the PR body; without it the PR is NOT READY with the missing-review reason', () => {
  const r = carryEval({ cli: null });
  assert.equal(r.ready, false);
  assert.equal(r.coderabbitCarried, null);
  assert.ok(r.reasons.some((x) => MISSING_LINE.test(x)), r.reasons.join('; '));
  assert.equal(r.routedReviewed, false);
  assert.equal(carryEval({}).ready, true, 'with the line it is READY');
});

test('RC17: the line must name the carried review commit and the current head', () => {
  const OTHER_SHA = 'c'.repeat(40);
  assert.equal(carried(carryEval({ cli: CLI_LINE(OTHER_SHA, HEAD) })), false, 'from names another commit');
  assert.equal(carried(carryEval({ cli: CLI_LINE(OLD, OTHER_SHA) })), false, 'head names another commit (the line is stale after a push)');
  assert.equal(carried(carryEval({ cli: CLI_LINE(HEAD, OLD) })), false, 'from and head swapped');
  assert.equal(carried(carryEval({ cli: CLI_LINE() })), true);
});

test('RC18: only "clean" carries: 1 major, 2 critical, incomplete, a word after clean, and an unknown word are blocked', () => {
  for (const verdict of ['1 major', '2 critical', 'incomplete', 'clean but one nit', 'cleanish', '0 major', 'major', '']) {
    const r = carryEval({ cli: CLI_LINE(OLD, HEAD, verdict) });
    assert.equal(r.coderabbitCarried, null, `"${verdict}"`);
    assert.equal(r.ready, false, `"${verdict}"`);
    assert.ok(r.reasons.some((x) => MISSING_LINE.test(x)), `"${verdict}"`);
  }
});

// PR D: when only the CLI line blocks the carry, the reason sends the author to cr-fix.mjs and never to a paid PR review.
// It fails if: the missing-line, stale-head or not-clean case still says "@coderabbitai review"            -> RC18b
//              the reason drops the "no CodeRabbit PR-bot review of the head commit" prefix (mod, rule)     -> RC18b
//              another blocker (a Major inline, a big push) also switches to the cr-fix text                -> RC18c
test('RC18b: with only the CLI line missing, stale or not clean, the reason names cr-fix.mjs and does not say @coderabbitai review', () => {
  const OTHER_SHA = 'c'.repeat(40);
  for (const [name, cli] of [['missing line', null], ['stale head', CLI_LINE(OLD, OTHER_SHA)], ['1 major', CLI_LINE(OLD, HEAD, '1 major')]]) {
    const r = carryEval({ cli });
    assert.equal(r.ready, false, name);
    const reason = r.reasons.find((x) => MISSING_LINE.test(x));
    assert.ok(reason, `${name}: ${r.reasons.join('; ')}`);
    assert.ok(reason.startsWith('no CodeRabbit PR-bot review of the head commit'), name);
    assert.match(reason, /cr-fix\.mjs --pr 111\b/, name);
    assert.doesNotMatch(reason, /@coderabbitai review/, name);
  }
});

test('RC18c: when another carry condition also fails, the reason keeps asking for a review', () => {
  const r = carryEval({ cli: null, carry: carryOf({ compare: compareOf(31) }) });
  const reason = r.reasons.find((x) => MISSING_LINE.test(x));
  assert.match(reason, /@coderabbitai review/);
  assert.doesNotMatch(reason, /cr-fix/);
});

test('RC19: the shas are a prefix of 7 or more hex characters or the full 40;6 characters, non-hex and a non-prefix do not match', () => {
  const line = (from, head) => `CLI fix review: ${from}..${head} clean`;
  assert.equal(carried(carryEval({ cli: line(OLD.slice(0, 7), HEAD.slice(0, 7)) })), true, '7 and 7');
  assert.equal(carried(carryEval({ cli: line(OLD, HEAD) })), true, '40 and 40');
  assert.equal(carried(carryEval({ cli: line(OLD.slice(0, 12), HEAD.slice(0, 9)) })), true, '12 and 9');
  assert.equal(carried(carryEval({ cli: line(OLD.slice(0, 6), HEAD.slice(0, 7)) })), false, 'from has 6');
  assert.equal(carried(carryEval({ cli: line(OLD.slice(0, 7), HEAD.slice(0, 6)) })), false, 'head has 6');
  assert.equal(carried(carryEval({ cli: line('zzzzzzz', 'zzzzzzz') })), false, 'not hex');
  assert.equal(carried(carryEval({ cli: line('bbbbbbc', HEAD.slice(0, 7)) })), false, 'a 7-character value that is not a prefix of the review commit');
});

test('RC20: a line inside a code fence or an HTML comment is an example, not a result', () => {
  const fencedLine = `\`\`\`text\n${CLI_LINE()}\n\`\`\``;
  const commented = `<!-- ${CLI_LINE()} -->`;
  const multi = `<!--\n${CLI_LINE()}\n-->`;
  for (const [name, cli] of [['fence', fencedLine], ['comment', commented], ['multi-line comment', multi]]) {
    assert.equal(carried(carryEval({ cli })), false, name);
  }
  assert.equal(carried(carryEval({ cli: `${fencedLine}\n${CLI_LINE()}` })), true, 'a real line after a fence counts');
  assert.equal(carried(carryEval({ cli: `- ${CLI_LINE()}` })), true, 'a list bullet is allowed');
});

test('RC21: every line that names this from and head must be clean; lines for other commits are ignored', () => {
  const bad = CLI_LINE(OLD, HEAD, '1 major');
  assert.equal(carried(carryEval({ cli: `${CLI_LINE()}\n${bad}` })), false, 'a clean line and a major line for the same range');
  assert.equal(carried(carryEval({ cli: `${bad}\n${CLI_LINE()}` })), false, 'the order does not matter');
  const stale = CLI_LINE('c'.repeat(40), 'd'.repeat(40), '1 major');
  assert.equal(carried(carryEval({ cli: `${stale}\n${CLI_LINE()}` })), true, 'a line for an older range is ignored');
});

test('RC21b: a clean line overrides incomplete lines for the same range; it never overrides a major or critical line', () => {
  const inc = CLI_LINE(OLD, HEAD, 'incomplete');
  assert.equal(carried(carryEval({ cli: `${inc}
${CLI_LINE()}` })), true, 'incomplete, then clean');
  assert.equal(carried(carryEval({ cli: `${CLI_LINE()}
${inc}` })), true, 'clean, then incomplete');
  assert.equal(carried(carryEval({ cli: inc })), false, 'incomplete alone still blocks');
  for (const bad of ['1 major', '2 critical']) {
    assert.equal(carried(carryEval({ cli: `${inc}
${CLI_LINE()}
${CLI_LINE(OLD, HEAD, bad)}` })), false, bad);
  }
  const stale = CLI_LINE('c'.repeat(40), 'd'.repeat(40), 'incomplete');
  assert.equal(carried(carryEval({ cli: `${stale}
${inc}
${CLI_LINE()}` })), true, 'other ranges are ignored');
});

test('RC22: parseCliFixReviews is exported and reads from, head and verdict; the template text is no result', () => {
  assert.equal(typeof RS.parseCliFixReviews, 'function', 'review-status.mjs must export parseCliFixReviews');
  const got = RS.parseCliFixReviews('intro\nCLI fix review: ABCDEF1..1234567 2 critical\nCLI fix review: bbbbbbb..aaaaaaa clean\n');
  assert.deepEqual(got, [
    { from: 'abcdef1', head: '1234567', verdict: '2 critical' },
    { from: 'bbbbbbb', head: 'aaaaaaa', verdict: 'clean' },
  ]);
  assert.deepEqual(RS.parseCliFixReviews(null), []);
  assert.deepEqual(RS.parseCliFixReviews('CLI fix review: <from7>..<head7> <clean|N major|N critical|incomplete>'), []);
  assert.ok(Array.isArray(RS.carryBlockers({ head: HEAD })) && RS.carryBlockers({ head: HEAD }).length > 0, 'carryBlockers with no body does not throw');
});

// Change 5: the delta counts only the PR's own files.
const BIG_MAIN_MERGE = { status: 'ahead', ahead_by: 3, files: [
  { filename: 'scripts/x.mjs', additions: 12, deletions: 0 },
  { filename: 'other/main-a.mjs', additions: 300, deletions: 100 },
  { filename: 'other/main-b.mjs', additions: 100, deletions: 0 },
] };

test('RC23: a merge of main that touches 500 lines in files outside the PR does not count; the 12-line PR fix carries', () => {
  const r = carryEval({ carry: carryOf({ compare: BIG_MAIN_MERGE }) });
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.deepEqual(r.coderabbitCarried, { from: OLD, deltaLines: 12 });
});

test('RC24: main changes inside a PR file still count (accepted): a 12-line fix plus 25 lines of main in a PR file is 37 and does not carry', () => {
  // Accepted limit: the compare cannot tell a fix line from a line main changed in the same file, so those lines count.
  const compare = { status: 'ahead', ahead_by: 2, files: [{ filename: 'scripts/x.mjs', additions: 12 + 20, deletions: 5 }] };
  const r = carryEval({ carry: carryOf({ compare }) });
  assert.equal(r.coderabbitCarried, null);
  assert.equal(r.ready, false);
  const edge = { status: 'ahead', ahead_by: 1, files: [{ filename: 'scripts/x.mjs', additions: 30, deletions: 0 }, { filename: 'other/m.mjs', additions: 99, deletions: 99 }] };
  assert.equal(carried(carryEval({ carry: carryOf({ compare: edge }) })), true, '30 in the PR file is the limit; the outside file is ignored');
  const over = { ...edge, files: [{ ...edge.files[0], additions: 31 }, edge.files[1]] };
  assert.equal(carried(carryEval({ carry: carryOf({ compare: over }) })), false, '31 in the PR file is over');
});

test('RC25: a compare that lists 300 files may be cut off, so it never carries, even when none of its files is a PR file', () => {
  const capped = Array.from({ length: 300 }, (_, i) => ({ filename: `other/m${i}.mjs`, additions: 1, deletions: 0 }));
  const r = carryEval({ carry: carryOf({ compare: { status: 'ahead', ahead_by: 9, files: capped } }) });
  assert.equal(r.coderabbitCarried, null);
  assert.equal(r.ready, false);
  const small = Array.from({ length: 299 }, (_, i) => ({ filename: `other/m${i}.mjs`, additions: 1, deletions: 0 }));
  assert.equal(carried(carryEval({ carry: carryOf({ compare: { status: 'ahead', ahead_by: 9, files: small } }) })), true, '299 files is a full list');
});

test('RC26: the PR file list decides, by new or old name; a missing list or a compare file with a bad count never carries', () => {
  const renamed = { status: 'ahead', ahead_by: 1, files: [{ filename: 'scripts/new-x.mjs', previous_filename: 'scripts/x.mjs', additions: 40, deletions: 0 }] };
  assert.equal(carried(carryEval({ carry: carryOf({ compare: renamed }) })), false, 'the PR file scripts/x.mjs was renamed in the push: its 40 lines count');
  assert.equal(carried(carryEval({ carry: carryOf({ prFiles: null, compare: BIG_MAIN_MERGE }) })), false, 'no PR file list');
  const bad = { status: 'ahead', ahead_by: 1, files: [{ filename: 'other/m.mjs', additions: 'x', deletions: 0 }, { filename: 'scripts/x.mjs', additions: 1, deletions: 0 }] };
  assert.equal(carried(carryEval({ carry: carryOf({ compare: bad }) })), false, 'a bad count in a file outside the PR is still unreadable');
  assert.equal(carried(carryEval({ carry: carryOf({ compare: { status: 'ahead', files: [] } }) })), true, 'an empty compare counts 0 lines');
});

// ---------------------------------------------------------------------------------------------
// PR D follow-up C2 (2026-10-30): the carry ignored real CodeRabbit rounds, and its blockers were invisible.
// Ways it can fail, one test each:
//   a clean round that left only the summary comment (live PR 213: 0 review objects) needs a paid review   -> C2a
//   a summary that is not a clean, trusted, reviewed round (notice, findings, edited by a person) is carried  -> C2b
//   a summary-only round is ranked wrongly against a review object (an older clean summary beats a newer Major,
//     or a newer clean summary is ignored behind an older Major review object, or it erases that object's findings) -> C2c
//   an outside-diff-only review (live PR 205 review 5691905341: no "Actionable comments posted") blocks      -> C2d
//   a body with no sentence and nothing to read, or a Major outside-diff finding, is carried                 -> C2e
//   carry blockers stay hidden: not in the result, or an existing reason text changes                        -> C2f
//   carry blockers are not printed in the non-JSON output under the reasons                                  -> C2g
// ---------------------------------------------------------------------------------------------
const BASE_SHA = 'e'.repeat(40);
// Shape of the live coderabbitai[bot] summary comment of PR 213 (the picture and details markup is cut; the marker, the
// "No actionable comments" sentence, the "between <sha> and <sha>" line and the coverage marker are verbatim).
const CR_SUMMARY_ONLY = (covered, { id = 800, at = '2026-10-28T12:00:00Z', sentence = 'No actionable comments were generated in the recent review.' } = {}) => ({
  id, user: CR_BOT, created_at: at, updated_at: at,
  body: `<!-- coderabbit-ai-generated:v1 -->\n\n${SUMMARY_MARKER}\n<!-- review_stack_entry_start -->\n<!-- review_stack_entry_end -->\n<!-- recent_review_start -->\n\n${sentence}\n\n`
    + `Reviewing files that changed from the base of the PR and between ${BASE_SHA} and ${covered}.\n\n`
    + `<!-- final_review_risk_coverage:{"sourceCommitId":"${covered}","coveredCommitId":"${covered}","kind":"reviewed"} -->\n`,
});
const summaryOnly = (summary, over = {}) => carryEval({ evalOver: { reviews: [], comments: [summary], commentEdits: { [summary.id]: [] }, ...over } });

test('C2a: a clean round of an earlier head that left only the summary comment (live PR 213 shape) is a carry source', () => {
  const r = summaryOnly(CR_SUMMARY_ONLY(OLD));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.deepEqual(r.coderabbitCarried, { from: OLD, deltaLines: 12 });
  assert.equal(r.coderabbitReviewedHead, false, 'the head itself was not reviewed');
  assert.deepEqual(r.coderabbitCarryBlockers, []);
});

test('C2b: a summary that is not a trusted clean reviewed round is not a carry source', () => {
  const notReady = (r, why) => { assert.equal(r.coderabbitCarried, null, why); assert.equal(r.ready, false, why); };
  notReady(summaryOnly(CR_SUMMARY_ONLY(OLD, { sentence: 'Actionable comments posted: 2' })), 'a summary that states findings');
  notReady(summaryOnly({ ...CR_SKIPPED_155, id: 800 }), 'a review skipped notice');
  const person = [{ editor: { login: 'Rev4nchist', __typename: 'User' } }];
  notReady(summaryOnly(CR_SUMMARY_ONLY(OLD), { commentEdits: { 800: person } }), 'a summary a person edited');
  notReady(summaryOnly(CR_SUMMARY_ONLY(OLD), { commentEdits: {} }), 'a summary with no edit history');
  const impostor = { ...CR_SUMMARY_ONLY(OLD), user: { login: 'someone', type: 'User' } };
  notReady(summaryOnly(impostor), 'a copy of the marker from a person');
  const noCoverage = CR_SUMMARY_ONLY(OLD);
  noCoverage.body = noCoverage.body.replace(/<!-- final_review_risk_coverage.*-->/, '').replace(/between \w+ and \w+/, 'between nothing');
  notReady(summaryOnly(noCoverage), 'a summary that names no reviewed commit');
});

test('C2c: a summary-only round and a review object rank by time; the same commit goes to the review object', () => {
  const MAJOR_OBJ = { ...CR_OLD_REVIEW, id: 710, commit_id: OLD, submitted_at: '2026-10-28T10:00:00Z', body: 'Actionable comments posted: 1' };
  const major = carryOf({ reviewComments: [{ id: 1, body: MAJOR_206 }] });
  const H2 = 'd'.repeat(40);
  const ev = (summary, cli = CLI_LINE()) => carryEval({ carry: major, cli, evalOver: { reviews: [MAJOR_OBJ], comments: [summary], commentEdits: { 800: [] } } });
  // A clean summary-only round at H2 AFTER a Major review object at OLD: the later clean coverage is the source.
  assert.deepEqual(ev(CR_SUMMARY_ONLY(H2, { at: '2026-10-28T12:00:00Z' }), CLI_LINE(H2)).coderabbitCarried, { from: H2, deltaLines: 12 });
  // The same clean summary BEFORE the Major review object: the Major round is the newest source.
  const older = ev(CR_SUMMARY_ONLY(H2, { at: '2026-10-28T09:00:00Z' }), CLI_LINE(H2));
  assert.equal(older.coderabbitCarried, null);
  assert.equal(older.ready, false);
  // The summary covers the SAME commit as the Major review object: the object has the findings, the summary does not erase them.
  assert.equal(ev(CR_SUMMARY_ONLY(OLD, { at: '2026-10-28T12:00:00Z' })).coderabbitCarried, null);
});

// Shape of the live review 5691905341 on PR 205: the body starts at "Outside diff range comments (2)" and has no "Actionable comments posted".
const outsideOnly = (severity = 'Minor') => '<!-- coderabbit-ai-generated:v1 -->\n\n\n\n> [!CAUTION]\n> Some comments are outside the diff and can’t be posted inline due to GitHub limitations.\n> \n'
  + '> **⚠️ Outside diff range comments (2)**\n> \n'
  + `> <details>\n> <summary><strong><picture><img alt=""></picture> ${severity}</strong> · Reject negated stop clauses at…</summary><blockquote>\n> **\u{1F3AF} Functional Correctness** | **\u{1F7E1} ${severity}** | **⚡ Quick win**\n> </blockquote></details>\n`
  + `> <details>\n> <summary><strong><picture><img alt=""></picture> ${severity}</strong> · Second finding</summary><blockquote>\n> **\u{1F3AF} Functional Correctness** | **\u{1F7E1} ${severity}** | **⚡ Quick win**\n> </blockquote></details>\n`;
const outsideReview = (body) => ({ ...CR_OLD_REVIEW, id: 5691905341, body });

test('C2d: an outside-diff-only review with no review sentence (live PR 205 shape) counts as 0 inline comments and carries when Minor and handled', () => {
  const r = carryEval({ carry: carryOf({ reviewComments: [] }), cli: `${CLI_LINE()}${HANDLED(2)}`, evalOver: { reviews: [outsideReview(outsideOnly('Minor'))] } });
  assert.deepEqual(r.coderabbitCarried, { from: OLD, deltaLines: 12 }, r.reasons.join('; '));
  assert.deepEqual(r.coderabbitCarryBlockers, []);
});

test('C2e: with no review sentence, a Major outside-diff finding, an unreadable body or a Major inline comment is not carried', () => {
  const none = (body, rc = []) => carryEval({ carry: carryOf({ reviewComments: rc }), evalOver: { reviews: [outsideReview(body)] } });
  assert.equal(none(outsideOnly('Major')).coderabbitCarried, null, 'Major in the outside-diff section');
  assert.equal(none('Thanks. I will look at this again later, there is nothing else to report here.').coderabbitCarried, null, 'no sentence, no outside-diff section, no marker: nothing to read');
  assert.equal(none(outsideOnly('Minor'), [{ id: 1, body: MAJOR_206 }]).coderabbitCarried, null, 'a Major inline comment next to it');
  assert.equal(none(outsideOnly('Minor').replace(/Minor/g, 'Plain')).coderabbitCarried, null, 'outside-diff findings with no marker');
});

test('C2h: a notice body that quotes review content is never a carry source (CLI finding on c4bbe41)', () => {
  const notice = `> [!IMPORTANT]\n> ## Review skipped\n> Auto reviews are disabled.\n\n${outsideOnly('Minor')}`;
  const r = carryEval({ carry: carryOf({ reviewComments: [] }), cli: `${CLI_LINE()}${HANDLED(2)}`, evalOver: { reviews: [outsideReview(notice)] } });
  assert.equal(r.coderabbitCarried, null, r.reasons.join('; '));
  assert.ok(r.coderabbitCarryBlockers.some((b) => /notice/.test(b)), r.coderabbitCarryBlockers.join('; '));
});

test('C2f: carry blockers are in the result as strings; a carried PR has none; the missing-review reason text is unchanged', () => {
  const blocked = carryEval({ cli: null });
  assert.ok(Array.isArray(blocked.coderabbitCarryBlockers) && blocked.coderabbitCarryBlockers.length > 0, 'blockers are listed');
  assert.ok(blocked.coderabbitCarryBlockers.every((b) => typeof b === 'string'));
  assert.ok(blocked.coderabbitCarryBlockers.some((b) => /CLI fix review/.test(b)), blocked.coderabbitCarryBlockers.join('; '));
  assert.ok(!blocked.reasons.some((x) => blocked.coderabbitCarryBlockers.includes(x)), 'blockers are a separate field, not extra reasons');
  const major = carryEval({ carry: carryOf({ reviewComments: [{ id: 1, body: MAJOR_206 }] }) });
  assert.deepEqual(major.coderabbitCarryBlockers, ['an inline comment is major']);
  assert.deepEqual(carryEval().coderabbitCarryBlockers, []);
  assert.deepEqual(evaluate(input()).coderabbitCarryBlockers, [], 'a PR that does not need CodeRabbit lists none');
  assert.equal(blocked.reasons.find((x) => CARRY_REASON.test(x)), RS.noReviewCliReason(blocked.pr), 'reason text unchanged');
});

test('C2g: the non-JSON output prints the carry blockers under the reasons (fixture run, no gh call)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rs-c2g-'));
  try {
    const i = routed(['review:coderabbit', 'risk:normal'], { input: NO_GREPTILE, eval: { reviews: [CR_OLD_REVIEW], carry: carryOf({ matchGlob: undefined, reviewComments: [{ id: 1, body: MAJOR_206 }] }) } });
    i.pull.body = `${i.pull.body}\n${CLI_LINE()}\n`;
    const file = path.join(dir, 'in.json');
    writeFileSync(file, JSON.stringify(i));
    const script = fileURLToPath(new URL('./review-status.mjs', import.meta.url));
    const text = spawnSync(process.execPath, [script, '--fixture', file], { encoding: 'utf8' });
    assert.equal(text.status, 1, text.stdout + text.stderr);
    const lines = text.stdout.split('\n');
    const lastReason = Math.max(...lines.map((l, k) => (l.startsWith('  - ') ? k : -1)));
    const at = lines.findIndex((l) => l.includes('an inline comment is major'));
    assert.ok(at > lastReason, `the blocker line comes after the last reason:\n${text.stdout}`);
    const json = spawnSync(process.execPath, [script, '--fixture', file, '--json'], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(json.stdout).coderabbitCarryBlockers, ['an inline comment is major']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------------------------
// Verifier round 2 (2026-10-30), items 2 and 3.
// Ways it can fail, one test each:
//   a CodeRabbit review body that starts at "Outside diff range comments (N)" (no sentence) counts 0   -> OD-A (live PR 205, PR 221)
//   the carry passes and READY never asks for "Outside-diff: handled" for those findings             -> OD-B
//   a coverage marker that is not "reviewed" falls back to the "between <sha> and <sha>" line         -> SC-A, SC-B
// ---------------------------------------------------------------------------------------------
const LIVE_205 = fixtureText('pr205-review-5691905341-outside-only.md');
const LIVE_221 = fixtureText('pr221-review-5712203534-outside-only.md');
// Gate A: a finding is handled by naming its marker id or path:lines (see the ID-* tests), so these tests list ids.
const IDS_221 = ['7d3b6b2ca280bf2e819358f1', 'c439ddfd145622bee5f8924f', '6d5e5570ee3fd23e01e0694a', '8283acfd3d36e050a88fe37e', 'a6fc8f0910b1e26ae51dbcfc'];
const IDS_193 = ['b13798430e444855810d559e', 'a808bb67b4cf1eb535da039d', '8ca84b7835e8f0beaf1cbae0'];
const IDS_205 = ['802a0ad18e4c798ae38fef83', '2159c080314654789693dafb'];
const idList = (...bullets) => `\n\n## Outside-diff: handled\n\n${bullets.map((b) => `- ${b}`).join('\n')}\n`;
const liveReview = (id, commit, body, at = T1) => ({ id, user: CR_BOT, commit_id: commit, submitted_at: at, body });

test('OD-A: outside-diff findings count in a review body with no "Actionable comments posted" sentence (live PR 205 and PR 221 bodies)', () => {
  const count = RS.codeRabbitOutsideDiff;
  assert.ok(!/Actionable comments posted/.test(LIVE_205 + LIVE_221), 'the live bodies hold no review sentence');
  assert.equal(count({ head: HEAD, reviews: [liveReview(5691905341, OLD, LIVE_205)] }), 2);
  assert.equal(count({ head: HEAD, reviews: [liveReview(5712203534, OLD, LIVE_221)] }), 5);
  assert.equal(count({ head: HEAD, reviews: [liveReview(5691905341, OLD, LIVE_205), liveReview(5712203534, HEAD, LIVE_221, T2)] }), 7, 'old and head reviews add up');
  assert.equal(count({ head: HEAD, reviews: [liveReview(5691905341, OLD, LIVE_205), liveReview(5691905341, OLD, LIVE_205)] }), 2, 'the same review id counts once');
  assert.equal(count({ head: HEAD, reviews: [{ ...liveReview(1, OLD, LIVE_205), user: { login: 'someone', type: 'User' } }] }), 0, 'only the CodeRabbit app');
  assert.equal(count({ head: HEAD, reviews: [liveReview(2, OLD, 'Thanks, noted.')] }), 0, 'a reply with no heading');
});

test('OD-B: a carried Minor round whose body lists outside-diff findings with no sentence needs "Outside-diff: handled"', () => {
  const ev = (cli) => carryEval({ carry: carryOf({ reviewComments: [] }), cli, evalOver: { reviews: [outsideReview(LIVE_205)] } });
  const open = ev(CLI_LINE());
  assert.equal(open.coderabbitOutsideDiff, 2);
  assert.equal(open.ready, false, 'the carry alone must not clear the findings');
  const why = open.reasons.find((x) => /outside.diff/i.test(x));
  assert.ok(why.startsWith('CodeRabbit lists 2 outside-diff finding(s) across its reviews of this PR (head aaaaaaa) and the PR body "Outside-diff: handled" list has 0.'), why);
  assert.equal(ev(`${CLI_LINE()}${HANDLED(2)}`).ready, false, 'filler bullets do not handle named findings');
  const done = ev(`${CLI_LINE()}${idList(...IDS_205)}`);
  assert.equal(done.ready, true, done.reasons.join('; '));
  assert.deepEqual(done.coderabbitCarried, { from: OLD, deltaLines: 12 });
});

const coverage = (kind, covered, bodyCovered = covered) => {
  const s = CR_SUMMARY_ONLY(bodyCovered);
  s.body = s.body.replace(/<!-- final_review_risk_coverage.*-->/, `<!-- final_review_risk_coverage:{"sourceCommitId":"${covered}","coveredCommitId":"${covered}","kind":"${kind}"} -->`);
  return s;
};
const roundOf = (summary) => RS.newestCodeRabbitRound({ reviews: [], comments: [summary], commentEdits: { [summary.id]: [] }, head: HEAD });

test('SC-A: a coverage marker whose kind is not "reviewed" gives no covered commit, though a "between" line names one', () => {
  assert.deepEqual(roundOf(coverage('reviewed', OLD)), { id: null, commit_id: OLD, body: '', summaryOnly: true }, 'control: a reviewed marker is a source');
  for (const kind of ['skipped', 'partial', 'Reviewed', '']) assert.equal(roundOf(coverage(kind, OLD)), null, `kind "${kind}"`);
});

test('SC-B: a coverage marker that cannot be read gives no covered commit; the marker wins over the "between" line', () => {
  const broken = CR_SUMMARY_ONLY(OLD);
  broken.body = broken.body.replace(/<!-- final_review_risk_coverage.*-->/, '<!-- final_review_risk_coverage:{"kind":"reviewed","coveredCommitId": -->');
  assert.equal(roundOf(broken), null);
  const other = 'c'.repeat(40);
  assert.equal(roundOf(coverage('reviewed', other, OLD)).commit_id, other, 'the reviewed marker names the commit');
});

// ---------------------------------------------------------------------------------------------
// Verifier round 3 (2026-10-30): coderabbitCarryBlockers says "[] when carried or not tried".
// Ways it can fail:
//   a draft PR never reads the carry inputs, yet lists "inline comments not read", "compare: unread", ... -> CB-A
// ---------------------------------------------------------------------------------------------
test('CB-A: a draft PR with review:coderabbit and an older review never tried the carry, so it lists no carry blockers', () => {
  const r = evaluate(routed(['review:coderabbit', 'risk:normal'], { input: NO_GREPTILE, draft: true, eval: { reviews: [CR_OLD_REVIEW] } }));
  assert.equal(r.coderabbitCarried, null);
  assert.deepEqual(r.coderabbitCarryBlockers, []);
  assert.ok(r.reasons.includes(RS.DRAFT_REASON));
});

// ---------------------------------------------------------------------------------------------
// CodeRabbit CLI review of fix round (2026-10-30), item 1: a head review with no "Actionable comments posted" sentence.
// Ways it can fail:
//   an outside-diff-only review OF THE HEAD (live PR 221 review 5712203534, PR 205 review 5691905341) sets reviewedHead false -> HR-A
//   the same head review no longer asks for the "Outside-diff: handled" list                                                  -> HR-B
//   a notice body (rate limit, Review skipped, Review failed) or an empty body on the head counts as a review                  -> HR-C
//   the head predicate and the carry (reviewBlockers) read different body shapes                                               -> HR-D
// ---------------------------------------------------------------------------------------------
const headOf = (body) => ({ ...CR_OLD_REVIEW, id: 5712203534, commit_id: HEAD, body });

test('HR-A: a CodeRabbit review of the head with an outside-diff section and no review sentence is a head review (live PR 221 and PR 205 bodies)', () => {
  for (const [name, body] of [['PR 221', LIVE_221], ['PR 205', LIVE_205], ['built', outsideOnly('Minor')]]) {
    assert.ok(!/Actionable comments posted/.test(body), `${name} holds no review sentence`);
    assert.equal(codeRabbitHeadReview({ head: HEAD, reviews: [headOf(body)] }).reviewedHead, true, name);
  }
  assert.equal(codeRabbitHeadReview({ head: HEAD, reviews: [{ ...headOf(LIVE_221), commit_id: OLD }] }).reviewedHead, false, 'a review of an older head is not a head review');
  assert.equal(codeRabbitHeadReview({ head: HEAD, reviews: [{ ...headOf(LIVE_221), user: { login: 'someone', type: 'User' } }] }).reviewedHead, false, 'only the CodeRabbit app');
});

test('HR-B: READY with an outside-diff-only review of the head needs the "Outside-diff: handled" list', () => {
  const ev = (cli) => carryEval({ carry: null, cli, evalOver: { reviews: [headOf(LIVE_221)] } });
  const open = ev(null);
  assert.equal(open.coderabbitReviewedHead, true);
  assert.equal(open.coderabbitOutsideDiff, 5);
  assert.equal(open.ready, false);
  assert.ok(open.reasons.some((x) => x.startsWith('CodeRabbit lists 5 outside-diff finding(s) across its reviews of this PR (head aaaaaaa) and the PR body "Outside-diff: handled" list has 0.')), open.reasons.join('; '));
  assert.ok(!open.reasons.some((x) => CARRY_REASON.test(x)), 'no "no review of the head" reason');
  const done = ev(idList(...IDS_221));
  assert.equal(done.ready, true, done.reasons.join('; '));
});

test('HR-C: a notice body or an empty body on the head is not a review', () => {
  const notices = [
    '> ## Rate limit exceeded\n> Please wait 12 minutes before requesting another review.',
    '> ## Review skipped\n> Draft detected.',
    '> ## Review failed\n> The review failed.',
    '',
    '   \n',
  ];
  for (const body of notices) assert.equal(codeRabbitHeadReview({ head: HEAD, reviews: [headOf(body)] }).reviewedHead, false, JSON.stringify(body));
  // A notice that also quotes an outside-diff heading is still a notice.
  assert.equal(codeRabbitHeadReview({ head: HEAD, reviews: [headOf(`> ## Review failed\n${outsideOnly('Minor')}`)] }).reviewedHead, false);
});

test('HR-D: the head predicate and the carry read the same body shape', () => {
  const shapes = [LIVE_221, LIVE_205, outsideOnly('Minor'), 'Actionable comments posted: 0', 'Thanks. I will look at this again later, there is nothing else to report here.', ''];
  for (const body of shapes) {
    const head = codeRabbitHeadReview({ head: HEAD, reviews: [headOf(body)] }).reviewedHead;
    const carryReadable = !RS.carryBlockers({ head: HEAD, newest: { ...CR_OLD_REVIEW, body }, reviewComments: [] }).includes('the newest CodeRabbit review has no review sentence');
    assert.equal(head, carryReadable, JSON.stringify(body.slice(0, 40)));
  }
});

// ---------------------------------------------------------------------------------------------
// CodeRabbit CLI review of fix round (2026-10-30), item 2: review-status.mjs and cr-fix.mjs read the issue comments through ONE reader.
// Ways it can fail:
//   the reader stops at 100 comments or throws when there is a second page                                  -> RI-A
//   the REST comments of every page are not paired with the GraphQL nodes of every page                      -> RI-A
//   a page error is swallowed                                                                                -> RI-B
// ---------------------------------------------------------------------------------------------
const ghPages = (pages, { failOn = null } = {}) => {
  const seen = [];
  const rest = pages.flat().map((n) => ({ id: n.databaseId, user: { login: 'coderabbitai[bot]', type: 'Bot' }, body: 'rest body', updated_at: 'r' }));
  const gh = (args) => {
    if (!args.includes('graphql')) return [rest];
    const cursor = args.find((a) => /^c=/.test(a))?.slice(2) ?? null;
    seen.push(cursor);
    if (cursor !== null && cursor === failOn) throw new Error('HTTP 502 page 2');
    const at = cursor === null ? 0 : Number(cursor.slice(1));
    return { data: { repository: { pullRequest: { comments: { pageInfo: { hasNextPage: at < pages.length - 1, endCursor: `C${at + 1}` }, nodes: pages[at] } } } } };
  };
  return { gh, seen };
};
const gqlComment = (id, body) => ({ databaseId: id, body, author: { login: 'coderabbitai', __typename: 'Bot' }, lastEditedAt: null, updatedAt: 'g', userContentEdits: { nodes: [{ editor: { login: 'coderabbitai', __typename: 'Bot' }, editedAt: 'e' + id }] } });

test('RI-A: readIssueComments follows every GraphQL page and merges the edit history of each comment', () => {
  const { gh, seen } = ghPages([[gqlComment(1, 'one'), gqlComment(2, 'two')], [gqlComment(3, 'three')], [gqlComment(4, 'four')]]);
  const { comments, commentEdits } = RS.readIssueComments(gh, 'o', 'r', 7);
  assert.deepEqual(seen, [null, 'C1', 'C2']);
  assert.deepEqual(comments.map((c) => [c.id, c.body]), [[1, 'one'], [2, 'two'], [3, 'three'], [4, 'four']], 'the GraphQL body wins on every page');
  assert.deepEqual(Object.keys(commentEdits).sort(), ['1', '2', '3', '4']);
  assert.equal(commentEdits[4][0].editedAt, 'e4');
});

test('RI-B: readIssueComments throws when a later page fails', () => {
  const { gh } = ghPages([[gqlComment(1, 'one')], [gqlComment(2, 'two')]], { failOn: 'C1' });
  assert.throws(() => RS.readIssueComments(gh, 'o', 'r', 7), /HTTP 502 page 2/);
});

// ---------------------------------------------------------------------------------------------
// Gate A, finding identity (2026-10-30). PRs #178, #180, #191 and #193 merged with unread outside-diff findings
// because READY counted bullets, not findings. Each CodeRabbit finding carries `<!-- cr-comment:v1:HEX -->`; the
// heading block names its `path:lines`. A finding is handled only when a bullet names its id or its path and lines.
// Ways it can fail, one test each:
//   ID-A  filler bullets ("finding 1: fixed") still pass                                         (live PR 221, 5 findings)
//   ID-B  a bullet that names the marker id (bare hex or "cr-comment:v1:HEX") does not pass
//   ID-C  a bullet with the exact path and line or range does not pass; a wrong line or a bare path does
//   ID-D  one of three unnamed passes, or the reason does not name it; the pinned reason prefix changes
//   ID-E  a body with a heading and no markers does not fall back to the count rule; a partial parse is trusted
//   ID-F  the same finding in two reviews counts twice; nitpick or other-section markers count as findings
//   ID-G  the #193 shape (findings in an older round, later clean summary) stops requiring them
// ---------------------------------------------------------------------------------------------
const F193 = fixtureText('pr193-review-5683574334-outside-three.md');
const F178 = fixtureText('pr178-review-5667057662-outside-one.md');
const reasonOf = (r) => r.reasons.find((x) => /outside.diff/i.test(x));
const odLive = (body, id = 1, commit = HEAD, at = T1) => ({ id, user: CR_BOT, commit_id: commit, submitted_at: at, body });

test('ID-A: filler bullets do not handle live PR 221 findings', () => {
  const r = odEval([odLive(LIVE_221)], HANDLED(5));
  assert.equal(r.coderabbitOutsideDiff, 5, 'the count stays visible');
  assert.equal(r.ready, false, 'five filler bullets must not clear five named findings');
  assert.ok(IDS_221.every((id) => reasonOf(r).includes(id)), reasonOf(r));
});

test('ID-B: bullets naming each marker id handle the findings (bare hex or cr-comment:v1:HEX; an HTML comment is invisible, so it is stripped)', () => {
  const bare = odEval([odLive(LIVE_221)], idList(...IDS_221.map((id) => `${id}: fixed in abc1234`)));
  assert.equal(bare.ready, true, bare.reasons.join('; '));
  const full = odEval([odLive(LIVE_221)], idList(...IDS_221.map((id) => `cr-comment:v1:${id} dismissed, not a bug`)));
  assert.equal(full.ready, true, full.reasons.join('; '));
  const nested = odEval([odLive(F193)], `\n\n## Outside-diff: handled\n\n- round one\n  - ${IDS_193.join('\n  - ')}\n`);
  assert.equal(nested.ready, true, 'ids in indented detail lines of one entry count');
});

test('ID-C: a bullet with the exact path and line (range) handles the finding; a bare path or another line does not', () => {
  const P = '.claude/rules-ondemand/pr-review-loop.md';
  const ok = odEval([odLive(LIVE_221)], idList(`\`${P}:337-340\` fixed`, `${P}:166-168 fixed`, `${P} lines 159-162 fixed`, `${P}#L342-343 fixed`, `${P}:331 fixed`));
  assert.equal(ok.ready, true, ok.reasons.join('; '));
  const bad = odEval([odLive(F178)], idList('opc/scripts/setup/docker_setup.py fixed', 'opc/scripts/setup/docker_setup.py:191 fixed', 'docker_setup.py:191-192 fixed', 'opc/scripts/setup/docker_setup.py:1191-1192 fixed'));
  assert.equal(bad.ready, false, 'bare path, one line of a range, a basename and a longer number are not exact');
});

test('ID-D: one of three findings unnamed fails, the reason names its id and place, and the pinned prefix holds', () => {
  const r = odEval([odLive(F193)], idList(`${IDS_193[0]}: fixed`, `${IDS_193[1]}: fixed`, 'filler: nothing to see'));
  assert.equal(r.ready, false);
  const why = reasonOf(r);
  assert.ok(why.startsWith('CodeRabbit lists 3 outside-diff finding(s) across its reviews of this PR (head aaaaaaa) and the PR body "Outside-diff: handled" list has 3.'), why);
  assert.ok(why.includes(IDS_193[2]), 'names the missing marker id');
  assert.ok(why.includes('.claude/hooks/src/pre-pr-gate.ts:90-94'), 'names the missing place');
  assert.ok(!why.includes(IDS_193[0]) && !why.includes(IDS_193[1]), 'does not name the handled ones');
});

test('ID-E: a heading with no markers falls back to the count rule; a partial parse needs spare bullets for the rest', () => {
  const noMarkers = odReview(HEAD, 3, T1);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [noMarkers] }), { findings: [], unidentified: 3 });
  assert.equal(odEval([noMarkers], HANDLED(3)).ready, true, 'today rule: 3 bullets cover 3');
  assert.equal(odEval([noMarkers], HANDLED(2)).ready, false);
  const partial = odLive(F193.replace(/^> <!-- cr-comment:v1:8ca84b7835e8f0beaf1cbae0 -->\r?\n/m, ''));
  const part = RS.codeRabbitOutsideFindings({ reviews: [partial] });
  assert.deepEqual([part.findings.length, part.unidentified], [2, 1]);
  assert.equal(odEval([partial], idList(IDS_193[0], IDS_193[1])).ready, false, 'the heading says 3: one finding has no id, needs a spare bullet');
  assert.equal(odEval([partial], idList(IDS_193[0], IDS_193[1], 'the third, fixed')).ready, true);
});

test('ID-F: findings are read from the outside-diff section only, and one finding in two reviews counts once', () => {
  const { findings } = RS.codeRabbitOutsideFindings({ reviews: [odLive(LIVE_221)] });
  assert.deepEqual(findings.map((f) => f.id), IDS_221, 'the two later markers sit outside the section');
  assert.deepEqual(findings.map((f) => f.location)[4], '.claude/rules-ondemand/pr-review-loop.md:331');
  const twice = [odLive(LIVE_221, 1, OLD, T1), odLive(LIVE_221, 2, HEAD, T2)];
  assert.equal(codeRabbitOutsideDiff({ head: HEAD, reviews: twice }), 5, 'two review ids, same markers');
  assert.equal(odEval(twice, idList(...IDS_221)).ready, true);
  assert.equal(codeRabbitOutsideDiff({ head: HEAD, reviews: [odLive(LIVE_221, 1), odLive(F193, 2)] }), 8, 'different findings add up');
});

test('ID-G: findings in an older round stay required after a later clean review of the head (the #193 shape)', () => {
  const clean = odReview(HEAD, null, T2, { id: 3 });
  const reviews = [odLive(F193, 1, OLD, T1), clean];
  const r = odEval(reviews, HANDLED(3));
  assert.equal(r.ready, false, 'filler does not pass');
  assert.ok(IDS_193.every((id) => reasonOf(r).includes(id)), reasonOf(r));
  assert.equal(odEval(reviews, idList(...IDS_193)).ready, true);
});

test('isCodeRabbitUser: only the CodeRabbit app bot counts (cr-paid and land-recheck share it)', () => {
  assert.equal(RS.isCodeRabbitUser({ login: 'coderabbitai[bot]', type: 'Bot' }), true);
  for (const u of [{ login: 'coderabbitai[bot]', type: 'User' }, { login: 'greptile-apps[bot]', type: 'Bot' }, null, undefined]) assert.equal(RS.isCodeRabbitUser(u), false);
});

// ID-H: the marker id is exactly 24 hex and a bullet names it as a whole token (review of 2026-10-30, item 3).
//   a marker of another length is read as an id, and a bullet with a short hex string "names" it     -> ID-H1
//   a 24-hex id inside a longer hex run is taken as naming the finding                                -> ID-H2
test('ID-H1: a marker whose id is not 24 hex is no id (the count fallback applies), so a bullet "a1" names nothing', () => {
  const short = F193.replace(/cr-comment:v1:[0-9a-f]{24}/g, 'cr-comment:v1:a1');
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(short)] }), { findings: [], unidentified: 3 });
  const long = F193.replace(/cr-comment:v1:([0-9a-f]{24})/g, 'cr-comment:v1:$1ab');
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(long)] }), { findings: [], unidentified: 3 });
  assert.equal(odEval([odLive(short)], idList('a1')).ready, false, 'one bullet does not cover three unidentified findings');
});

test('ID-H2: an id inside a longer hex string is not named; the exact id, alone or in text, is', () => {
  const embedded = IDS_193.map((id) => `0${id}`);
  assert.equal(odEval([odLive(F193)], idList(...embedded)).ready, false, 'a longer hex run before the id');
  const trailing = IDS_193.map((id) => `${id}ff`);
  assert.equal(odEval([odLive(F193)], idList(...trailing)).ready, false, 'a longer hex run after the id');
  assert.equal(odEval([odLive(F193)], idList(...IDS_193.map((id) => `see (${id}), fixed`))).ready, true);
});

// ---------------------------------------------------------------------------------------------
// Lane review-status-bugs (2026-10-31). Two bugs, replayed from real PRs under fixtures/replay/ (capture.mjs, read-only gh).
// Ways it can fail, one test each:
//   BUG 1: a "Review skipped" notice on the head returned before the carry ran, so a Minor-only review never carried
//     a skipped head with a valid carry (synthetic)                                              -> RB1
//     the real PR #230 and #231 heads, through the CLI --fixture path (wantsCarry too)           -> RB2, RB3
//     the carry fails (a Major inline, no CLI line): the notice still blocks, with its reason    -> RB4, RB5
//     the real PR #230 body as pasted (prose after "clean"): the carry is tried and says why     -> RB6
//     a "Review failed" or rate-limit notice must not carry                                       -> RB7
//   BUG 2: CodeRabbit rounds were ordered by the summary comment's updated_at, which moves on every edit
//     a clean summary of an older commit, edited after a newer review object (synthetic)         -> RB8
//     a clean summary of a newer commit, edited before an older review object (synthetic)        -> RB9
//     two review objects, the older commit's delivered last (real PR #225 commits, real reviews) -> RB10
//     a commit missing from the list, or one commit twice, falls back to the stamp                -> RB11
// ---------------------------------------------------------------------------------------------
const replayPath = (n) => new URL(`./fixtures/replay/pr${n}.json`, import.meta.url);
const replay = (n) => JSON.parse(readFileSync(replayPath(n), 'utf8'));
// The replay fixtures predate the jobs hooks, agentic-os and coordination-db. Add each required job the fixture lacks, green, started
// with the fixture's own ratchets run, so READY can still ask for all 8. The JSON files stay as captured.
const withCiJobs = (f) => {
  const have = new Set(f.checkRuns.map((c) => c.name));
  const at = f.checkRuns.find((c) => c.name === 'ratchets')?.started_at ?? f.headCommittedAt;
  const added = CI_GREEN.filter((j) => !have.has(j.name)).map((j, k) => ({ ...j, id: 900000000000 + k, started_at: at }));
  // The fixtures hold proofGate false (their old PR bodies have no proof block), so their floor comes in as a contract: the same 8 jobs.
  return { ...f, appContract: { contract: { ...APP_ENTRY, required_checks: CI_JOBS }, problem: null }, checkRuns: [...f.checkRuns, ...added] };
};
// The merged PR as it stood while open: only the PR state changes, so the reasons left are the review reasons.
const asOpen = (f) => ({ ...f, pull: { ...f.pull, state: 'open', merged: false, draft: false, mergeable_state: 'clean' } });
// cr-fix.mjs prints a bare `CLI fix review: <from>..<head> clean` (CF17); the live bodies of #230 and #231 have prose after "clean".
const bareCliLine = (f) => ({ ...f, pull: { ...f.pull, body: f.pull.body.replace(/(CLI fix review: \S+ clean)[^\n]*/g, '$1') } });
/** The real CLI path (--fixture runs evaluateWithCarry, so the wantsCarry gate counts). The fixture carries no matchGlob; the script imports it. */
function cliResult(inputs) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rs-rb-'));
  try {
    const file = path.join(dir, 'in.json');
    writeFileSync(file, JSON.stringify(inputs));
    const script = fileURLToPath(new URL('./review-status.mjs', import.meta.url));
    const out = spawnSync(process.execPath, [script, '--fixture', file, '--json'], { encoding: 'utf8' });
    return JSON.parse(out.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const SKIP_REASON = /CodeRabbit skipped the review of the head/;
// A CodeRabbit notice comment for HEAD (it names the head in a Commit link, as the live notices do), dated after the head commit.
const rbNotice = (heading, id = 11) => ({
  id, user: CR_BOT, created_at: '2026-10-26T01:00:00Z', updated_at: '2026-10-26T01:00:00Z',
  body: `${SUMMARY_MARKER}\n> ## ${heading}\n> Auto reviews are disabled.\n> - **Commit**: [${HEAD.slice(0, 7)}](<https://github.com/o/r/commit/${HEAD}>)\n`,
});
const withNotice = (heading, over = {}) => carryEval({ evalOver: { comments: [rbNotice(heading)], headCommittedAt: HEAD_DATE, ...over.eval }, ...over.carry });

test('RB1: a skipped head with a Minor-only review, a small push and a clean CLI line carries and is READY', () => {
  const r = withNotice('Review skipped');
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.deepEqual(r.coderabbitCarried, { from: OLD, deltaLines: 12 });
  assert.equal(r.coderabbitLimited, false, 'a carried review is not a missing one');
  assert.ok(!r.reasons.some((x) => SKIP_REASON.test(x)), r.reasons.join('; '));
});

for (const n of [230, 231]) {
  test(`RB${n === 230 ? 2 : 3}: the real PR #${n} head (CodeRabbit skipped it) carries the Minor-only review through the CLI path`, () => {
    const f = withCiJobs(bareCliLine(asOpen(replay(n))));
    const r = cliResult(f);
    assert.equal(r.coderabbitCarryBlockers.length, 0, r.coderabbitCarryBlockers.join('; '));
    assert.equal(r.coderabbitCarried?.from, f.reviews.find((x) => x.user.login === 'coderabbitai[bot]').commit_id);
    assert.ok(!r.reasons.some((x) => SKIP_REASON.test(x)), r.reasons.join('; '));
    assert.equal(r.ready, true, r.reasons.join('; '));
  });
}

test('RB4: a skipped head whose carry fails (a Major inline comment) stays NOT READY with the skip reason', () => {
  const r = withNotice('Review skipped', { carry: { carry: carryOf({ reviewComments: [{ id: 1, body: MAJOR_206 }] }) } });
  assert.equal(r.ready, false);
  assert.equal(r.coderabbitCarried, null);
  assert.equal(r.coderabbitLimited, true);
  assert.ok(r.reasons.some((x) => SKIP_REASON.test(x)), r.reasons.join('; '));
  assert.deepEqual(r.coderabbitCarryBlockers, ['an inline comment is major'], 'the carry was tried and says why it failed');
});

test('RB5: a skipped head with no CLI fix review line stays NOT READY with the skip reason, and names the missing line', () => {
  const r = withNotice('Review skipped', { carry: { cli: null } });
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => SKIP_REASON.test(x)), r.reasons.join('; '));
  assert.ok(r.coderabbitCarryBlockers.some((b) => /CLI fix review/.test(b)), r.coderabbitCarryBlockers.join('; '));
});

test('RB6: the real PR #230 body as pasted (prose after "clean") does not carry; the blocker names the CLI line, the skip reason stays', () => {
  const r = cliResult(asOpen(replay(230)));
  assert.equal(r.ready, false);
  assert.equal(r.coderabbitCarried, null);
  assert.ok(r.reasons.some((x) => SKIP_REASON.test(x)), r.reasons.join('; '));
  assert.ok(r.coderabbitCarryBlockers.some((b) => /CLI fix review of a57453f\.\.e37bed8/.test(b)), r.coderabbitCarryBlockers.join('; '));
});

test('RB7: a "Review failed" notice and a rate-limit notice never carry, whatever the earlier review says', () => {
  const failed = withNotice('Review failed');
  assert.equal(failed.ready, false);
  assert.equal(failed.coderabbitCarried, null);
  assert.ok(failed.reasons.some((x) => /review failed on the head/.test(x)), failed.reasons.join('; '));
  const limited = withNotice('Rate limit exceeded');
  assert.equal(limited.ready, false);
  assert.equal(limited.coderabbitCarried, null);
  assert.ok(limited.reasons.some((x) => /CodeRabbit rate limited/.test(x)), limited.reasons.join('; '));
});

// Bug 2. Commit order: X is the oldest commit, OLD the next, HEAD the newest. The PR commit list is oldest first.
const X_COMMIT = 'd'.repeat(40);
const ORDER = [X_COMMIT, OLD, HEAD].map((sha) => ({ sha }));
const rbRoundOf = (over = {}) => RS.newestCodeRabbitRound({ head: HEAD, ...over });

test('RB8: a clean summary of an OLDER commit, edited after a newer review object, does not become the newest round', () => {
  const summary = CR_SUMMARY_ONLY(X_COMMIT, { at: '2026-10-29T12:00:00Z' }); // edited after the review below
  const reviews = [{ ...CR_OLD_REVIEW, submitted_at: '2026-10-28T10:00:00Z' }]; // OLD is the newer commit
  const input = { reviews, comments: [summary], commentEdits: { 800: [] } };
  assert.equal(rbRoundOf({ ...input, commits: ORDER }).commit_id, OLD, 'the review of the newer commit wins');
  assert.equal(rbRoundOf({ ...input, commits: ORDER }).summaryOnly, undefined);
  const r = carryEval({ evalOver: { reviews, comments: [summary], commentEdits: { 800: [] }, commits: ORDER } });
  assert.deepEqual(r.coderabbitCarried, { from: OLD, deltaLines: 12 }, r.reasons.join('; '));
});

test('RB9: a clean summary of a NEWER commit, edited before an older review object, is the newest round', () => {
  const summary = CR_SUMMARY_ONLY(OLD, { at: '2026-10-27T12:00:00Z' }); // edited before the review below
  const reviews = [{ ...CR_OLD_REVIEW, commit_id: X_COMMIT, submitted_at: '2026-10-28T10:00:00Z' }]; // X is the older commit, delivered last
  const newest = rbRoundOf({ reviews, comments: [summary], commentEdits: { 800: [] }, commits: ORDER });
  assert.equal(newest.commit_id, OLD);
  assert.equal(newest.summaryOnly, true);
});

test('RB10: two review objects, the older commit delivered last: the review of the newer commit is the newest (real PR #225 commits and reviews)', () => {
  const f = replay(225);
  const bots = f.reviews.filter((x) => x.user.login === 'coderabbitai[bot]' && x.body.trim() !== '');
  assert.equal(bots.length, 3, 'PR #225 has three CodeRabbit rounds');
  const newestCommit = bots[bots.length - 1].commit_id;
  // Deliver the review of the newest commit FIRST: only the commit order can still name it.
  const late = bots.map((x, k) => ({ ...x, submitted_at: `2026-10-30T1${bots.length - k}:00:00Z` }));
  assert.equal(RS.newestCodeRabbitReview(late).commit_id, bots[0].commit_id, 'by stamp alone the oldest commit looks newest');
  assert.equal(RS.newestCodeRabbitReview(late, f.commits).commit_id, newestCommit, 'by commit order the newest commit wins');
});

test('RB11: a commit missing from the list falls back to the stamp, and one commit twice is ordered by its stamp', () => {
  const a = { ...CR_OLD_REVIEW, id: 1, commit_id: OLD, submitted_at: '2026-10-28T10:00:00Z' };
  const b = { ...CR_OLD_REVIEW, id: 2, commit_id: X_COMMIT, submitted_at: '2026-10-28T11:00:00Z' };
  assert.equal(RS.newestCodeRabbitReview([a, b], []).id, 2, 'no list: the later stamp');
  assert.equal(RS.newestCodeRabbitReview([a, b], [{ sha: OLD }]).id, 2, 'one commit unknown: the later stamp');
  assert.equal(RS.newestCodeRabbitReview([b, a]).id, 2, 'no list given: the later stamp');
  const twice = [{ ...a, id: 3, submitted_at: '2026-10-28T12:00:00Z' }, a];
  assert.equal(RS.newestCodeRabbitReview(twice, ORDER).id, 3, 'same commit: the later stamp breaks the tie');
});

// Fix round (review of the round-order commit). Findings 1 to 4.
test('RB12: the newest round does not depend on the input order when some round commits are missing from the commit list', () => {
  // After a force-push: A is on a commit the list lost. B (listed, newer commit) is stamped first, C (listed, older commit) last, A between.
  // Pairs: A beats B and C beats A by stamp, B beats C by rank: a cycle, so a pairwise reduce answers by input order.
  const mk = (id, commit_id, submitted_at) => ({ ...CR_OLD_REVIEW, id, commit_id, submitted_at });
  const A = mk(1, 'e'.repeat(40), '2026-10-28T12:00:00Z');
  const B = mk(2, OLD, '2026-10-28T11:00:00Z');
  const C = mk(3, X_COMMIT, '2026-10-28T13:00:00Z');
  const list = [X_COMMIT, OLD, HEAD].map((sha) => ({ sha }));
  const orders = [[A, B, C], [A, C, B], [B, A, C], [B, C, A], [C, A, B], [C, B, A]];
  const picked = orders.map((o) => RS.newestCodeRabbitReview(o, list).id);
  assert.deepEqual([...new Set(picked)], [picked[0]], `one answer for all six orders, got ${picked.join(',')}`);
});

test('RB13: readPrCommits returns [] above 100 commits, the same cut as review-status, so every script ranks rounds the same way', () => {
  const shas = (n) => Array.from({ length: n }, (_, i) => ({ sha: i.toString(16).padStart(40, '0') }));
  const page = (n) => [shas(n)];
  assert.equal(RS.readPrCommits(() => page(100), 'o', 'r', 1).length, 100, '100 commits are read');
  assert.deepEqual(RS.readPrCommits(() => [shas(100), shas(20)], 'o', 'r', 1), [], '120 commits: unknown order, the stamp decides');
});

test('RB14: a skipped head where only the CLI fix review line is missing also names cr-fix.mjs, and keeps the skip reason', () => {
  const r = withNotice('Review skipped', { carry: { cli: null } });
  assert.ok(r.reasons.some((x) => SKIP_REASON.test(x)), r.reasons.join('; '));
  assert.ok(r.reasons.some((x) => x.startsWith('no CodeRabbit PR-bot review of the head commit; the earlier review carries once') && /cr-fix\.mjs --pr/.test(x)), r.reasons.join('; '));
  // Another blocker as well (a Major inline): the hint would send the author to the wrong step, so it stays out.
  const two = withNotice('Review skipped', { carry: { cli: null, carry: carryOf({ reviewComments: [{ id: 1, body: MAJOR_206 }] }) } });
  assert.ok(!two.reasons.some((x) => /cr-fix\.mjs --pr/.test(x)), two.reasons.join('; '));
});

test('RB15: a "Review failed" head pays for no carry read; a skipped head still does', async () => {
  let reads = 0;
  const reader = () => { reads += 1; return null; };
  const inputsFor = (heading) => routed(['review:coderabbit', 'risk:normal'], { input: NO_GREPTILE, eval: { reviews: [CR_OLD_REVIEW], comments: [rbNotice(heading)], headCommittedAt: HEAD_DATE } });
  const failed = await RS.evaluateWithCarry(inputsFor('Review failed'), reader);
  assert.equal(failed.coderabbitNotice, 'failed');
  assert.equal(reads, 0, 'a failed head never carries, so no read');
  const skipped = await RS.evaluateWithCarry(inputsFor('Review skipped'), reader);
  assert.equal(skipped.coderabbitNotice, 'skipped');
  assert.equal(reads, 1, 'a skipped head reads the carry once');
});

// ---------------------------------------------------------------------------------------------
// READY follow-up (2026-11-02), Step C1 of the review matrix. Live PR 242, CodeRabbit round 2 (review 5729735980):
// a Major sat in the review BODY under "## Follow-up Comments" (an "Outside diff" badge, no heading "Outside diff range
// comments (N)", the marker outside a `>` quote, no review thread) and READY said READY.
// Ways it can fail, one test each:
//   the collector reads only the "Outside diff range comments (N)" heading, so the section has no findings -> FU-A
//   the finding is found but READY does not block on it, or the reason does not name it                       -> FU-B
//   a bullet naming the finding by id or path:lines does not clear it, or a filler bullet does               -> FU-C
//   a marker after the section (Review info, details) is counted as a finding                                 -> FU-D
// ---------------------------------------------------------------------------------------------
const FU_242 = fixtureText('pr242-review-5729735980-follow-up-major.md');
const FU_ID = 'ac8b9e0203da201875cdf141';
const FU_PLACE = 'scripts/github/pre-pr.mjs:405-423';

test('FU-A: the Follow-up Comments section of live PR 242 round 2 yields its finding once, with the id and the place', () => {
  assert.ok(!/Actionable comments posted|Outside diff range comments/.test(FU_242), 'the live body holds neither the sentence nor the old heading');
  const one = RS.codeRabbitOutsideFindings({ reviews: [odLive(FU_242, 5729735980, HEAD)] });
  assert.deepEqual(one, { findings: [{ id: FU_ID, location: FU_PLACE }], unidentified: 0 });
  const twice = RS.codeRabbitOutsideFindings({ reviews: [odLive(FU_242, 5729735980, HEAD), odLive(FU_242, 77, HEAD, T2)] });
  assert.equal(twice.findings.length, 1, 'the same marker id in two reviews counts once');
});

test('FU-B: a Major under Follow-up Comments with nothing in the PR body makes the head NOT READY, and the reason names it', () => {
  const r = odEval([odLive(FU_242)]);
  assert.equal(r.coderabbitOutsideDiff, 1);
  assert.equal(r.ready, false);
  const why = reasonOf(r);
  assert.ok(why.startsWith('CodeRabbit lists 1 outside-diff finding(s) across its reviews of this PR (head aaaaaaa) and the PR body "Outside-diff: handled" list has 0.'), why);
  assert.ok(why.includes(FU_ID) && why.includes(FU_PLACE), why);
});

test('FU-C: a bullet naming the finding by marker id or by path:lines clears it; a filler bullet does not', () => {
  assert.equal(odEval([odLive(FU_242)], HANDLED(1)).ready, false, 'filler');
  const byId = odEval([odLive(FU_242)], idList(`${FU_ID}: fixed in abc1234`));
  assert.equal(byId.ready, true, byId.reasons.join('; '));
  const byPlace = odEval([odLive(FU_242)], idList(`\`${FU_PLACE}\` fixed in abc1234`));
  assert.equal(byPlace.ready, true, byPlace.reasons.join('; '));
});

test('FU-D: a marker after the Follow-up section is no finding, and a section with an Outside diff badge but no marker needs a bullet', () => {
  const after = FU_242.replace(/\n---\n?$/, '\n---\n\n<!-- cr-comment:v1:00000000000000000000beef -->\n');
  assert.notEqual(after, FU_242, 'the fixture ends with the rule line');
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(after)] }).findings.map((f) => f.id), [FU_ID]);
  const noMarker = FU_242.replace(/<!-- cr-comment:v1:[0-9a-f]{24} -->/, '');
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(noMarker)] }), { findings: [], unidentified: 1 });
  assert.equal(odEval([odLive(noMarker)]).ready, false);
  assert.equal(odEval([odLive(noMarker)], HANDLED(1)).ready, true, 'the count rule: one bullet covers one');
});

// CodeRabbit CLI review of f60e94f (2026-11-02). Ways it can fail, one test each:
//   a body with only the "## Follow-up Comments" heading counts as review content, so it can carry               -> FU-E
//   another GitHub blob link before "Open the source location" gives the finding the wrong place                  -> FU-F
test('FU-E: a heading-only Follow-up body is no review content, so it fails closed and cannot carry', () => {
  const headingOnly = '<!-- coderabbit-ai-generated:v1 -->\n\n## Follow-up Comments\n\nNothing else.\n';
  assert.equal(RS.hasReviewContent(headingOnly), false);
  assert.equal(RS.hasReviewContent(FU_242), true, 'control: a parsed follow-up finding is content');
  const r = carryEval({ carry: carryOf({ reviewComments: [] }), cli: `${CLI_LINE()}${idList(FU_ID)}`, evalOver: { reviews: [outsideReview(headingOnly)] } });
  assert.equal(r.ready, false);
  assert.equal(r.coderabbitCarried, null);
  assert.ok(r.coderabbitCarryBlockers.includes('the newest CodeRabbit review has no review sentence'), r.coderabbitCarryBlockers.join('; '));
});

test('FU-F: the place comes from the "Open the source location" link, not an earlier blob link in the finding', () => {
  const earlier = '[see this](https://github.com/Rev4nchist/Continuous-Claude-v3/blob/c6a5242e2fdda04a4bba98b419302bbd866638ff/scripts/other/file.mjs#L1-L2)\n\n';
  const body = FU_242.replace('[Open the source location]', `${earlier}[Open the source location]`);
  assert.notEqual(body, FU_242);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] }).findings, [{ id: FU_ID, location: FU_PLACE }]);
  assert.equal(odEval([odLive(body)], idList(`\`${FU_PLACE}\` fixed in abc1234`)).ready, true);
});

// CodeRabbit round 1 on PR 245 (2026-11-02), Major. Ways it can fail, one test each:
//   an unmarked badged block followed by a marked one lends its source link to the marked finding -> FU-G
test('FU-G: each Follow-up block owns its marker and its link; an unmarked block lends its place to nobody and still counts', () => {
  const start = FU_242.indexOf('<details>\n<summary><sub>');
  const block = FU_242.slice(start, FU_242.lastIndexOf('\n---'));
  assert.ok(start > 0 && block.includes(FU_ID), 'the fixture block is found');
  const first = block.replace(/<!-- cr-comment:v1:[0-9a-f]{24} -->/, '').replace('pre-pr.mjs#L405-L423', 'first.mjs#L10-L12');
  assert.ok(!first.includes('cr-comment') && first.includes('first.mjs#L10-L12'));
  const two = FU_242.replace(block, `${first}\n\n${block}`);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(two)] }), { findings: [{ id: FU_ID, location: FU_PLACE }], unidentified: 1 });
  const wrongPlace = odEval([odLive(two)], idList('`scripts/github/first.mjs:10-12` fixed in abc1234', 'filler: another bullet'));
  assert.equal(wrongPlace.ready, false, 'the first block\'s place does not clear the marked finding');
  assert.ok(reasonOf(wrongPlace).includes(FU_ID), reasonOf(wrongPlace));
  assert.equal(odEval([odLive(two)], idList(`${FU_ID}: fixed in abc1234`)).ready, false, 'the unmarked block still needs its own bullet');
  assert.equal(odEval([odLive(two)], idList(`${FU_ID}: fixed in abc1234`, 'scripts/github/first.mjs:10-12 fixed in abc1234')).ready, true);
});

// CodeRabbit round 2 on PR 245 (2026-11-02). Ways it can fail, one test each:
//   a nitpick block, or a marker before the first badge, is read as an outside-diff finding (a nitpick blocks READY) -> FU-H
//   a `---` or `# comment` line inside a fenced suggestion ends the section early and later findings drop out      -> FU-I
//   an Outside diff badge the parse misses (a rule line between blocks) leaves unidentified at 0, so READY fails open -> FU-J
//   a malformed %-escape in the source link path throws out of the collector                                       -> FU-K
const fuBlock = () => FU_242.slice(FU_242.indexOf('<details>\n<summary><sub>'), FU_242.lastIndexOf('\n---'));
const FU_ID2 = '1111111111111111111111aa';

test('FU-H: a nitpick block and a marker before the first badge are no outside-diff findings, so a nitpick needs no bullet', () => {
  const block = fuBlock();
  const nitpick = block.replace('alt="Outside diff"', 'alt="Nitpick"').replace(FU_ID, '00000000000000000000beef');
  assert.ok(nitpick.includes('alt="Nitpick"') && nitpick.includes('beef'));
  const stray = '<!-- cr-comment:v1:00000000000000000000dead -->\n\n';
  const body = FU_242.replace(block, `${stray}${block}\n\n${nitpick}`);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] }), { findings: [{ id: FU_ID, location: FU_PLACE }], unidentified: 0 });
  const r = odEval([odLive(body)], idList(`${FU_ID}: fixed in abc1234`));
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.equal(odEval([odLive(body)]).ready, false, 'the real outside-diff finding still blocks');
});

test('FU-I: a rule line or a "# comment" inside a fenced suggestion does not end the section; the later finding still counts', () => {
  const block = fuBlock();
  const fenced = block.replace('```diff\n', '```diff\n---\n# a comment line in the suggested file\n');
  assert.notEqual(fenced, block);
  const second = block.replace(FU_ID, FU_ID2).replace('pre-pr.mjs#L405-L423', 'second.mjs#L7-L9');
  const body = FU_242.replace(block, `${fenced}\n\n${second}`);
  const { findings, unidentified } = RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] });
  assert.deepEqual(findings.map((f) => f.id), [FU_ID, FU_ID2]);
  assert.equal(unidentified, 0);
});

test('FU-R: a fence line with info text inside an open fence does not close it; both findings still count', () => {
  const block = fuBlock();
  const fenced = block.replace('```diff\n', '```diff\n```js\n');
  assert.notEqual(fenced, block);
  const second = block.replace(FU_ID, FU_ID2).replace('pre-pr.mjs#L405-L423', 'second.mjs#L7-L9');
  const body = FU_242.replace(block, `${fenced}\n\n${second}`);
  const { findings, unidentified } = RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] });
  assert.deepEqual(findings.map((f) => f.id), [FU_ID, FU_ID2]);
  assert.equal(unidentified, 0);
});

test('FU-J: an Outside diff badge the parse misses fails closed as unidentified', () => {
  const block = fuBlock();
  const second = block.replace(FU_ID, FU_ID2);
  const body = FU_242.replace(block, `${block}\n\n---\n\n${second}`);
  const r = RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] });
  assert.deepEqual(r.findings.map((f) => f.id), [FU_ID]);
  assert.equal(r.unidentified, 1, 'the second badge is not parsed, so one finding is unidentified');
  assert.equal(odEval([odLive(body)], idList(`${FU_ID}: fixed in abc1234`)).ready, false);
});

test('FU-K: a malformed %-escape in the source link path falls back to the raw path', () => {
  const body = FU_242.replace('scripts/github/pre-pr.mjs#L405', 'scripts/100%/pre-pr.mjs#L405');
  assert.notEqual(body, FU_242);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] }).findings, [{ id: FU_ID, location: 'scripts/100%/pre-pr.mjs:405-423' }]);
});

// CodeRabbit CLI review of the PR 245 fix (2026-11-02), two Majors. Ways it can fail, one test each:
//   a block that repeats its marker offsets an unparsed badge in the floor (it subtracts marker matches)     -> FU-L
//   a severity badge before the Outside diff badge on one line hides the finding                              -> FU-M
test('FU-L: a repeated marker in one block does not offset an unparsed Outside diff badge', () => {
  const block = fuBlock();
  const twice = `${block}\n\n<!-- cr-comment:v1:${FU_ID} -->`;
  const body = FU_242.replace(block, `${twice}\n\n---\n\n${block.replace(FU_ID, FU_ID2)}`);
  const r = RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] });
  assert.equal(r.findings.length, 1);
  assert.equal(r.unidentified, 1);
});

test('FU-M: a severity badge before the Outside diff badge on the same line does not hide the finding', () => {
  const sev = '<img width="85" height="16" alt="Major" src="https://storage.googleapis.com/coderabbit_public_assets/review-finding-badges-v1/major.svg" />';
  const block = fuBlock();
  const body = FU_242.replace(block, block.replace('<img width="120"', `${sev}<img width="120"`));
  assert.notEqual(body, FU_242);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] }), { findings: [{ id: FU_ID, location: FU_PLACE }], unidentified: 0 });
});

// Verifier round 2 on PR 245 (2026-11-02), Major: READY fails open when CodeRabbit changes the badge. Ways it can fail, one test each:
//   the badge alt is not exactly "Outside diff" (still an <img>), so the block is skipped as a non-outside block   -> FU-N
//   the badge <img> is missing, so the block never starts and its marker and Major mark are dropped              -> FU-O
//   a block with a severity mark and no marker and no badge is invisible; plain text with neither stays no finding -> FU-P
//   an unbadged block after a good one hides inside the good block, or a Nitpick block turns blocking             -> FU-Q
const fuSummary = () => FU_242.split('\n').find((l) => l.startsWith('<summary><sub>'));

test('FU-N: a badge whose alt is not "Outside diff" fails closed as unidentified; a bullet by count clears it', () => {
  const body = FU_242.replace('alt="Outside diff"', 'alt="Out of diff"');
  assert.notEqual(body, FU_242);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] }), { findings: [], unidentified: 1 });
  assert.equal(odEval([odLive(body)]).ready, false);
  assert.equal(odEval([odLive(body)], HANDLED(1)).ready, true, 'the count rule: one bullet covers one');
});

test('FU-O: a block with no badge image, but a marker and a Major mark, fails closed as unidentified', () => {
  const body = FU_242.replace(fuSummary(), '<summary><sub>Outside the diff</sub></summary>');
  assert.notEqual(body, FU_242);
  assert.ok(body.includes(FU_ID) && !/<img[^>]*alt="Outside diff"/.test(body));
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] }), { findings: [], unidentified: 1 });
  assert.equal(odEval([odLive(body)]).ready, false);
});

test('FU-P: an unbadged block with a severity mark and no marker counts; an unbadged block with neither does not', () => {
  const noBadge = FU_242.replace(fuSummary(), '<summary><sub>x</sub></summary>').replace(/<!-- cr-comment:v1:[0-9a-f]{24} -->/, '');
  assert.ok(!noBadge.includes('cr-comment') && /Major/.test(noBadge));
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(noBadge)] }), { findings: [], unidentified: 1 });
  const plain = '<!-- coderabbit-ai-generated:v1 -->\n\n## Follow-up Comments\n\n<details>\n<summary>Notes</summary>\n\nJust a note, nothing to fix.\n\n</details>\n';
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(plain)] }), { findings: [], unidentified: 0 });
});

test('FU-Q: an unbadged block after a good one is its own block; a Nitpick-badged block stays non-blocking', () => {
  const block = fuBlock();
  const odd = block.replace(fuSummary(), '<summary><sub>x</sub></summary>').replace(FU_ID, FU_ID2);
  const two = FU_242.replace(block, `${block}\n\n${odd}`);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(two)] }), { findings: [{ id: FU_ID, location: FU_PLACE }], unidentified: 1 });
  assert.equal(odEval([odLive(two)], idList(`${FU_ID}: fixed in abc1234`)).ready, false, 'the unbadged block needs its own bullet');
  const nit = block.replace('alt="Outside diff"', 'alt="Nitpick"').replace(FU_ID, FU_ID2);
  const three = FU_242.replace(block, `${block}\n\n${nit}`);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(three)] }), { findings: [{ id: FU_ID, location: FU_PLACE }], unidentified: 0 });
});

// Verifier round 2 on PR 245, minors (2026-11-02), both fail-open READY cases. Ways it can fail, one test each:
//   a plain-markdown finding (no <details>, no badge) before the first block, or after a closed block, is invisible    -> FU-S
//   an unclosed </details> on a Nitpick block swallows the next <details> block that has a marker and a Major mark     -> FU-T
const fuNitpick = () => fuBlock().replace('alt="Outside diff"', 'alt="Nitpick"').replace(FU_ID, '00000000000000000000beef');
const FU_PLAIN = `\u{1F7E0} Major: plain markdown finding\n\n<!-- cr-comment:v1:${FU_ID2} -->`;

test('FU-S: plain text with a marker and a severity mark outside any block counts as unidentified; a marker alone does not', () => {
  const nit = fuNitpick();
  const wrap = (before, after) => FU_242.replace(fuBlock(), `${before}${nit}${after}`);
  assert.ok(wrap('x', '').includes('x<details>'));
  const none = { findings: [], unidentified: 0 };
  const one = { findings: [], unidentified: 1 };
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(wrap('', ''))] }), none);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(wrap(`${FU_PLAIN}\n\n`, ''))] }), one, 'before the first block');
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(wrap('', `\n\n${FU_PLAIN}`))] }), one, 'after a closed block');
  const marker = `<!-- cr-comment:v1:${FU_ID2} -->`;
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(wrap(`${marker}\n\n`, `\n\n${marker}`))] }), none, 'a marker alone is ignored');
  assert.equal(odEval([odLive(wrap('', `\n\n${FU_PLAIN}`))]).ready, false);
});

test('FU-T: a Nitpick block with an unclosed </details> does not swallow the next <details> block with a marker and a Major mark', () => {
  const nit = fuNitpick().trimEnd();
  assert.ok(nit.endsWith('</blockquote></details>'));
  const open = nit.slice(0, -'</details>'.length);
  const odd = fuBlock().replace(fuSummary(), '<summary><sub>x</sub></summary>').replace(FU_ID, FU_ID2);
  const body = FU_242.replace(fuBlock(), `${open}\n\n${odd}`);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] }), { findings: [], unidentified: 1 });
  assert.equal(odEval([odLive(body)]).ready, false);
  const closed = FU_242.replace(fuBlock(), `${nit}\n\n${odd}`);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(closed)] }), { findings: [], unidentified: 1 }, 'same result with the tag closed');
});

// CodeRabbit round 3 on PR 252 (2026-11-02), Minor. Ways it can fail, one test each:
//   a severity word in a fenced example inside a nested Suggested fix splits a real Outside diff block        -> FU-V
//   a severity-marked line outside any block with no marker returns 0, so READY fails open                    -> FU-W
test('FU-V: a fenced severity mark inside a nested Suggested fix does not split the Outside diff block', () => {
  const body = FU_242.replace('```diff\n', '```diff\n+// \u{1F7E0} Major example\n');
  assert.notEqual(body, FU_242);
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(body)] }), { findings: [{ id: FU_ID, location: FU_PLACE }], unidentified: 0 });
});

test('FU-W: a severity-marked line with no marker outside any block counts as unidentified', () => {
  const nit = fuNitpick();
  const plain = '\u{1F7E0} Major: plain markdown finding, no marker';
  const wrap = (before, after) => FU_242.replace(fuBlock(), `${before}${nit}${after}`);
  const one = { findings: [], unidentified: 1 };
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(wrap(`${plain}\n\n`, ''))] }), one, 'before the first block');
  assert.deepEqual(RS.codeRabbitOutsideFindings({ reviews: [odLive(wrap('', `\n\n${plain}`))] }), one, 'after a closed block');
  assert.equal(odEval([odLive(wrap('', `\n\n${plain}`))]).ready, false);
});

// ---------------------------------------------------------------------------------------------
// Lane ready-no-check-runs (2026-11-11, design note v1, option C). READY read only the check runs that exist, so a head with
// none of the 8 CI jobs read READY. Real cases: head 3966332 (only GitGuardian and CodeRabbit ran) and head 9bd87cd (read 1 min
// after the push, before the CI jobs started). Ways it can fail, one test each:
//   zero check runs read READY                                                                       -> NC1
//   the real case 1 head (GitGuardian success + CodeRabbit skipped, 45 min old) reads READY            -> NC2
//   the real case 2 head (read 1 min after the push) reads READY, or says "missing" too early          -> NC3
//   7 of 8 jobs: the line names jobs that ran, or none                                                -> NC4
//   a required job that ended skipped counts as done                                                   -> NC5
//   a run named ratchets from another app counts as the job                                            -> NC6
//   the --fixture CLI (the land-pr.ps1 path) exits 0 for case 1                                        -> NC7
//   the list drifts from the 3 workflow files, or a trigger gets a paths filter or another base branch  -> NC8
//   a PR whose base is not main (no CI runs) reads READY                                               -> NC9
//   an old failed try of a job blocks after a green re-run, or an old green try hides a new failure    -> NC10a, NC10b
//   controls (pass before and after the fix): all 8 green, a draft, a job still running                -> NC-CTL1..3
// Opus review follow-ups:
//   F1 a green job of a second workflow run hides a failure of the first; a re-run must still clear one -> NC11, NC12, NC12b, NC8
//   F2 the new lines reach a repo outside PROOF_REPOS                                                   -> NC13a, NC13b
//   F4 a required job gets a job-level if:, strategy:, uses: or needs: (it could be absent forever)       -> NC8, NC8-D1, NC8-D2
//   F5 a skipped or neutral job reads "missing"; no push time reads "missing"                            -> NC5, NC5b, NC5c
//   F8 started_at decides the newest try; a neutral newest run; a pull with no base                      -> NC14a..c
// ---------------------------------------------------------------------------------------------
// F5: a third wording, "ended skipped or neutral", for a required job whose newest run ended so. Every wording has one ": "
// before the names (was /\):\s*.../, which needed the ")" of the first two wordings).
const CHECKS_HEAD = /required checks (not started|missing|ended skipped or neutral) on head ([0-9a-f]{7})\b/;
const checksLineOf = (r) => r.reasons.find((x) => CHECKS_HEAD.test(x)) ?? null;
/** The parts of a required-checks reason (the first, or the one of `kind`): its wording, the short head and the names it
 *  lists. null when there is none. */
const checksOf = (r, kind = null) => {
  const line = r.reasons.find((x) => CHECKS_HEAD.test(x) && (kind === null || CHECKS_HEAD.exec(x)[1] === kind)) ?? null;
  if (line === null) return null;
  const [, found, sha] = CHECKS_HEAD.exec(line);
  const names = /: ([a-z0-9, -]+?)\. /.exec(line)?.[1].split(', ') ?? null;
  return { line, kind: found, sha, names };
};
const ENDED = 'ended skipped or neutral';
const sorted = (xs) => [...xs].sort();
const why = (r) => r.reasons.join('; ') || '(no reasons: READY)';
const otherRun = (name, slug, conclusion, startedAt, id) => ({ id, name, app: { slug }, status: 'completed', conclusion, started_at: startedAt });
const CASE1_SHA = '3966332a4d3734190218f0048f35425d69c1218f';
const CASE2_SHA = '9bd87cd599565431e5c6864266a0cad413b83977';
// The real case 1 runs (head committed 20:33:31Z). The real head had no Greptile run: one is added, green and naming the head,
// so the checks are the only gap and the head reads READY on today's code. started_at values are seconds after the commit.
const CASE1_RUNS = [
  otherRun('GitGuardian Security Checks', 'gitguardian', 'success', '2026-11-11T20:33:39Z', 5001),
  otherRun('CodeRabbit', 'coderabbitai', 'skipped', '2026-11-11T20:33:40Z', 5002),
];
// The real case 2 runs (head committed 22:23:51Z): route skipped first at 22:24:36Z, the CI jobs only at 22:26:20Z.
const CASE2_RUNS = [
  otherRun('route', 'github-actions', 'skipped', '2026-11-11T22:24:36Z', 6001),
  otherRun('GitGuardian Security Checks', 'gitguardian', 'success', '2026-11-11T22:24:38Z', 6002),
  otherRun('route', 'github-actions', 'success', '2026-11-11T22:24:39Z', 6003),
  otherRun('CodeRabbit', 'coderabbitai', 'skipped', '2026-11-11T22:24:41Z', 6004),
];
/** A head at `sha` with a green Greptile review of it, the given runs, and `ci` (none by default): READY today when ci is CI_GREEN. */
const caseHead = (sha, runs, { committedAt, now, ci = [] }) => {
  const greptile = { ...run('success'), started_at: runs[runs.length - 1].started_at };
  const i = input({ prBody: body(sha, 5), proofBody: proof(sha), runs: [greptile, ...runs], ci });
  i.pull.head.sha = sha;
  return { ...i, headCommittedAt: committedAt, nowMs: Date.parse(now) };
};
const CASE1 = (ci) => caseHead(CASE1_SHA, CASE1_RUNS, { committedAt: '2026-11-11T20:33:31Z', now: '2026-11-11T21:18:31Z', ci });
const CASE2 = (ci) => caseHead(CASE2_SHA, CASE2_RUNS, { committedAt: '2026-11-11T22:23:51Z', now: '2026-11-11T22:25:36Z', ci });

test('NC1: a head with zero check runs is NOT READY and one line lists all 8 required jobs', () => {
  const r = evaluate({ ...input({ runs: [], ci: [] }), headCommittedAt: '2026-11-11T22:23:51Z', nowMs: Date.parse('2026-11-11T22:25:51Z') });
  const c = checksOf(r);
  assert.ok(c, `a required-checks reason: ${why(r)}`);
  assert.equal(c.sha, HEAD.slice(0, 7));
  assert.deepEqual(sorted(c.names ?? []), sorted(CI_JOBS), c.line);
  assert.equal(c.kind, 'not started', 'no run on the head: the push time falls back to the commit time, 2 min ago');
  assert.equal(r.reasons.filter((x) => CHECKS_HEAD.test(x)).length, 1, 'one line, not one per job');
  assert.equal(r.ready, false);
});

test('NC2: the real case 1 head (GitGuardian success, CodeRabbit skipped, 45 min after the push) is NOT READY: "missing"', () => {
  const r = evaluate(CASE1([]));
  const c = checksOf(r);
  assert.ok(c, `a required-checks reason: ${why(r)}`);
  assert.equal(c.kind, 'missing', c.line);
  assert.equal(c.sha, '3966332');
  assert.deepEqual(sorted(c.names ?? []), sorted(CI_JOBS), c.line);
  // The seat 2026-11-11: no minute count in the line (the pr-loop mod keys its alerts on reason text); requiredChecksAgeMin holds it.
  assert.equal(c.line, `required checks missing on head 3966332: ${RS.REQUIRED_CHECK_RUNS.join(', ')}. GitHub may have lost the runs; push a new commit`);
  assert.equal(r.ready, false);
});

test('NC3: the real case 2 head, read 1 min after the push (route skipped at 22:24:36Z), is NOT READY: "not started"', () => {
  const r = evaluate(CASE2([]));
  const c = checksOf(r);
  assert.ok(c, `a required-checks reason: ${why(r)}`);
  assert.equal(c.kind, 'not started', c.line);
  assert.equal(c.sha, '9bd87cd');
  assert.deepEqual(sorted(c.names ?? []), sorted(CI_JOBS), c.line);
  assert.equal(c.line, `required checks not started on head 9bd87cd: ${RS.REQUIRED_CHECK_RUNS.join(', ')}. Wait for them`);
  assert.equal(r.ready, false);
});

test('NC4: 7 of 8 required jobs green: the line lists only the missing one', () => {
  const r = evaluate(input({ ci: ciExcept('coordination-db') }));
  const c = checksOf(r);
  assert.ok(c, `a required-checks reason: ${why(r)}`);
  assert.deepEqual(c.names, ['coordination-db'], c.line);
  assert.equal(r.ready, false);
});

// F5(a) changed NC5: it read "a required job that ended skipped counts as missing" (the first line, of any wording, named trivy).
// Now the skipped job gets its own line and no not started / missing line names it.
test('NC5: a required job that ended skipped gets its own line ("ended skipped or neutral"), not the missing one', () => {
  const r = evaluate(input({ ci: [...ciExcept('trivy'), ciJob('trivy', 4, { conclusion: 'skipped' })] }));
  const c = checksOf(r, ENDED);
  assert.ok(c, `an ended-skipped-or-neutral reason: ${why(r)}`);
  assert.deepEqual(c.names, ['trivy'], c.line);
  assert.equal(c.sha, HEAD.slice(0, 7));
  assert.equal(c.line, `required checks ended skipped or neutral on head ${HEAD.slice(0, 7)}: trivy. A required job must end success`);
  assert.equal(checksOf(r, 'missing'), null, why(r));
  assert.equal(checksOf(r, 'not started'), null, why(r));
  assert.equal(r.ready, false);
});

test('NC5b: one required job absent and one ended skipped: two lines, each naming its own job', () => {
  const r = evaluate(input({ ci: [...ciExcept('trivy', 'coordination-db'), ciJob('trivy', 4, { conclusion: 'skipped' })] }));
  assert.deepEqual(checksOf(r, ENDED)?.names, ['trivy'], why(r));
  const absent = checksOf(r, 'missing') ?? checksOf(r, 'not started');
  assert.deepEqual(absent?.names, ['coordination-db'], why(r));
  assert.equal(r.reasons.filter((x) => CHECKS_HEAD.test(x)).length, 2, why(r));
  assert.equal(r.ready, false);
});

test('NC5c: no started_at, no created_at and no headCommittedAt: the "not started" wording with "(push time unknown)"', () => {
  const r = evaluate(input({ runs: [], ci: [] }));
  const c = checksOf(r);
  assert.ok(c, `a required-checks reason: ${why(r)}`);
  assert.equal(c.kind, 'not started', c.line);
  assert.equal(c.line, `required checks not started on head ${HEAD.slice(0, 7)} (push time unknown): ${RS.REQUIRED_CHECK_RUNS.join(', ')}. Wait for them`);
  assert.deepEqual(sorted(c.names ?? []), sorted(CI_JOBS), c.line);
  assert.equal(r.ready, false);
});

test('NC6: a green run named ratchets from an app other than github-actions counts as missing', () => {
  const r = evaluate(input({ ci: [...ciExcept('ratchets'), ciJob('ratchets', 0, { app: { slug: 'ci-lookalike' } })] }));
  const c = checksOf(r);
  assert.ok(c, `a required-checks reason: ${why(r)}`);
  assert.deepEqual(c.names, ['ratchets'], c.line);
  assert.equal(r.ready, false);
});

test('NC7: the real case 1 head through the --fixture CLI exits 1 (land-pr.ps1 refuses a non-zero exit)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rs-nc7-'));
  try {
    const file = path.join(dir, 'in.json');
    writeFileSync(file, JSON.stringify(CASE1([])));
    const script = fileURLToPath(new URL('./review-status.mjs', import.meta.url));
    const out = spawnSync(process.execPath, [script, '--fixture', file], { encoding: 'utf8' });
    assert.equal(out.status, 1, out.stdout + out.stderr);
    assert.match(out.stdout, /required checks missing on head 3966332/, out.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// NC8 reads the 3 workflow files that make the required jobs. review-router.yml (job `route`) is left out on purpose: it is
// not a CI gate, and 2 of its 3 runs per push end skipped by design. GitHub names a check run by the job `name:`, else the job key.
// Only job names are compared, never steps (lane re-test-globs adds steps to ratchets and coordination-db).
const WORKFLOWS = ['ccv3-checks.yml', 'gitleaks.yml', 'no-work-user.yml'];
const workflowLines = (f) => readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), 'utf8').split(/\r?\n/);
const indentOf = (l) => l.length - l.trimStart().length;
const isContent = (l) => l.trim() !== '' && !l.trim().startsWith('#');
/** The lines under `key:` at `indent`, up to the next content line at that indent or less. null when the key is absent. */
const yamlBlock = (lines, key, indent) => {
  const head = new RegExp(`^ {${indent}}${key.replace(/[-]/g, '\\-')}:\\s*(#.*)?$`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, k) => k > start && isContent(l) && indentOf(l) <= indent);
  return lines.slice(start + 1, end < 0 ? lines.length : end);
};
/** Each job under `jobs:`: its key (2 spaces), its `name:` if any, and its block (the job's own keys sit at 4 spaces). */
const jobsOf = (lines) => {
  const jobs = yamlBlock(lines, 'jobs', 0) ?? [];
  return jobs.map((l) => /^ {2}([A-Za-z0-9_-]+):\s*(#.*)?$/.exec(l)?.[1]).filter(Boolean).map((key) => {
    const block = yamlBlock(jobs, key, 2) ?? [];
    const named = block.map((l) => /^ {4}name:\s*(.+?)\s*$/.exec(l)?.[1]).find(Boolean);
    return { key, name: named ? named.replace(/^(['"])(.*)\1$/, '$2') : null, block };
  });
};
const jobNamesOf = (lines) => jobsOf(lines).map((j) => j.name ?? j.key);
/** The other workflow files' jobs whose key or name is one of the required names: a second job of that name would also report. */
const requiredLookalikes = (lines, required) => jobsOf(lines).filter((j) => required.includes(j.key) || required.includes(j.name)).map((j) => j.name ?? j.key);
const WORKFLOW_DIR = new URL('../../.github/workflows/', import.meta.url);
/** F4: the job-level keys (4 spaces) that can make a required run legitimately absent or skipped: a job `if:`, a matrix
 *  (`strategy:` renames the run "name (a, b)"), a reusable workflow (`uses:` names it "caller / callee") or `needs:` (a
 *  failed or skipped dependency skips the job). A step's own `if:` sits at 6+ spaces and is fine. */
const JOB_LEVEL_BLOCKERS = ['if', 'strategy', 'uses', 'needs'];
const jobLevelBlockersOf = (block) => block.map((l) => /^ {4}([A-Za-z0-9_-]+):/.exec(l)?.[1]).filter((k) => JOB_LEVEL_BLOCKERS.includes(k));
/** The branches list of the pull_request trigger: flow form [a, b] or block form "- a". null when there is none. */
const prBranchesOf = (pr) => {
  const at = pr.findIndex((l) => /^ {4}branches:/.test(l));
  if (at < 0) return null;
  const flow = /^ {4}branches:\s*\[(.*)\]\s*$/.exec(pr[at]);
  if (flow) return flow[1].split(',').map((b) => b.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean);
  const items = [];
  for (const l of pr.slice(at + 1)) {
    if (!isContent(l)) continue;
    const m = /^ {6}-\s*(.+?)\s*$/.exec(l);
    if (!m) break;
    items.push(m[1].replace(/^(['"])(.*)\1$/, '$2'));
  }
  return items;
};

test('NC8: REQUIRED_CHECK_RUNS equals the job names of the 3 CI workflows, and each runs on every pull_request to main', () => {
  const names = [];
  for (const f of WORKFLOWS) {
    const lines = workflowLines(f);
    const on = yamlBlock(lines, 'on', 0);
    assert.ok(on, `${f}: an on: block`);
    const pr = yamlBlock(on, 'pull_request', 2);
    assert.ok(pr, `${f}: a pull_request trigger`);
    assert.ok(!pr.some((l) => /^\s*(paths|paths-ignore):/.test(l)), `${f}: no paths or paths-ignore filter on pull_request (a filtered PR would wait forever)`);
    assert.deepEqual(prBranchesOf(pr), ['main'], `${f}: pull_request branches must be [main]`);
    for (const j of jobsOf(lines)) {
      assert.deepEqual(jobLevelBlockersOf(j.block), [], `${f}: job ${j.key} has a job-level ${JOB_LEVEL_BLOCKERS.join('/')} key: its required run could be absent or skipped on every PR`);
    }
    names.push(...jobNamesOf(lines));
  }
  assert.equal(names.length, 8, `8 jobs across the 3 files: ${names.join(', ')}`);
  assert.ok(Array.isArray(RS.REQUIRED_CHECK_RUNS), 'review-status.mjs must export REQUIRED_CHECK_RUNS (an array of job names)');
  assert.deepEqual(sorted(RS.REQUIRED_CHECK_RUNS), sorted(names), 'REQUIRED_CHECK_RUNS drifted from the workflow job names');
  assert.deepEqual(sorted(CI_GREEN.map((j) => j.name)), sorted(RS.REQUIRED_CHECK_RUNS), 'the test fixture CI_GREEN covers the same jobs');
  // F1: a job of a required name in any OTHER workflow would add a second key of that name on every head.
  const others = readdirSync(WORKFLOW_DIR).filter((f) => /\.ya?ml$/.test(f) && !WORKFLOWS.includes(f));
  assert.ok(others.length > 0, 'the workflows directory lists other files (review-router.yml at least): the read is not vacuous');
  for (const f of others) {
    assert.deepEqual(requiredLookalikes(workflowLines(f), RS.REQUIRED_CHECK_RUNS), [], `${f}: defines a job named like a required one`);
  }
});

test('NC8-D1: the other-workflow check flags a job whose key or name: is one of the required names', () => {
  const yaml = (job, extra = '') => ['name: x', 'on:', '  pull_request:', 'jobs:', `  ${job}:`, extra, '    runs-on: ubuntu-latest', '    steps:', '      - run: true'].filter((l) => l !== '');
  assert.deepEqual(requiredLookalikes(yaml('semgrep'), RS.REQUIRED_CHECK_RUNS), ['semgrep'], 'by key');
  assert.deepEqual(requiredLookalikes(yaml('scan', '    name: trivy'), RS.REQUIRED_CHECK_RUNS), ['trivy'], 'by name:');
  assert.deepEqual(requiredLookalikes(yaml('route'), RS.REQUIRED_CHECK_RUNS), [], 'another name is fine');
});

test('NC8-D2: the job-level check flags if:, strategy:, uses: and needs: at 4 spaces and ignores a step if: at 8 spaces', () => {
  const job = (...extra) => jobsOf(['jobs:', '  ratchets:', ...extra, '    runs-on: ubuntu-latest', '    steps:', '      - name: a step', '        if: ${{ !cancelled() }}', '        run: true'])[0].block;
  assert.deepEqual(jobLevelBlockersOf(job()), [], 'a step if: is fine');
  assert.deepEqual(jobLevelBlockersOf(job("    if: github.event_name == 'push'")), ['if']);
  assert.deepEqual(jobLevelBlockersOf(job('    strategy:', '      matrix:', '        node: [20, 22]')), ['strategy']);
  assert.deepEqual(jobLevelBlockersOf(job('    needs: [hooks]')), ['needs']);
  assert.deepEqual(jobLevelBlockersOf(['    uses: ./.github/workflows/reusable.yml']), ['uses'], 'a reusable-workflow job');
  assert.deepEqual(jobLevelBlockersOf(job('    env:', '      A: b', '    services:', '      pg:', '        image: x')), [], 'env: and services: are fine');
});

test('NC9: a PR whose base is not main is NOT READY, and the reason names the base', () => {
  const i = input();
  i.pull.base = { ref: 'feat/stack-base' };
  const r = evaluate(i);
  assert.ok(r.reasons.some((x) => x.includes('feat/stack-base') && /\bmain\b/.test(x)), `a reason naming the base and main: ${why(r)}`);
  assert.equal(r.ready, false);
});

test('NC10a: newest run wins: a failed first try of ratchets and a newer green re-run reads READY', () => {
  const tries = [ciJob('ratchets', 0, { id: 150, conclusion: 'failure', started_at: '2026-10-26T00:31:00Z' }), ciJob('ratchets', 0, { id: 160, started_at: '2026-10-26T00:40:00Z' })];
  const r = evaluate(input({ ci: [...ciExcept('ratchets'), ...tries] }));
  assert.equal(r.ready, true, why(r));
});

test('NC10b: newest run wins: a green first try of ratchets and a newer failed re-run is NOT READY with the failure reason', () => {
  const tries = [ciJob('ratchets', 0, { id: 150, started_at: '2026-10-26T00:31:00Z' }), ciJob('ratchets', 0, { id: 160, conclusion: 'failure', started_at: '2026-10-26T00:40:00Z' })];
  const r = evaluate(input({ ci: [...ciExcept('ratchets'), ...tries] }));
  assert.equal(r.ready, false);
  assert.ok(r.reasons.includes('check "ratchets" is completed/failure'), why(r));
});

// F1 (Opus review): the newest-try rule is per job AND per Actions workflow run. A re-run keeps the workflow run id
// (details_url .../actions/runs/<id>/job/<check-run id>) and gets a higher check-run id; a second workflow run on the same head
// gets a new run id, and its green job must not hide the failed one of the first run.
const ACTIONS_URL = (runId, id) => `https://github.com/Rev4nchist/Continuous-Claude-v3/actions/runs/${runId}/job/${id}`;
const tryOf = (name, k, id, runId, conclusion, startedAt) =>
  ciJob(name, k, { id, conclusion, started_at: startedAt, ...(runId === null ? {} : { details_url: ACTIONS_URL(runId, id) }) });

test('NC11: semgrep from two different workflow runs on one head, run 1 failed and run 2 green, is NOT READY with the failure line', () => {
  const tries = [tryOf('semgrep', 5, 100, 1, 'failure', '2026-10-26T00:31:00Z'), tryOf('semgrep', 5, 200, 2, 'success', '2026-10-26T00:40:00Z')];
  const r = evaluate(input({ ci: [...ciExcept('semgrep'), ...tries] }));
  assert.equal(r.ready, false, why(r));
  assert.ok(r.reasons.includes('check "semgrep" is completed/failure'), why(r));
});

test('NC12: a re-run in the same workflow run (first try failed id 100, re-run green id 200) reads READY (the approved loosening)', () => {
  const tries = [tryOf('semgrep', 5, 100, 1, 'failure', '2026-10-26T00:31:00Z'), tryOf('semgrep', 5, 200, 1, 'success', '2026-10-26T00:40:00Z')];
  const r = evaluate(input({ ci: [...ciExcept('semgrep'), ...tries] }));
  assert.equal(r.ready, true, why(r));
});

test('NC12b: a details_url with no /actions/runs/<id>/ shares the key "?": the newest try of the job decides', () => {
  const oldStyle = (id, conclusion, startedAt) => ciJob('semgrep', 5, { id, conclusion, started_at: startedAt, details_url: `https://github.com/Rev4nchist/Continuous-Claude-v3/runs/${id}?check_suite_focus=true` });
  const green = evaluate(input({ ci: [...ciExcept('semgrep'), oldStyle(100, 'failure', '2026-10-26T00:31:00Z'), oldStyle(200, 'success', '2026-10-26T00:40:00Z')] }));
  assert.equal(green.ready, true, why(green));
  const mixed = evaluate(input({ ci: [...ciExcept('semgrep'), oldStyle(100, 'failure', '2026-10-26T00:31:00Z'), tryOf('semgrep', 5, 200, 2, 'success', '2026-10-26T00:40:00Z')] }));
  assert.equal(mixed.ready, false, `a key "?" failure and a run-2 success are two keys: ${why(mixed)}`);
  assert.ok(mixed.reasons.includes('check "semgrep" is completed/failure'), why(mixed));
});

// F2 (Opus review): the 8 CCv3 job names and the base line apply only where the proof gate applies (PROOF_REPOS: CCv3). Another repo
// has other workflows: its floor is the required_checks of its contract (card factory-repo-contract).
const BASE_LINE = /^base branch ".*" is not main/;
test('NC13a: proofGate false: another repo is held to its own contract jobs, not the CCv3 jobs, and reads no base line', () => {
  const stacked = input({ ci: [APP_CHECKS] });
  stacked.pull.base = { ref: 'feat/x' };
  const r = evaluate({ ...stacked, proofGate: false, appContract: APP_OK });
  assert.equal(r.reasons.some((x) => BASE_LINE.test(x)), false, why(r));
  assert.equal(checksLineOf(r), null, why(r));
  assert.equal(r.ready, true, `the contract job is green, so no CCv3 job name is asked for: ${why(r)}`);
});

// Card factory-repo-contract (audit T2, E1). A repo that is not the CCv3 repo has a CI floor: the required_checks of its contract.
test('FC1: an app head with zero check runs is NOT ready and names the missing contract job (T2)', () => {
  const r = evaluate({ ...input({ ci: [] }), proofGate: false, appContract: APP_OK });
  assert.equal(r.ready, false, why(r));
  assert.deepEqual(checksOf(r)?.names, ['checks'], why(r));
});

test('FC2: no contract, a refused contract and an omitted input are all NOT ready (fail closed)', () => {
  for (const appContract of [undefined, null, { contract: null, problem: 'no appRepos entry' }]) {
    const r = evaluate({ ...input({ ci: [APP_CHECKS] }), proofGate: false, appContract });
    assert.equal(r.ready, false, why(r));
    assert.ok(r.reasons.some((x) => /^no app contract/.test(x)), why(r));
  }
});

test('FC3: a contract job that ended skipped is not green, and a green re-run clears an older failure', () => {
  const skipped = evaluate({ ...input({ ci: [{ ...APP_CHECKS, conclusion: 'skipped' }] }), proofGate: false, appContract: APP_OK });
  assert.equal(skipped.ready, false, why(skipped));
  assert.equal(checksOf(skipped)?.kind, ENDED, why(skipped));
  const url = 'https://github.com/o/r/actions/runs/9/job/1';
  const rerun = [{ ...APP_CHECKS, id: 1, conclusion: 'failure', details_url: url }, { ...APP_CHECKS, id: 2, details_url: url }];
  const r = evaluate({ ...input({ ci: rerun }), proofGate: false, appContract: APP_OK });
  assert.equal(r.ready, true, why(r));
});

test('FC4: a job of the right name from another app is not the contract job', () => {
  const r = evaluate({ ...input({ ci: [{ ...APP_CHECKS, app: { slug: 'someone-else' } }] }), proofGate: false, appContract: APP_OK });
  assert.equal(r.ready, false, why(r));
  assert.deepEqual(checksOf(r)?.names, ['checks'], why(r));
});

test('NC13b: proofGate true (the default) with zero check runs reads the required-checks line', () => {
  const r = evaluate({ ...input({ runs: [], ci: [] }), headCommittedAt: '2026-11-11T22:23:51Z', nowMs: Date.parse('2026-11-11T22:25:51Z') });
  assert.ok(checksLineOf(r), why(r));
  assert.equal(r.ready, false);
});

// F8 (Opus review): test gaps.
test('NC14a: the higher check-run id is the newest try even when it started earlier (the id decides, not started_at)', () => {
  const failNewest = [ciJob('ratchets', 0, { id: 160, conclusion: 'failure', started_at: '2026-10-26T00:31:00Z' }), ciJob('ratchets', 0, { id: 150, started_at: '2026-10-26T00:40:00Z' })];
  const r = evaluate(input({ ci: [...ciExcept('ratchets'), ...failNewest] }));
  assert.equal(r.ready, false, why(r));
  assert.ok(r.reasons.includes('check "ratchets" is completed/failure'), why(r));
  const greenNewest = [ciJob('ratchets', 0, { id: 160, started_at: '2026-10-26T00:31:00Z' }), ciJob('ratchets', 0, { id: 150, conclusion: 'failure', started_at: '2026-10-26T00:40:00Z' })];
  const g = evaluate(input({ ci: [...ciExcept('ratchets'), ...greenNewest] }));
  assert.equal(g.ready, true, why(g));
});

test('NC14b: the newest run of a required job ended neutral: NOT READY with the ended-skipped-or-neutral line', () => {
  const tries = [ciJob('hooks', 1, { id: 150 }), ciJob('hooks', 1, { id: 160, conclusion: 'neutral', started_at: '2026-10-26T00:40:00Z' })];
  const r = evaluate(input({ ci: [...ciExcept('hooks'), ...tries] }));
  assert.deepEqual(checksOf(r, ENDED)?.names, ['hooks'], why(r));
  assert.equal(r.ready, false);
});

test('NC14c: a pull with no base at all reads base branch "(none)" is not main', () => {
  const i = input();
  delete i.pull.base;
  const r = evaluate(i);
  assert.ok(r.reasons.includes('base branch "(none)" is not main: the required checks run only for PRs to main'), why(r));
  assert.equal(r.ready, false);
});

// The seat 2026-11-11 (20:32 CST): the pr-loop mod builds its alert dedupe key from reason text, so a reason must not change from poll
// to poll while the state stays the same. The minute count moves out of the reasons into requiredChecksAgeMin. Ways it can fail:
//   a minute count in the not started or missing line: two polls of one state give different reasons      -> NC15a, NC15b
//   the stable text merges the two states, or the 10 minute switch is lost                                -> NC15c
//   requiredChecksAgeMin is absent, wrong, rounded up, set with no missing job or with no push time         -> NC16
const at = (i, now) => ({ ...i, nowMs: Date.parse(now) });
test('NC15a: "not started" at 1 and at 6 min after the push: byte-identical reasons', () => {
  const a = evaluate(at(CASE2([]), '2026-11-11T22:25:36Z'));
  const b = evaluate(at(CASE2([]), '2026-11-11T22:30:36Z'));
  assert.equal(checksOf(a)?.kind, 'not started', why(a));
  assert.equal(checksOf(b)?.kind, 'not started', why(b));
  assert.deepEqual(b.reasons, a.reasons);
});

test('NC15b: "missing" at 44 and at 104 min after the push: byte-identical reasons', () => {
  const a = evaluate(CASE1([]));
  const b = evaluate(at(CASE1([]), '2026-11-11T22:18:31Z'));
  assert.equal(checksOf(a)?.kind, 'missing', why(a));
  assert.equal(checksOf(b)?.kind, 'missing', why(b));
  assert.deepEqual(b.reasons, a.reasons);
});

test('NC15c: one head read 1 min and 45 min after the push: "not started" then "missing", two different lines', () => {
  const early = checksOf(evaluate(at(CASE2([]), '2026-11-11T22:25:36Z')));
  const late = checksOf(evaluate(at(CASE2([]), '2026-11-11T23:09:36Z')));
  assert.equal(early?.kind, 'not started');
  assert.equal(late?.kind, 'missing');
  assert.notEqual(early.line, late.line);
  assert.equal(checksOf(evaluate(at(CASE2([]), '2026-11-11T22:34:35Z')))?.kind, 'not started', '9 min 59 s: still not started');
  assert.equal(checksOf(evaluate(at(CASE2([]), '2026-11-11T22:34:36Z')))?.kind, 'missing', '10 min: missing');
});

test('NC16: requiredChecksAgeMin holds the whole minutes since the push, only for a missing required job with a known push time', () => {
  assert.equal(evaluate(CASE2([])).requiredChecksAgeMin, 1, 'first run 22:24:36Z, read 22:25:36Z');
  assert.equal(evaluate(CASE1([])).requiredChecksAgeMin, 44, 'first run 20:33:39Z, read 21:18:31Z: 44 min 52 s, floored');
  const commitTime = evaluate({ ...input({ runs: [], ci: [] }), headCommittedAt: '2026-11-11T22:23:51Z', nowMs: Date.parse('2026-11-11T22:25:51Z') });
  assert.equal(commitTime.requiredChecksAgeMin, 2, 'no run: the commit time');
  assert.equal(evaluate(input({ runs: [], ci: [] })).requiredChecksAgeMin, null, 'no push time');
  assert.equal(evaluate(input()).requiredChecksAgeMin, null, 'all 8 green: no missing job');
  assert.equal(evaluate(input({ ci: [...ciExcept('trivy'), ciJob('trivy', 4, { conclusion: 'skipped' })] })).requiredChecksAgeMin, null, 'skipped is not missing');
  const stacked = CASE1([]);
  stacked.pull.base = { ref: 'feat/x' };
  assert.equal(evaluate(stacked).requiredChecksAgeMin, null, 'base not main: no missing line');
  assert.equal(evaluate({ ...CASE1([]), proofGate: false }).requiredChecksAgeMin, null, 'proof gate off and no contract: no missing line');
  for (const r of [evaluate(CASE1([])), evaluate(CASE2([]))]) assert.equal(r.reasons.some((x) => /\d+ min\b/.test(x)), false, why(r));
});

test('NC-CTL1: all 8 required jobs green reads READY (Greptile head and the real case heads), with no required-checks line', () => {
  for (const [name, i] of [['default input', input()], ['case 1 head with CI', CASE1(CI_GREEN)], ['case 2 head with CI', CASE2(CI_GREEN)]]) {
    const r = evaluate(i);
    assert.equal(r.ready, true, `${name}: ${why(r)}`);
    assert.equal(checksLineOf(r), null, name);
  }
  const off = evaluate(OFF(['review:coderabbit'], { eval: { reviews: [CR_REVIEW] } }));
  assert.equal(off.ready, true, `Greptile off, CodeRabbit reviewed the head: ${why(off)}`);
});

test('NC-CTL2: a draft head with all 8 jobs green is NOT READY for the draft reason only', () => {
  const r = evaluate(routed(['review:none'], { draft: true, eval: { comments: [NONE_STATE()] } }));
  assert.ok(r.reasons.includes(RS.DRAFT_REASON), why(r));
  assert.equal(checksLineOf(r), null, why(r));
  assert.equal(r.ready, false);
});

test('NC-CTL3: a required job still running keeps the check reason it has today', () => {
  const r = evaluate(input({ ci: [...ciExcept('hooks'), ciJob('hooks', 1, { status: 'in_progress', conclusion: null })] }));
  assert.equal(r.ready, false);
  assert.ok(r.reasons.includes('check "hooks" is in_progress/null'), why(r));
});

// ---------------------------------------------------------------------------------------------
// coord-red-commit-check: the RED line of a bugfix, feature, ui or harness proof must name a commit of
// the PR that comes before the head. RED means a test that failed before the fix, so it cannot be the
// head. `commits` (oldest first, from the reader) is the PR's own commit list; [] means "not known".
// R1-R5, R6b, R15 fail on the code before the change; the others are controls that pass before and after.
// ---------------------------------------------------------------------------------------------
const PR_SHA = (c) => c.repeat(40);
const C_RED = PR_SHA('d');
const C_MID = PR_SHA('e');
const C_MAIN = PR_SHA('3');
const prCommits = (...shas) => shas.map((sha) => ({ sha }));
const redBody = (type, sha) => `${preamble(type)}${proofField(type === 'refactor' ? 'BEFORE' : 'RED', sha, 'not ok 1 - x')}\n${GREEN_F}`;
const redCheck = (type, sha, commits, over = {}) => evaluate({ ...input({ proofBody: redBody(type, sha) }), commits, ...over });
const redProblems = (r) => proofReasons(r).filter((x) => /\bRED\b/.test(x));

test('R1: RED equal to the full head gives one RED problem, the proof is invalid and READY is off', () => {
  const r = redCheck('bugfix', HEAD, prCommits(C_RED, HEAD));
  assert.equal(redProblems(r).length, 1, readyOrWhy(r));
  assert.match(redProblems(r)[0], /RED names the head commit/);
  assert.equal(r.proof.status, 'invalid');
  assert.equal(r.ready, false);
});

test('R2: RED that is a 7-character prefix of the head is the head, with a commit list and without one', () => {
  for (const commits of [prCommits(C_RED, HEAD), []]) {
    const r = redCheck('bugfix', HEAD.slice(0, 7), commits);
    assert.equal(redProblems(r).length, 1, readyOrWhy(r));
    assert.match(redProblems(r)[0], /RED names the head commit/);
  }
});

test('R3: the same rule holds for the proof types feature, ui and harness', () => {
  for (const type of ['feature', 'ui', 'harness']) {
    const r = redCheck(type, HEAD, prCommits(C_RED, HEAD));
    assert.equal(redProblems(r).length, 1, `${type}: ${readyOrWhy(r)}`);
    assert.equal(r.ready, false, type);
  }
});

test('R4: a complete commit list that does not hold the RED commit gives a membership problem that names the sha', () => {
  const r = redCheck('bugfix', C_MAIN, prCommits(C_RED, C_MID, HEAD));
  assert.equal(redProblems(r).length, 1, readyOrWhy(r));
  assert.match(redProblems(r)[0], new RegExp(`${C_MAIN}.*not a commit of this PR`));
  assert.equal(r.ready, false);
});

test('R5: the 7-character prefix of a PR commit is accepted, and so is a RED in upper case in the body', () => {
  for (const sha of [C_RED.slice(0, 7), C_RED, C_RED.toUpperCase()]) {
    const r = redCheck('bugfix', sha, prCommits(C_RED, C_MID, HEAD));
    assert.deepEqual(redProblems(r), [], `${sha}: ${readyOrWhy(r)}`);
    assert.equal(r.ready, true, `${sha}: ${readyOrWhy(r)}`);
  }
});

test('R6: a RED commit of the PR before a merge of main still passes', () => {
  const r = redCheck('bugfix', C_RED, prCommits(C_RED, C_MID, PR_SHA('4'), HEAD));
  assert.deepEqual(redProblems(r), [], readyOrWhy(r));
});

test('R6b: a RED commit that a merge of fork/main brought in is not accepted, by design', () => {
  // The PR commit list holds the PR commits only. A main commit is in the base, so it is not in the list.
  const r = redCheck('bugfix', C_MAIN, prCommits(C_RED, PR_SHA('4'), HEAD));
  assert.equal(redProblems(r).length, 1, readyOrWhy(r));
});

test('R7: an empty commit list means "not known": only the head test runs and a RED that is not the head passes', () => {
  const r = redCheck('bugfix', C_MAIN, []);
  assert.deepEqual(redProblems(r), [], readyOrWhy(r));
  assert.equal(r.ready, true, readyOrWhy(r));
});

test('R8: a list that does not hold the head gives no membership problem (a push or a read in between)', () => {
  const r = redCheck('bugfix', C_MAIN, prCommits(C_RED, C_MID));
  assert.deepEqual(redProblems(r), [], readyOrWhy(r));
});

test('R9: refactor keeps BEFORE and GREEN: a BEFORE equal to the head or not in the list gets no new problem', () => {
  for (const sha of [HEAD, C_MAIN]) {
    const r = redCheck('refactor', sha, prCommits(C_RED, HEAD));
    assert.deepEqual(proofReasons(r), [], `${sha}: ${readyOrWhy(r)}`);
  }
});

test('R10: docs, a repo outside the gate and a signed dependabot PR get no RED reason', () => {
  const docs = evaluate({ ...input({ proofBody: `${preamble('docs')}` }), commits: prCommits(C_RED, HEAD) });
  assert.deepEqual(redProblems(docs), [], readyOrWhy(docs));
  const off = redCheck('bugfix', HEAD, prCommits(C_RED, HEAD), { proofGate: false });
  assert.deepEqual(proofReasons(off), [], readyOrWhy(off));
  const dep = evaluate({ ...DEP(), pull: { ...DEP().pull, body: redBody('bugfix', HEAD) } });
  assert.equal(dep.proof.status, 'exempt', readyOrWhy(dep));
});

test('R11: no RED line, two RED lines, a RED with no sha and an undefined head give today\'s messages only and never throw', () => {
  const none = redCheck('bugfix', C_RED, prCommits(C_RED, HEAD), { pull: { ...input().pull, body: `${preamble('bugfix')}${GREEN_F}` } });
  assert.ok(proofReasons(none).some((x) => /needs a RED line/.test(x)), readyOrWhy(none));
  assert.deepEqual(redProblems(none).filter((x) => /commit of this PR|names the head/.test(x)), []);
  const two = redCheck('bugfix', C_RED, prCommits(C_RED, HEAD), { pull: { ...input().pull, body: `${preamble('bugfix')}${RED_F}\n${RED_F}\n${GREEN_F}` } });
  assert.ok(proofReasons(two).some((x) => /2 RED lines/.test(x)), readyOrWhy(two));
  assert.deepEqual(proofReasons(two).filter((x) => /commit of this PR|names the head/.test(x)), []);
  const nosha = redCheck('bugfix', C_RED, prCommits(C_RED, HEAD), { pull: { ...input().pull, body: `${preamble('bugfix')}RED: \`node --test x\`\n${fenced('not ok 1')}\n${GREEN_F}` } });
  assert.equal(proofReasons(nosha).filter((x) => /names no commit/.test(x)).length, 1, readyOrWhy(nosha));
  assert.deepEqual(proofReasons(nosha).filter((x) => /commit of this PR|names the head/.test(x)), []);
  assert.doesNotThrow(() => RS.proofProblems(RS.parseProof(redBody('bugfix', C_RED)), { head: undefined, commits: prCommits(C_RED) }));
});

test('R12: a placeholder RED command still gives only its own message, once', () => {
  const body = `${preamble('bugfix')}RED: \`<command>\` @ ${HEAD}\n${fenced('not ok 1')}\n${GREEN_F}`;
  const r = redCheck('bugfix', HEAD, prCommits(C_RED, HEAD), { pull: { ...input().pull, body } });
  assert.equal(proofReasons(r).filter((x) => /placeholder command/.test(x)).length, 1, readyOrWhy(r));
});

test('R15: the reader returns [] when the PR has more commits than it read, so 100 of 150 give no membership problem', () => {
  const node = (i) => ({ commit: { oid: PR_SHA((i % 9 + 1).toString()), author: { user: { login: 'a' } }, signature: null } });
  const hundred = Array.from({ length: 100 }, (_, i) => node(i));
  assert.deepEqual(RS.prCommitList({ totalCount: 150, nodes: hundred }), []);
  assert.equal(RS.prCommitList({ totalCount: 100, nodes: hundred }).length, 100);
  const unknown = redCheck('bugfix', PR_SHA('f'), RS.prCommitList({ totalCount: 150, nodes: hundred }));
  assert.deepEqual(redProblems(unknown), [], readyOrWhy(unknown));
});

// Card prepr-evidence-gaps, gap 3: a RED id may be written <anchor>~N when the plain id collides with a listed id.
// The anchor is a commit of the PR (the head is fine); N counts back in the PR commit list, oldest first.
test('R16: RED written <anchor>~N resolves inside the PR commit list: head~1 and a 7-character anchor pass', () => {
  const list = prCommits(C_RED, C_MID, HEAD);
  for (const sha of [`${HEAD}~1`, `${HEAD.slice(0, 7)}~1`, `${C_MID}~1`, `${HEAD}~2`]) {
    const r = redCheck('bugfix', sha, list);
    assert.deepEqual(redProblems(r), [], `${sha}: ${readyOrWhy(r)}`);
    assert.equal(r.ready, true, `${sha}: ${readyOrWhy(r)}`);
  }
});

test('R17: RED <anchor>~N that goes back past the first commit of the PR gives one problem that says so', () => {
  const r = redCheck('bugfix', `${C_MID}~2`, prCommits(C_RED, C_MID, HEAD));
  assert.equal(redProblems(r).length, 1, readyOrWhy(r));
  assert.match(redProblems(r)[0], /goes back past the first commit of this PR/);
  assert.equal(r.ready, false);
});

test('R18: RED <anchor>~N with an anchor that is not a PR commit, or ~0 on the head, gives a problem', () => {
  const list = prCommits(C_RED, C_MID, HEAD);
  const foreign = redCheck('bugfix', `${C_MAIN}~1`, list);
  assert.equal(redProblems(foreign).length, 1, readyOrWhy(foreign));
  assert.match(redProblems(foreign)[0], /not a commit of this PR/);
  const zero = redCheck('bugfix', `${HEAD}~0`, list);
  assert.equal(redProblems(zero).length, 1, readyOrWhy(zero));
  assert.match(redProblems(zero)[0], /RED names the head commit/);
});

test('R20: ~N is for the RED line only: GREEN <head>~1 is not "GREEN names the head" (CodeRabbit CLI run 1, review-status.mjs:739)', () => {
  const green = (sha) => `${preamble('bugfix')}${proofField('RED', C_RED, 'not ok 1')}\n${proofField('GREEN', sha, '# fail 0')}`;
  const bad = evaluate({ ...input({ proofBody: green(`${HEAD}~1`) }), commits: prCommits(C_RED, HEAD) });
  assert.equal(proofReasons(bad).filter((x) => /GREEN/.test(x)).length, 1, readyOrWhy(bad));
  assert.match(proofReasons(bad).join('\n'), /~N is for the RED line only/);
  assert.equal(bad.ready, false);
  const ok = evaluate({ ...input({ proofBody: green(HEAD) }), commits: prCommits(C_RED, HEAD) });
  assert.deepEqual(proofReasons(ok), [], readyOrWhy(ok));
});

test('R19: with an unknown commit list, RED <anchor>~N gives no new problem (only the head test runs, as in R7)', () => {
  const r = redCheck('bugfix', `${HEAD}~1`, []);
  assert.deepEqual(redProblems(r), [], readyOrWhy(r));
  assert.equal(r.ready, true, readyOrWhy(r));
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Card prflow-merge-head-review: a CodeRabbit review of R stands for the head H when every PR commit after R is a merge of main and the
// local-git check verifyMergeTail (review-status-merge-tail.test.mjs) found nothing. Seat rulings 2026-11-28 14:05 to 14:11.
// READY level, with the git result given as data (`carry.tail = { reasons }`; [] means the check passed). Rows:
//   MT1  a merge tail that passed carries a PR with a critical file and a risk:high label, with no CLI fix line and no line limit
//   MT2  a tail with a reason does not carry, and the reason reaches coderabbitCarryBlockers
//   MT3  no tail read (carry.tail absent) falls back to the old carry: the critical file blocks it
//   MT4  a single-parent commit after R (row d), or an unknown PR commit list, does not carry
//   MT5  the compare must start at the reviewed commit (row j: a carry never chains)
//   MT6  a Major finding in the review of R, a notice, the router not naming H and a pending status all stop a merge-tail carry
//   MT7  mergeOnlyOf lives in review-status.mjs and cr-paid.mjs still exports the same function
// ---------------------------------------------------------------------------------------------------------------------------------
const MT_MAIN = 'e'.repeat(40);
const MT_CRIT = '.claude/hooks/src/decision-gate.ts'; // a file of checkpoint.critical: the old carry never carries a PR that changes it
const MT_CMP = (over = {}) => ({
  status: 'ahead', ahead_by: 1, total_commits: 1, base_commit: { sha: OLD }, files: [{ filename: MT_CRIT, additions: 400, deletions: 400 }],
  commits: [{ sha: HEAD, parents: [{ sha: OLD }, { sha: MT_MAIN }] }], ...over,
});
const mtCarry = (over = {}) => carryOf({ compare: MT_CMP(), prFiles: [{ filename: MT_CRIT }], tail: { reasons: [] }, ...over });
const mtEval = ({ carry = mtCarry(), labels = ['review:coderabbit', 'risk:high'], commits = [{ sha: 'c'.repeat(40) }, { sha: OLD }, { sha: HEAD }], evalOver = {}, ...over } = {}) =>
  carryEval({ cli: null, labels, carry, evalOver: { commits, ...evalOver }, ...over });

test('MT1: a merge tail that passed carries a PR with a critical file and a risk:high label, with no CLI fix line and no 30-line limit', () => {
  const r = mtEval();
  assert.equal(r.ready, true, r.reasons.join('; '));
  assert.deepEqual(r.coderabbitCarried, { from: OLD, deltaLines: 0, mergeTail: true });
  assert.equal(r.coderabbitReviewedHead, false, 'the head itself was not reviewed');
  assert.equal(r.routedReviewed, true);
});

test('MT2: a tail with a reason does not carry, and the reason is listed as a carry blocker', () => {
  const r = mtEval({ carry: mtCarry({ tail: { reasons: ['the merge c5b3a19 is not the automatic merge of its parents'] } }) });
  assert.equal(r.coderabbitCarried, null);
  assert.equal(r.ready, false);
  assert.ok(r.coderabbitCarryBlockers.some((b) => /not the automatic merge/.test(b)), r.coderabbitCarryBlockers.join('; '));
});

test('MT3: with no tail read the old carry decides: a PR that changes a critical file does not carry', () => {
  const r = mtEval({ carry: carryOf({ compare: MT_CMP(), prFiles: [{ filename: MT_CRIT }] }), cli: CLI_LINE() });
  assert.equal(r.coderabbitCarried, null);
});

test('MT4: a single-parent commit after R never carries (row d), nor does an unknown PR commit list', () => {
  const F = 'f'.repeat(40);
  const cmp = MT_CMP({ total_commits: 2, commits: [{ sha: F, parents: [{ sha: OLD }] }, { sha: HEAD, parents: [{ sha: F }, { sha: MT_MAIN }] }] });
  assert.equal(mtEval({ carry: mtCarry({ compare: cmp }), commits: [{ sha: OLD }, { sha: F }, { sha: HEAD }] }).coderabbitCarried, null);
  assert.equal(mtEval({ commits: [] }).coderabbitCarried, null, 'no PR commit list');
  assert.equal(mtEval({ commits: [{ sha: OLD }] }).coderabbitCarried, null, 'no own commit after R');
});

test('MT5: the compare must start at the reviewed commit (row j): a review is never carried twice', () => {
  assert.equal(mtEval({ carry: mtCarry({ compare: MT_CMP({ base_commit: { sha: 'c'.repeat(40) } }) }) }).coderabbitCarried, null);
  assert.equal(mtEval({ carry: mtCarry({ compare: MT_CMP({ base_commit: undefined }) }) }).coderabbitCarried, null, 'no base commit read');
  assert.equal(mtEval({ carry: mtCarry({ compare: MT_CMP({ status: 'diverged' }) }) }).coderabbitCarried, null, 'R is not an ancestor of H');
});

test('MT6: a Major finding in R, a router that has not named H and a pending CodeRabbit status stop a merge-tail carry', () => {
  assert.equal(mtEval({ carry: mtCarry({ reviewComments: [{ id: 1, body: MAJOR_206 }] }) }).coderabbitCarried, null, 'a Major');
  assert.equal(mtEval({ router: false }).coderabbitCarried, null, 'no router state');
  assert.equal(mtEval({ router: OLD }).coderabbitCarried, null, 'router state names another head');
  const pending = mtEval({ input: { ...NO_GREPTILE, statuses: [{ context: 'CodeRabbit', state: 'pending', description: 'Review in progress' }] } });
  assert.equal(pending.coderabbitCarried, null, 'pending status');
});

test('MT8: the merge-tail path needs the review of R to pass the head-review test (reviewedR): delete the gate and this row fails', () => {
  const args = (reviewedR) => ({
    head: HEAD, newest: CR_OLD_REVIEW, reviewComments: [{ id: 1, body: MINOR_205 }], compare: MT_CMP(), prFiles: [{ filename: MT_CRIT }], config: REAL_CONFIG, matchGlob: matchGlobFn,
    state: { head: HEAD, class: 'r3' }, labels: ['risk:high'], cr: { status: 'success' }, body: '', tail: { reasons: [] }, commits: [{ sha: OLD }, { sha: HEAD }], reviewedR,
  });
  assert.deepEqual(RS.carryBlockers(args(true)), [], 'with the gate open the tail carries (r3, risk:high and a critical file are skipped on this path)');
  assert.deepEqual(RS.carryBlockers(args(false)), ['the review of the earlier commit is not a CodeRabbit review of that commit']);
});

test('MT9: a failed tail never turns the cr-fix advice into the paid-review advice (critic finding 1)', () => {
  const small = MT_CMP({ files: [{ filename: 'scripts/x.mjs', additions: 5, deletions: 0 }] });
  const tail = { reasons: ['the merge c5b3a19 is not the automatic merge of its parents'] };
  const r = carryEval({ cli: null, carry: carryOf({ compare: small, tail }), evalOver: { commits: [{ sha: OLD }, { sha: HEAD }] } });
  assert.equal(r.ready, false);
  assert.equal(r.reasons.find((x) => CARRY_REASON.test(x)), RS.noReviewCliReason(r.pr), 'only the CLI fix line is missing on the old path: say cr-fix, never "post @coderabbitai review"');
});

test('MT7: mergeOnlyOf lives in review-status.mjs and cr-paid.mjs still exports the same function', async () => {
  const paid = await import('./cr-paid.mjs');
  assert.equal(typeof RS.mergeOnlyOf, 'function', 'review-status.mjs must export mergeOnlyOf');
  assert.equal(paid.mergeOnlyOf, RS.mergeOnlyOf);
});

// Lane app-pr-ready-land, PR 1 (seat ruling 2026-11-30 13:58). A repo that is not the CCv3 repo gets its reviewer rule from
// appRepos["owner/name"].reviewers in the CCv3 checkout's review-router.config.json (never from the PR): `none` or Greptile (the default).
const SCRATCH = 'Rev4nchist/factory-scratch-check';
const appInput = (over = {}) => ({ ...input({ runs: [], ci: [APP_CHECKS], prBody: 'Summary text.', ...over.input }), proofGate: false, appContract: APP_OK, ...over.top });

test('AR1: appReviewersOf says none only for a listed non-CCv3 repo with the literal value none; every other case is greptile', () => {
  assert.equal(typeof RS.appReviewersOf, 'function', 'review-status.mjs must export appReviewersOf');
  const cfg = (v) => ({ appRepos: { 'rev4nchist/factory-scratch-check': { reviewers: v } } });
  assert.equal(RS.appReviewersOf(cfg('none'), SCRATCH), 'none');
  assert.equal(RS.appReviewersOf(cfg('none'), 'REV4NCHIST/Factory-Scratch-Check'), 'none', 'the repo name is matched without case');
  for (const v of ['greptile', 'coderabbit', 'None', ' none', '', null, undefined, true, 0, ['none']]) assert.equal(RS.appReviewersOf(cfg(v), SCRATCH), 'greptile', `value ${JSON.stringify(v)} fails closed`);
  for (const c of [undefined, null, {}, { appRepos: null }, { appRepos: [] }, { appRepos: 'none' }, { appRepos: { other: { reviewers: 'none' } } }]) assert.equal(RS.appReviewersOf(c, SCRATCH), 'greptile', `config ${JSON.stringify(c)} fails closed`);
  assert.equal(RS.appReviewersOf({ appRepos: { 'o/r': { reviewers: 'none' }, 'O/R': { reviewers: 'greptile' } } }, 'o/r'), 'greptile', 'two spellings of one repo fail closed');
  assert.equal(RS.appReviewersOf(cfg('none'), 'Rev4nchist/Continuous-Claude-v3'), 'greptile', 'the CCv3 repo never takes the app rule');
  assert.equal(RS.appReviewersOf({ appRepos: { 'rev4nchist/continuous-claude-v3': { reviewers: 'none' } } }, 'Rev4nchist/Continuous-Claude-v3'), 'greptile', 'not even when the config lists it');
});

test('AR2: an app repo with reviewers none needs no bot: no Greptile reason and routing.required is empty (breaks if evaluate ignores appReviewers)', () => {
  const r = evaluate(appInput({ top: { appReviewers: 'none' } }));
  assert.deepEqual(r.routing.required, []);
  assert.equal(r.routing.source, 'app-config');
  assert.ok(!r.reasons.some((x) => /Greptile/.test(x)), r.reasons.join('; '));
  assert.equal(r.ready, true, r.reasons.join('; '));
});

test('AR3: an app repo with no appReviewers value keeps Greptile required, as before (control)', () => {
  const r = evaluate(appInput());
  assert.deepEqual(r.routing.required, ['greptile']);
  assert.equal(r.ready, false);
  assert.ok(r.reasons.some((x) => /no Greptile check on the head/.test(x)), r.reasons.join('; '));
});

test('AR4: appReviewers none does not relax the CCv3 repo (proofGate true) (breaks if the rule is not tied to a non-CCv3 repo)', () => {
  const r = evaluate({ ...input({ runs: [], prBody: 'Summary text.' }), appReviewers: 'none' });
  assert.deepEqual(r.routing.required, ['greptile']);
  assert.equal(r.ready, false);
});

test('AR5: appReviewers none still keeps every other READY reason (a draft, an unresolved thread)', () => {
  const draft = evaluate(appInput({ top: { appReviewers: 'none', pull: { ...appInput().pull, draft: true } } }));
  assert.equal(draft.ready, false);
  assert.ok(draft.reasons.some((x) => /draft/i.test(x)), draft.reasons.join('; '));
  const open = evaluate(appInput({ top: { appReviewers: 'none', threads: [{ isResolved: false }] } }));
  assert.equal(open.ready, false);
});

// ---------- card re-gate-ready-a: READY from the engine record (report-only by default) ----------
// evaluate gets an optional `engine` input: { records, pinnedRunIds, ledgerIds, reportOnly }. null or absent = the old behaviour and localReview null.
// A record counts only when: status ok, coverage complete, trusted true, not in the sweep pinned list, cursorRunId in the cursor ledger,
// engineMainSha a 40-hex sha, head equal to the PR head, not a shadow record, not selfCheck, and not 0 files on a risk:high PR.
// Open Majors are recomputed over the accepted records only. They block READY only when reportOnly is false.

const ER_SHA = 'd'.repeat(40);
const erRecord = (over = {}) => ({
  runId: 'r1', head: HEAD, branch: 'feat/x', status: 'ok', trusted: true, coverage: { selected: 3, complete: true },
  cursorRunId: 'cur-1', engineMainSha: ER_SHA, findings: [], ts: '2026-12-01T12:00:00.000Z', ...over,
});
const erEngine = (records, over = {}) => ({ records, pinnedRunIds: [], ledgerIds: ['cur-1', 'cur-2'], reportOnly: true, ...over });
const erEval = (engine, top = {}) => evaluate({ ...input(), engine, ...top });
const erMajor = (id = 'f1') => ({ id, severity: 'major', status: 'open', confidence: 4, title: 't', file: 'a.mjs', line: 1 });
const erReasons = (r) => r.reasons.filter((x) => /engine/i.test(x));

test('ER1: no engine input keeps the old result and gives localReview null', () => {
  const r = evaluate(input());
  assert.equal(r.ready, true);
  assert.equal(r.localReview, null);
  assert.equal(erEval(null).localReview, null);
});

test('ER2: record missing: report-only says so and refuses nothing; enforce mode refuses', () => {
  const soft = erEval(erEngine([]));
  assert.equal(soft.ready, true);
  assert.equal(soft.localReview.state, 'missing');
  assert.equal(soft.localReview.reportOnly, true);
  assert.deepEqual(erReasons(soft), []);
  const hard = erEval(erEngine([], { reportOnly: false }));
  assert.equal(hard.ready, false);
  assert.ok(erReasons(hard).some((x) => /no trusted engine record/.test(x)), hard.reasons.join('; '));
});

test('ER3: an accepted record is read: state ok, its runId and engineMainSha, no Major, READY in both modes', () => {
  for (const reportOnly of [true, false]) {
    const r = erEval(erEngine([erRecord()], { reportOnly }));
    assert.equal(r.ready, true, `reportOnly ${reportOnly}: ${r.reasons.join('; ')}`);
    assert.equal(r.localReview.state, 'ok');
    assert.equal(r.localReview.runId, 'r1');
    assert.equal(r.localReview.engineMainSha, ER_SHA);
    assert.equal(r.localReview.majorsOpen, 0);
  }
});

const ER_REFUSED = {
  'a record of another head (stale SHA)': { head: OLD },
  'a shadow record': { source: 'shadow' },
  'an untrusted record': { trusted: false },
  'a selfCheck record': { selfCheck: true },
  'a failed run': { status: 'failed' },
  'an incomplete coverage': { coverage: { selected: 3, complete: false } },
  'no cursorRunId': { cursorRunId: undefined },
  'a cursorRunId the ledger does not hold': { cursorRunId: 'cur-unknown' },
  'no engineMainSha': { engineMainSha: undefined },
  'a short engineMainSha': { engineMainSha: 'abc123' },
};
for (const [label, over] of Object.entries(ER_REFUSED)) {
  test(`ER4: ${label} is refused: record missing, one ignored line, and enforce mode blocks`, () => {
    const soft = erEval(erEngine([erRecord(over)]));
    assert.equal(soft.localReview.state, 'missing');
    assert.equal(soft.localReview.ignored.length, 1);
    assert.equal(typeof soft.localReview.ignored[0].why, 'string');
    assert.equal(erEval(erEngine([erRecord(over)], { reportOnly: false })).ready, false);
  });
}

test('ER5: a pinned-copy record is never read: with a trusted record READY reads the trusted one; with only the pinned one the record is missing', () => {
  const pinned = erRecord({ runId: 'p1', cursorRunId: 'cur-1', ts: '2026-12-01T13:00:00.000Z' });
  const live = erRecord({ runId: 'r2', cursorRunId: 'cur-2', ts: '2026-12-01T11:00:00.000Z' });
  const both = erEval(erEngine([pinned, live], { pinnedRunIds: ['p1'] }));
  assert.equal(both.localReview.state, 'ok');
  assert.equal(both.localReview.runId, 'r2', 'the newer record is pinned, so the older trusted record is the one read');
  assert.ok(both.localReview.ignored.some((i) => i.runId === 'p1' && /pinned/.test(i.why)), JSON.stringify(both.localReview.ignored));
  const only = erEval(erEngine([pinned], { pinnedRunIds: ['p1'], reportOnly: false }));
  assert.equal(only.localReview.state, 'missing');
  assert.equal(only.ready, false);
});

test('ER6: the newest accepted record is the one named', () => {
  const older = erRecord({ runId: 'r1', ts: '2026-12-01T10:00:00.000Z' });
  const newer = erRecord({ runId: 'r2', cursorRunId: 'cur-2', ts: '2026-12-01T12:00:00.000Z' });
  assert.equal(erEval(erEngine([newer, older])).localReview.runId, 'r2');
});

test('ER7: an open Major is reported in report-only mode (READY stays) and blocks in enforce mode', () => {
  const rec = erRecord({ findings: [erMajor()] });
  const soft = erEval(erEngine([rec]));
  assert.equal(soft.ready, true);
  assert.equal(soft.localReview.majorsOpen, 1);
  assert.deepEqual(erReasons(soft), []);
  const hard = erEval(erEngine([rec], { reportOnly: false }));
  assert.equal(hard.ready, false);
  assert.ok(erReasons(hard).some((x) => /open Major/.test(x)), hard.reasons.join('; '));
});

test('ER8: Majors are recomputed over the accepted records only (an untrusted record cannot block); an older accepted run keeps its Major (union)', () => {
  const clean = erRecord({ runId: 'r2', cursorRunId: 'cur-2', ts: '2026-12-01T12:00:00.000Z' });
  const untrustedMajor = erRecord({ runId: 'r3', trusted: false, findings: [erMajor('x1')], ts: '2026-12-01T13:00:00.000Z' });
  const a = erEval(erEngine([clean, untrustedMajor], { reportOnly: false }));
  assert.equal(a.localReview.majorsOpen, 0);
  assert.equal(a.ready, true, a.reasons.join('; '));
  const olderMajor = erRecord({ runId: 'r1', findings: [erMajor('y1')], ts: '2026-12-01T10:00:00.000Z' });
  const b = erEval(erEngine([olderMajor, clean], { reportOnly: false }));
  assert.equal(b.localReview.majorsOpen, 1, 'a re-run cannot erase an earlier Major');
  assert.equal(b.ready, false);
});

test('ER9: a record over 0 files on a risk:high PR is refused; over 0 files with no label it is accepted', () => {
  const zero = erRecord({ coverage: { selected: 0, complete: true } });
  const high = { pull: { ...input().pull, labels: [{ name: 'risk:high' }] } };
  const refused = erEval(erEngine([zero]), high);
  assert.equal(refused.localReview.state, 'missing');
  assert.ok(refused.localReview.ignored.some((i) => /0 files/.test(i.why)), JSON.stringify(refused.localReview.ignored));
  assert.equal(erEval(erEngine([zero])).localReview.state, 'ok');
  assert.equal(erEval(erEngine([erRecord()]), high).localReview.state, 'ok');
});

test('ER10: engineReportOnlyOf reads engine_gate.report_only; anything but the boolean false means true (fail safe)', () => {
  assert.equal(RS.engineReportOnlyOf({ engine_gate: { report_only: false } }), false);
  assert.equal(RS.engineReportOnlyOf({ engine_gate: { report_only: true } }), true);
  for (const bad of [undefined, null, {}, { engine_gate: {} }, { engine_gate: { report_only: 'false' } }, { engine_gate: { report_only: 0 } }, { engine_gate: null }]) {
    assert.equal(RS.engineReportOnlyOf(bad), true, JSON.stringify(bad));
  }
  const live = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'review-router.config.json'), 'utf8'));
  assert.equal(RS.engineReportOnlyOf(live), true, 'the live config stays report-only');
});

// The live reader: records at the head, the sweep's pinned list and the cursor ledger, from folders named by the environment.
import { mkdirSync as erMkdir } from 'node:fs';

function erState(over = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'er-state-'));
  const env = { LOCAL_REVIEW_STATE_DIR: root, CURSOR_REVIEW_LEDGER: path.join(root, 'ledger.jsonl') };
  const rec = erRecord(over.record);
  erMkdir(path.join(root, 'feat-x', HEAD), { recursive: true });
  writeFileSync(path.join(root, 'feat-x', HEAD, `${rec.runId}.json`), JSON.stringify(rec));
  writeFileSync(path.join(root, 'feat-x', HEAD, `${rec.runId}.trace.json`), '{"not":"a record"}');
  if (over.ledger !== null) writeFileSync(env.CURSOR_REVIEW_LEDGER, over.ledger ?? `${JSON.stringify({ phase: 'start', id: 'cur-1' })}\nthis line is damaged {\n${JSON.stringify({ phase: 'end', id: 'cur-9' })}\n`);
  if (over.pinned !== null) {
    erMkdir(path.join(root, 'cli-pairs'), { recursive: true });
    writeFileSync(path.join(root, 'cli-pairs', 'sweep-runs.jsonl'), over.pinned ?? `${JSON.stringify({ runId: 'p1', pinned: true })}\n${JSON.stringify({ runId: 'r5', pinned: false })}\n`);
  }
  return { root, env };
}

test('ER11: readEngineInput reads the records at the head (trace files skipped), the pinned run ids and the ledger ids; a damaged ledger line is skipped', () => {
  const { root, env } = erState();
  try {
    const got = RS.readEngineInput({ branch: 'feat/x', head: HEAD, env });
    assert.deepEqual(got.records.map((r) => r.runId), ['r1']);
    assert.deepEqual(got.pinnedRunIds, ['p1']);
    assert.deepEqual([...got.ledgerIds].sort(), ['cur-1', 'cur-9']);
    const r = erEval({ ...got, reportOnly: false });
    assert.equal(r.localReview.state, 'ok');
    assert.equal(r.ready, true, r.reasons.join('; '));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ER12: no folders and no files give empty lists (a head with no run is "record missing", not an error)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'er-empty-'));
  try {
    const got = RS.readEngineInput({ branch: 'feat/x', head: HEAD, env: { LOCAL_REVIEW_STATE_DIR: root, CURSOR_REVIEW_LEDGER: path.join(root, 'none.jsonl') } });
    assert.deepEqual({ records: got.records, pinnedRunIds: got.pinnedRunIds, ledgerIds: [...got.ledgerIds] }, { records: [], pinnedRunIds: [], ledgerIds: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ER13: a pinned list that exists but cannot be read throws (fail closed: the caller then reads no record)', () => {
  const { root, env } = erState({ pinned: `${JSON.stringify({ runId: 'p1', pinned: true })}\nnot json at all\n` });
  try {
    assert.throws(() => RS.readEngineInput({ branch: 'feat/x', head: HEAD, env }), /sweep-runs/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ER14: the CLI --fixture path carries the engine input and prints localReview in JSON', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'er-cli-'));
  try {
    const file = path.join(dir, 'fixture.json');
    writeFileSync(file, JSON.stringify({ ...input(), engine: erEngine([erRecord({ findings: [erMajor()] })], { reportOnly: false }) }));
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'review-status.mjs');
    const out = spawnSync(process.execPath, [script, '--fixture', file, '--json'], { encoding: 'utf8' });
    const json = JSON.parse(out.stdout);
    assert.equal(json.localReview.state, 'ok');
    assert.equal(json.localReview.majorsOpen, 1);
    assert.equal(json.ready, false);
    assert.ok(json.reasons.some((x) => /open Major/.test(x)), json.reasons.join('; '));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// review-status.mjs keeps a small copy of three rules of local-review/record.mjs (an import would widen the import closure of land-none-check.mjs).
// This row pins the copy: if record.mjs changes its state root, its branch folder name, its record list or its open-Major rule, it fails here.
import { listRecords as erListRecords, majorsOpen as erMajorsOpen, stateRoot as erStateRoot, branchSlug as erBranchSlug } from './local-review/record.mjs';

test('ER15: the copy of the record.mjs rules in review-status.mjs agrees with record.mjs: state root, branch folder, record list, open Majors', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'er-drift-'));
  const env = { LOCAL_REVIEW_STATE_DIR: root, CURSOR_REVIEW_LEDGER: path.join(root, 'none.jsonl') };
  try {
    assert.equal(erStateRoot({ env }), root, 'the state root comes from LOCAL_REVIEW_STATE_DIR');
    for (const branch of ['feat/x', 'feat/a b', 'weird:name*', 're/re-gate-ready-a']) {
      const dir = path.join(root, erBranchSlug(branch), HEAD);
      erMkdir(dir, { recursive: true });
      writeFileSync(path.join(dir, 'r1.json'), JSON.stringify(erRecord({ runId: 'r1', branch })));
      writeFileSync(path.join(dir, 'r2.json'), JSON.stringify(erRecord({ runId: 'r2', branch })));
      writeFileSync(path.join(dir, 'r2.trace.json'), '{}');
      writeFileSync(path.join(dir, 'broken.json'), 'not json');
      const theirs = erListRecords({ branch, head: HEAD }, { env }).records.map((r) => r.record.runId);
      const ours = RS.readEngineInput({ branch, head: HEAD, env }).records.map((r) => r.runId);
      assert.deepEqual(ours, theirs, `branch ${branch}`);
      assert.deepEqual(ours, ['r1', 'r2']);
    }
    assert.throws(() => erBranchSlug('a/../b'));
    assert.throws(() => RS.readEngineInput({ branch: 'a/../b', head: HEAD, env }));
    assert.throws(() => RS.readEngineInput({ branch: 'feat/x', head: 'abc', env }));
    const findings = [
      { id: 'a', severity: 'major' }, { id: 'b', severity: 'critical', confidence: 2 }, { id: 'c', severity: 'minor' }, { id: 'd', severity: 'major', status: 'fixed' },
      { id: 'e', severity: 'major', confidence: 'x' }, { severity: 'critical', file: 'f', line: 2, title: 't' }, { severity: 'critical', file: 'f', line: 2, title: 't' },
      { id: 'a', severity: 'major', confidence: 5 },
    ];
    const rec = erRecord({ findings });
    assert.equal(RS.engineEvidence({ records: [rec], head: HEAD, ledgerIds: ['cur-1'] }).majorsOpen, erMajorsOpen([rec]).length);
    assert.equal(erMajorsOpen([rec]).length, 3, 'a, e (no usable confidence counts as 3) and the finding with no id');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Card review-record-checks (seat PLAN GO 2026-12-06): two checks before engine_gate.report_only turns false.
// (a) a record with no findings array is refused. (b) a head the sweep marked as started with a pinned copy keeps only the records that a
// finish line names: a crash between the engine's record write and the sweep's finish line leaves a pinned-copy record that READY must not read.
const ER_NO_FINDINGS = {
  'findings missing': undefined, 'findings null': null, 'findings an object': { id: 'f1' }, 'findings a string': 'none', 'findings a number': 0,
};
for (const [label, value] of Object.entries(ER_NO_FINDINGS)) {
  test(`ER16: a record with ${label} is refused: record missing, the reason names the findings array, enforce mode blocks`, () => {
    const soft = erEval(erEngine([erRecord({ findings: value })]));
    assert.equal(soft.localReview.state, 'missing');
    assert.equal(soft.localReview.ignored.length, 1);
    assert.match(soft.localReview.ignored[0].why, /findings array/);
    assert.equal(erEval(erEngine([erRecord({ findings: value })], { reportOnly: false })).ready, false);
  });
}

test('ER17: a head with a pinned start mark keeps only the records a finish line names (fail closed); another head and a finished run are not touched', () => {
  const unfinished = erEval(erEngine([erRecord()], { startHeads: [HEAD], finishedRunIds: [] }));
  assert.equal(unfinished.localReview.state, 'missing');
  assert.match(unfinished.localReview.ignored[0].why, /no finished list line/);
  assert.equal(erEval(erEngine([erRecord()], { startHeads: [HEAD], finishedRunIds: [], reportOnly: false })).ready, false);
  assert.equal(erEval(erEngine([erRecord()], { startHeads: [HEAD.toUpperCase()], finishedRunIds: [] })).localReview.state, 'missing', 'the head compares in lower case');
  assert.equal(erEval(erEngine([erRecord()], { startHeads: [HEAD], finishedRunIds: ['r1'] })).localReview.state, 'ok');
  assert.equal(erEval(erEngine([erRecord()], { startHeads: [OLD], finishedRunIds: [] })).localReview.state, 'ok');
  assert.equal(erEval(erEngine([erRecord()])).localReview.state, 'ok', 'no start mark input: the old result');
});

test('ER18: readEngineInput reads the start marks and the finish line run ids; a pinned sweep line with no runId is never a pinned run id', () => {
  const { root, env } = erState({ pinned: `${JSON.stringify({ runId: 'p1', pinned: true })}\n${JSON.stringify({ runId: null, pinned: true })}\n${JSON.stringify({ runId: 'r5', pinned: false })}\n` });
  try {
    writeFileSync(path.join(root, 'cli-pairs', 'sweep-starts.jsonl'), `${JSON.stringify({ v: 1, pinned: true, pr: 1, head: HEAD, engineSha: ER_SHA })}\n${JSON.stringify({ v: 1, pinned: true, pr: 2, head: OLD, engineSha: ER_SHA })}\n`);
    const got = RS.readEngineInput({ branch: 'feat/x', head: HEAD, env });
    assert.deepEqual(got.pinnedRunIds, ['p1'], 'the runId-null line is not a run id');
    assert.deepEqual([...got.startHeads].sort(), [OLD, HEAD].sort());
    assert.deepEqual([...got.finishedRunIds].sort(), ['p1', 'r5']);
    const crashed = erEval({ ...got, reportOnly: false });
    assert.equal(crashed.localReview.state, 'missing', 'r1 is at a marked head and no finish line names it');
    assert.equal(crashed.ready, false);
    const finished = erEval({ ...got, finishedRunIds: [...got.finishedRunIds, 'r1'], reportOnly: false });
    assert.equal(finished.localReview.state, 'ok');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ER19: a start mark file with a line that cannot be read throws (fail closed, as the sweep list does); no start file means no marks', () => {
  const none = erState();
  try {
    assert.deepEqual([...RS.readEngineInput({ branch: 'feat/x', head: HEAD, env: none.env }).startHeads], []);
  } finally { rmSync(none.root, { recursive: true, force: true }); }
  const { root, env } = erState();
  try {
    writeFileSync(path.join(root, 'cli-pairs', 'sweep-starts.jsonl'), `${JSON.stringify({ v: 1, pinned: true, head: HEAD })}\nnot json at all\n`);
    assert.throws(() => RS.readEngineInput({ branch: 'feat/x', head: HEAD, env }), /sweep-starts/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ER20: a record that is listed always has its start mark visible: a sweep that writes mark and record while the reader runs cannot leave a half record that counts', () => {
  // The sweep writes the mark, then the engine writes the record. readEngineInput reads three places. The plant happens at the THIRD read of the
  // state root (the env getter counts them), the moment between the reader's second and third place. Breaks when the marks are read before the records:
  // the mark read is then already done and empty, the record is listed afterwards, and it counts with no mark.
  const root = mkdtempSync(path.join(tmpdir(), 'er-race-'));
  let reads = 0;
  const plant = () => {
    erMkdir(path.join(root, 'cli-pairs'), { recursive: true });
    writeFileSync(path.join(root, 'cli-pairs', 'sweep-starts.jsonl'), `${JSON.stringify({ v: 1, pinned: true, pr: 1, head: HEAD, engineSha: ER_SHA })}\n`);
    erMkdir(path.join(root, 'feat-x', HEAD), { recursive: true });
    writeFileSync(path.join(root, 'feat-x', HEAD, 'r9.json'), JSON.stringify(erRecord({ runId: 'r9' })));
  };
  const env = { CURSOR_REVIEW_LEDGER: path.join(root, 'none.jsonl'), get LOCAL_REVIEW_STATE_DIR() { reads += 1; if (reads === 3) plant(); return root; } };
  try {
    const got = RS.readEngineInput({ branch: 'feat/x', head: HEAD, env });
    assert.equal(reads, 3, 'three reads of the state root: the test counts them');
    const listed = got.records.map((r) => r.runId);
    assert.ok(listed.length === 0 || [...got.startHeads].includes(HEAD), `listed ${JSON.stringify(listed)} but the start marks read are ${JSON.stringify([...got.startHeads])}`);
    const ready = erEval({ ...got, reportOnly: false });
    assert.ok(ready.localReview.state === 'missing', 'the half record does not count at READY');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Lane app-pr-ready-land, PR 2 (seat ruling 2026-12-02). The app reviewer rule is read from the PRIMARY checkout's main branch
// (through the git common dir), never from the running script's own folder: a PR worktree must not lower its own bar.
function arGit(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const arConfig = (v) => JSON.stringify({ appRepos: { 'rev4nchist/factory-scratch-check': { reviewers: v } } });
function arFixture(mainConfigText, branchConfigText) {
  const root = mkdtempSync(path.join(tmpdir(), 'ar-main-'));
  const primary = path.join(root, 'primary');
  arGit(root, 'init', '-q', '-b', 'main', primary);
  if (mainConfigText !== null) writeFileSync(path.join(primary, 'review-router.config.json'), mainConfigText);
  else writeFileSync(path.join(primary, 'README.md'), 'x');
  arGit(primary, 'add', '-A');
  arGit(primary, 'commit', '-q', '-m', 'init');
  const wt = path.join(root, 'wt');
  arGit(primary, 'worktree', 'add', '-q', '-b', 'feat', wt);
  if (branchConfigText !== null) {
    writeFileSync(path.join(wt, 'review-router.config.json'), branchConfigText);
    arGit(wt, 'add', '-A');
    arGit(wt, 'commit', '-q', '-m', 'branch config');
  }
  return { root, primary, wt };
}

test('AM1: the app reviewer rule comes from main of the primary checkout, not from the worktree the script runs in', () => {
  assert.equal(typeof RS.appReviewersFromMain, 'function', 'review-status.mjs must export appReviewersFromMain');
  const a = arFixture(arConfig('greptile'), arConfig('none'));
  try {
    assert.equal(RS.appReviewersFromMain(SCRATCH, a.wt), 'greptile', 'a branch config that says none must not lower the bar');
    assert.equal(RS.appReviewersFromMain(SCRATCH, a.primary), 'greptile');
  } finally { rmSync(a.root, { recursive: true, force: true }); }
  const b = arFixture(arConfig('none'), arConfig('greptile'));
  try {
    assert.equal(RS.appReviewersFromMain(SCRATCH, b.wt), 'none', 'main says none: the branch copy that says greptile does not matter');
  } finally { rmSync(b.root, { recursive: true, force: true }); }
});

test('AM2: every read problem gives greptile (not a git folder, no config on main, bad JSON on main, no main branch)', () => {
  assert.equal(typeof RS.appReviewersFromMain, 'function', 'review-status.mjs must export appReviewersFromMain');
  const notGit = mkdtempSync(path.join(tmpdir(), 'ar-nogit-'));
  const noCfg = arFixture(null, arConfig('none'));
  const badJson = arFixture('{ not json', arConfig('none'));
  const noMain = arFixture(arConfig('none'), null);
  try {
    arGit(noMain.primary, 'branch', '-m', 'main', 'trunk');
    assert.equal(RS.appReviewersFromMain(SCRATCH, notGit), 'greptile', 'not a git folder');
    assert.equal(RS.appReviewersFromMain(SCRATCH, noCfg.wt), 'greptile', 'main has no config, the branch has one that says none');
    assert.equal(RS.appReviewersFromMain(SCRATCH, badJson.wt), 'greptile', 'bad JSON on main');
    assert.equal(RS.appReviewersFromMain(SCRATCH, noMain.wt), 'greptile', 'no main branch');
  } finally { for (const f of [noCfg, badJson, noMain]) rmSync(f.root, { recursive: true, force: true }); rmSync(notGit, { recursive: true, force: true }); }
});

test('AM3: the CCv3 repo never takes the app rule, even when main lists it', () => {
  assert.equal(typeof RS.appReviewersFromMain, 'function', 'review-status.mjs must export appReviewersFromMain');
  const f = arFixture(JSON.stringify({ appRepos: { 'rev4nchist/continuous-claude-v3': { reviewers: 'none' } } }), null);
  try {
    assert.equal(RS.appReviewersFromMain('Rev4nchist/Continuous-Claude-v3', f.wt), 'greptile');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('AM4: the committed review-router.config.json lists the scratch repo and logtally and nothing else, and both need no review bot (Dave: tap 2026-12-02 for the scratch repo, typed 2026-12-27 for logtally; breaks if an entry is dropped, added or changed)', () => {
  const cfg = JSON.parse(readFileSync(new URL('../../review-router.config.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(cfg.appRepos), ['rev4nchist/factory-scratch-check', 'rev4nchist/logtally'], 'the two app repos and no other');
  assert.deepEqual(RS.appContractOf(cfg, 'Rev4nchist/logtally'), {
    contract: { remote: 'origin', required_checks: ['checks', 'gitleaks'], reviewers: 'none', cli_review: false, migrations: 'none' },
    problem: null,
  });
  assert.equal(RS.appReviewersOf(cfg, 'Rev4nchist/logtally'), 'none', 'the pull requests of logtally wait for no Greptile score');
  assert.equal(RS.appReviewersOf(cfg, 'Rev4nchist/Factory-Scratch-Check'), 'none');
  assert.equal(RS.appReviewersOf(cfg, 'Rev4nchist/Continuous-Claude-v3'), 'greptile', 'the CCv3 repo keeps Greptile');
  assert.equal(RS.appReviewersOf(cfg, 'someone/else'), 'greptile', 'an unlisted repo keeps Greptile');
});

// Card factory-repo-contract: the whole appRepos entry is one contract, validated on load.
const fcConfig = (entry, key = 'rev4nchist/factory-scratch-check') => ({ appRepos: { [key]: entry } });
const FC_MIGRATIONS = { dir: 'supabase/migrations', db_url_env: 'APP_DB_URL', applied_table: 'public.__migrations' };

test('FC5: appContractOf returns a full valid entry, with migrations none or a folder rule', () => {
  for (const migrations of ['none', FC_MIGRATIONS]) {
    const entry = { ...APP_ENTRY, migrations };
    assert.deepEqual(RS.appContractOf(fcConfig(entry), SCRATCH), { contract: entry, problem: null });
  }
});

test('FC6: appContractOf refuses every bad shape with a problem text and no contract', () => {
  const without = (k) => Object.fromEntries(Object.entries(APP_ENTRY).filter(([n]) => n !== k));
  const bad = [
    ...Object.keys(APP_ENTRY).map((k) => [`no ${k}`, without(k)]),
    ['unknown key', { ...APP_ENTRY, required_check: ['checks'] }],
    ...['', '-x', 'a b', 'a/b', 7].map((v) => [`remote ${v}`, { ...APP_ENTRY, remote: v }]),
    ...[[], 'checks', ['checks', 'checks'], [' '], [1]].map((v) => [`required_checks ${JSON.stringify(v)}`, { ...APP_ENTRY, required_checks: v }]),
    ['reviewers', { ...APP_ENTRY, reviewers: 'coderabbit' }],
    ['cli_review', { ...APP_ENTRY, cli_review: 'false' }],
    ...[null, {}, 'None', { ...FC_MIGRATIONS, dir: '../x' }, { ...FC_MIGRATIONS, dir: '/abs' }, { ...FC_MIGRATIONS, db_url_env: 'CONTINUOUS_CLAUDE_DB_URL' },
      { ...FC_MIGRATIONS, db_url_env: 'postgresql://u@h/db' }, { ...FC_MIGRATIONS, applied_table: 'a; drop' }, { ...FC_MIGRATIONS, extra: 1 }]
      .map((v) => [`migrations ${JSON.stringify(v)}`, { ...APP_ENTRY, migrations: v }]),
    ['entry is a list', []],
  ];
  for (const [what, entry] of bad) {
    const got = RS.appContractOf(fcConfig(entry), SCRATCH);
    assert.equal(got.contract, null, what);
    assert.ok(typeof got.problem === 'string' && got.problem.length > 0, what);
  }
  for (const config of [null, {}, { appRepos: [] }, { appRepos: { 'o/r': APP_ENTRY, 'O/R': APP_ENTRY } }]) assert.equal(RS.appContractOf(config, 'o/r').contract, null, JSON.stringify(config));
  const ccv3 = 'Rev4nchist/Continuous-Claude-v3';
  assert.equal(RS.appContractOf(fcConfig(APP_ENTRY, ccv3.toLowerCase()), ccv3).contract, null, 'the CCv3 repo has no app contract');
});

test('FC7: appContractFromMain reads main of the primary checkout, never the branch, and every read problem gives no contract', () => {
  const text = (remote) => JSON.stringify(fcConfig({ ...APP_ENTRY, remote }));
  const f = arFixture(text('origin'), text('evil'));
  const notGit = mkdtempSync(path.join(tmpdir(), 'fc-nogit-'));
  try {
    assert.equal(RS.appContractFromMain(SCRATCH, f.wt).contract?.remote, 'origin');
    assert.equal(RS.appContractFromMain(SCRATCH, notGit).contract, null);
  } finally { rmSync(f.root, { recursive: true, force: true }); rmSync(notGit, { recursive: true, force: true }); }
});

test('FC8: the committed config gives the scratch repo a valid contract that matches the factory CI jobs', () => {
  const cfg = JSON.parse(readFileSync(new URL('../../review-router.config.json', import.meta.url), 'utf8'));
  const got = RS.appContractOf(cfg, SCRATCH);
  assert.equal(got.problem, null);
  assert.equal(got.contract.remote, 'origin');
  assert.deepEqual(got.contract.required_checks, ['checks', 'gitleaks']);
});

test('ER21: reader readEngineInput: a via:"pre-pr" finish line names its run (finishedRunIds) and is never a pinned run, so a shadow record at a head with a start mark counts', () => {
  const line = { v: 1, ts: '2026-12-06T20:00:00.000Z', pr: null, kind: 'pre-pr', head: HEAD, runId: 'r1', status: 'ok', counted: false, engineSha: ER_SHA, audit: 'not-run', pinned: false, via: 'pre-pr' };
  const { root, env } = erState({ pinned: `${JSON.stringify(line)}\n` });
  try {
    writeFileSync(path.join(root, 'cli-pairs', 'sweep-starts.jsonl'), `${JSON.stringify({ v: 1, pinned: true, pr: 1, head: HEAD, engineSha: ER_SHA })}\n`);
    const got = RS.readEngineInput({ branch: 'feat/x', head: HEAD, env });
    assert.deepEqual(got.pinnedRunIds, []);
    assert.deepEqual([...got.finishedRunIds], ['r1']);
    assert.deepEqual([...got.startHeads], [HEAD]);
    const r = erEval({ ...got, reportOnly: false });
    assert.equal(r.localReview.state, 'ok', JSON.stringify(r.localReview.ignored));
    assert.equal(r.localReview.runId, 'r1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
