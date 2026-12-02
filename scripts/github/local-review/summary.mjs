// One engine summary comment per head SHA (lane re-gate-summary-sample).
// renderSummary builds the text from the engine records of one head. planSummary and postSummary decide, from the comments already on the PR,
// whether to create the comment, edit it in place or skip. The poster is injected: this module does no I/O and posts nothing by itself.
// The text holds counts and run ids only: no finding title, no path, no salt.
import { majorsOpen } from './record.mjs';

const HEAD_RE = /^[0-9a-f]{40}$/;
const RUN_LIST_CAP = 20;
const TEXT_CAP = 60000;

const headOf = (head) => {
  const h = typeof head === 'string' ? head.toLowerCase() : '';
  if (!HEAD_RE.test(h)) throw new Error('summary: head must be a 40-character hex sha');
  return h;
};

/** The hidden marker that ties one comment to one head. The text of planSummary matches on it. */
export const summaryMarker = (head) => `<!-- ccv3-engine-summary head=${headOf(head)} -->`;

/** A run id in one safe spelling: letters, digits, dot, dash and underscore only, at most 60 characters. */
const safeId = (id) => String(id ?? '?').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) || '?';

/** Why a record did not finish, or null when it did. */
function unfinished(r) {
  if (r?.status && r.status !== 'ok') return `${safeId(r.runId)} ${safeId(r.status)}`;
  if (r?.coverage && r.coverage.complete === false) return `${safeId(r.runId)} incomplete`;
  return null;
}

/** renderSummary({ head, records }) -> the comment text. Pure, stable for one input, bounded. */
export function renderSummary({ head, records }) {
  const h = headOf(head);
  const list = Array.isArray(records) ? records.filter((r) => r && typeof r === 'object') : [];
  const lines = [summaryMarker(h), `**Engine review summary** for \`${h.slice(0, 7)}\``, ''];
  if (list.length === 0) {
    lines.push('No engine run recorded for this head.');
    return lines.join('\n');
  }
  const ids = list.map((r) => safeId(r.runId));
  const shown = ids.slice(0, RUN_LIST_CAP).join(', ');
  const more = ids.length > RUN_LIST_CAP ? ` (+${ids.length - RUN_LIST_CAP} more)` : '';
  const bad = list.map(unfinished).filter(Boolean);
  lines.push(`Engine runs: ${list.length} (${shown}${more})`);
  lines.push(`Open Majors: ${majorsOpen(list).length}`);
  if (bad.length) {
    const badShown = bad.slice(0, RUN_LIST_CAP).join(', ');
    lines.push(`Runs not finished: ${bad.length} (${badShown}${bad.length > RUN_LIST_CAP ? `, +${bad.length - RUN_LIST_CAP} more` : ''}). A count of 0 open Majors does not cover them.`);
  }
  return lines.join('\n').slice(0, TEXT_CAP);
}

const idKey = (c) => (Number.isFinite(Number(c.id)) ? Number(c.id) : Number.POSITIVE_INFINITY);

/**
 * planSummary({ comments, head, body }) -> { action: 'create' | 'update' | 'skip', commentId? }.
 * comments: [{ id, body }] already on the PR. The comment with the marker of this head and the lowest id is the one comment. The same body skips,
 * a changed body updates it in place, no marker creates. A second marker for one head (a race) is never created again.
 */
export function planSummary({ comments, head, body }) {
  const marker = summaryMarker(head);
  const mine = (Array.isArray(comments) ? comments : [])
    .filter((c) => c && typeof c.body === 'string' && c.body.includes(marker))
    .sort((a, b) => idKey(a) - idKey(b));
  if (mine.length === 0) return { action: 'create' };
  const first = mine[0];
  return first.body === body ? { action: 'skip', commentId: first.id } : { action: 'update', commentId: first.id };
}

/**
 * postSummary({ comments, head, body, poster }) -> { ok: true, action, commentId? } | { ok: false, error }.
 * poster.create(body) and poster.update(id, body) are the only calls that touch GitHub. A bad head, or a body without this head's marker, is
 * refused before any call (the body would never match its own comment again and would post twice). A poster failure is returned, never thrown.
 */
export function postSummary({ comments, head, body, poster }) {
  let marker;
  try { marker = summaryMarker(head); } catch (e) { return { ok: false, error: e.message }; }
  if (typeof body !== 'string' || !body.includes(marker)) return { ok: false, error: 'summary: the body does not carry the marker of this head' };
  const plan = planSummary({ comments, head, body });
  if (plan.action === 'skip') return { ok: true, ...plan };
  try {
    if (plan.action === 'create') {
      const made = poster.create(body);
      return { ok: true, action: 'create', commentId: made?.id };
    }
    poster.update(plan.commentId, body);
    return { ok: true, ...plan };
  } catch (e) {
    return { ok: false, error: `summary: the poster failed: ${String(e?.message ?? e).split('\n')[0]}` };
  }
}
