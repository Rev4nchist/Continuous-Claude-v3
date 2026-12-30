/** Home reads the list built by the app. It never needs a board reader. */
import { createHash } from 'node:crypto';
import { get } from 'node:http';
import { z } from 'zod';
import { countDeep, maskDeep, maskText } from './board-mask.mjs';
import { answerBytes, MAX_BYTES, wrap } from './board-mcp-reads.mjs';

const FULL_READERS = new Set(['ext-code', 'ext-desk']);
const PROJECT = 'continuous-claude';
const BODY_BYTES = 256 * 1024;
const PAGE_MS = 120_000;
const ID_POINTS = 300;
const groupKey = z.enum(['question', 'merge', 'todo', 'stall', 'old']);
const sectionKey = z.enum(['lanes', 'sessions', 'pulls', 'seat', 'projects', 'spend', 'clock']);
const number = z.int().nonnegative();
const nullable = z.string().nullable();
// isoOf also emits signed six-digit years at the limits of Date.
const time = z.iso.datetime({ offset: true }).or(z.string().refine((s) =>
  /^[+-]\d{6}-/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s));
const oneLine = z.string().regex(/^[^\p{Cc}\p{Zl}\p{Zp}\p{Cs}]+$/u);
const label = (max) => oneLine.refine((s) => [...s].length <= max);
const board = label(120).nullable();
const keyed = (schema, keys) => z.array(schema).length(keys.options.length)
  .refine((rows) => new Set(rows.map(({ key }) => key)).size === keys.options.length);
export const homeInput = { group: groupKey.optional(), offset: number.optional() };

// Mirror HomeAnswer. Strip unknown fields at every level, including inside answer_in.
const item = z.object({
  id: oneLine, kind: groupKey, section: sectionKey, project: board, words_of: board.optional(),
  sentence: z.string(), typed: z.boolean(), since: time.nullable(), since_at_least: z.boolean(),
  certainty: z.enum(['sure', 'guessed']), detail: nullable, recommend: nullable,
  answer_in: z.object({ name: nullable, handle: label(60) }).nullable(),
  when: z.enum(['now', 'later']).nullable(), condition: nullable, source: z.string(), source_at: time.nullable(),
  opens: z.object({ section: sectionKey, ref: nullable }).nullable(),
});
const group = z.object({
  key: groupKey, state: z.enum(['ok', 'part', 'failed']), last_ok: time.nullable(),
  count: number.nullable(), items: z.array(item),
}).refine(({ key, items }) => items.every(({ kind }) => kind === key))
  .refine(({ state, count, items }) => state === 'failed'
    ? count === null && items.length === 0 : count === items.length);
const section = z.object({
  key: sectionKey, line: z.string(), state: z.enum(['not_checked', 'question', 'merge', 'stall', 'plain']),
  scope: nullable, at: time.nullable(), more: z.array(z.string()), items: z.array(z.string()),
});
const homeAnswer = z.object({
  // An app that runs since before this field does not send it.
  read_at: time, masked_since: time, reading_again: z.boolean().default(false), sentence: z.string(),
  sections: keyed(section, sectionKey), groups: keyed(group, groupKey),
  sources: z.object({ total: number, ok: number }),
  problems: z.array(z.object({ name: z.string(), text: z.string() })), silent: z.array(z.string()),
});

const error = (rule) => ({ ok: false, kind: 'error', rule });
const deny = (rule) => ({ ok: false, kind: 'denied', rule });
const refuse = (rule) => ({ ok: false, kind: 'refused', rule });

function readBody(response, finish) {
  const chunks = [];
  let size = 0;
  response.on('error', () => finish(error('bad-answer')));
  if (![200, 503].includes(response.statusCode)) return finish(error('bad-answer'));
  response.on('data', (chunk) => {
    size += chunk.length;
    if (size > BODY_BYTES) return finish(error('bad-answer'));
    chunks.push(chunk);
  });
  response.once('end', () => finish({ status: response.statusCode, body: Buffer.concat(chunks) }));
}

// A single deadline covers the connection and the last byte, even when data keeps arriving.
function askApp(homeUrl) {
  return new Promise((resolve) => {
    const request = get(homeUrl, { agent: false, headers: { accept: 'application/json' } });
    const timer = setTimeout(() => finish(error('timeout')), 5000);
    function finish(result) {
      clearTimeout(timer);
      resolve(result);
      request.destroy();
    }
    let connected = false;
    request.once('socket', (socket) => socket.once('connect', () => { connected = true; }));
    request.on('error', () => finish(error(connected ? 'bad-answer' : 'app-off')));
    request.once('upgrade', (_, socket) => {
      socket.destroy();
      finish(error('bad-answer'));
    });
    request.once('response', (response) => readBody(response, finish));
  });
}

function decode(reply) {
  if (!reply.body) return reply;
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(reply.body));
  if (reply.status === 503) {
    if (data?.code === 'ids') return deny('listed-id-list');
    return error(data?.code === 'failed' ? 'not-made' : 'bad-answer');
  }
  const parsed = homeAnswer.safeParse(data);
  return parsed.success ? { ok: true, data: parsed.data } : error('bad-answer');
}

// Share the open request. Only a continuation may reuse a completed read: an offset above 0, or the first call
// for a group that the overview of this read left without an item.
function homeReader(homeUrl, now) {
  let saved, until, expiry, pending;
  async function refresh() {
    try {
      const result = decode(await askApp(homeUrl));
      if (result.ok) {
        saved = result;
        until = now() + PAGE_MS;
        clearTimeout(expiry);
        expiry = setTimeout(() => { saved = undefined; }, PAGE_MS).unref();
      }
      return result;
    } finally {
      pending = undefined;
    }
  }
  return ({ group, offset = 0 }) => {
    const goesOn = offset > 0 || saved?.unsent?.delete(group);
    if (goesOn && saved && now() < until) return saved;
    return pending ??= refresh();
  };
}

function visibleGroup(row, full) {
  const items = full ? row.items : row.items.filter((one) => one.project === PROJECT && one.words_of === PROJECT);
  return { ...row, items, left_out: row.count === null ? null : row.count - items.length };
}

// Keep only this reader's data before computing any offset or spending bytes on a page.
function select(view, full, key) {
  const groups = view.groups.filter((row) => !key || row.key === key).map((row) => visibleGroup(row, full));
  const silent = full || !view.silent.length ? view.silent : ['Some sessions do not report.'];
  const problems = full || !view.problems.length ? view.problems : [{ name: 'sources', text: 'Some sources were not read.' }];
  const data = { read_at: view.read_at, reading_again: view.reading_again, problems, silent, groups };
  if (full && !key) {
    data.sentence = view.sentence;
    data.sections = view.sections;
  }
  return data;
}

function itemId(id, ids) {
  // The id and the texts of one item must show the same, so each kind of id follows the rule of its texts.
  const whole = /^(?:ask:|dialog:|lane:|remind:|stall:|typed:[0-9a-fA-F]{8}(?::\d+)?$)/.test(id);
  const numbers = (text) => text.replace(whole ? /(?<=^|[:/])\d+(?=[:/]|$)/g : /\d+/g, (part) => {
    const hit = maskText('#' + part, ids);
    return hit.masked ? hit.text.replace(/^#/, '') : part;
  });
  const points = [...id];
  if (points.length <= ID_POINTS) return numbers(id);
  // The app gives an id no limit. A long one keeps its start and gets a hash, so it stays one id. The cut comes before the
  // masks, because each number costs one mask call. The start ends before a number: a cut can make a listed one, or show
  // half of one. The hash is made without numbers, so it proves none, and it has letters only.
  const start = numbers(points.slice(0, ID_POINTS - 40).join('').replace(/\d+$/, ''));
  const hash = createHash('sha256').update(id.replace(/\d+/g, '0')).digest('hex').slice(0, 16);
  return `${maskText(start, ids).text}~${hash.replace(/\d/g, (d) => 'ghijklmnop'[d])}`;
}

const homeText = (s, ids, author = 'app') => wrap(s, 'home', author, { limit: 1000, ids });

function itemView(row, originalId, ids) {
  const { kind, section, project, certainty, since, since_at_least, when, source, source_at, answer_in } = row;
  const id = itemId(row.id, ids);
  const author = row.typed ? 'session' : 'app';
  const text = (s) => homeText(s, ids, author);
  return {
    id, kind, section, for: 'Dave', project, certainty, since, since_at_least, when, source: homeText(source, ids), source_at,
    sentence: text(row.sentence), recommend: text(row.recommend), detail: text(row.detail), condition: text(row.condition),
    answer_in: answer_in && { name: text(answer_in.name), handle: answer_in.handle },
    address: row.opens && id === originalId ? '/home?item=' + encodeURIComponent(id) : null,
  };
}

function frame(view, full, offset, ids) {
  const text = (s) => homeText(s, ids);
  const groups = view.groups.map(({ items, ...fields }) => ({ ...fields, items: [], more: items.length > offset }));
  const data = {
    for: 'Dave', reads: full ? 'all' : PROJECT, read_at: view.read_at, reading_again: view.reading_again, groups, silent: view.silent.map(text),
    problems: view.problems.map((p) => ({ name: text(p.name), text: text(p.text) })),
  };
  if (view.sections) {
    data.sentence = text(view.sentence);
    data.sections = view.sections.map(({ key, state, scope, at, line, more }) =>
      ({ key, state, scope: text(scope), at, line: text(line), more: more.map(text) }));
  }
  return { ok: true, data };
}

// Give each visible group a starting item in the overview when they fit together.
// Its next offset is then positive and the whole walk can use the same read. A group that got none is kept in `unsent`.
function* pageOrder(groups, offset) {
  if (groups.length > 1) {
    for (const [i, row] of groups.entries()) if (row.items.length) yield [i, 0];
    offset = 1;
  }
  for (const [i, row] of groups.entries()) {
    for (let j = offset; j < row.items.length; j++) yield [i, j];
  }
}

function page(raw, full, { group, offset = 0 }, ids, requestId) {
  const { value } = maskDeep(raw, ids);
  if (countDeep(value, ids) !== 0) return deny('listed-id');
  const out = frame(value, full, offset, ids);
  if (answerBytes(out, requestId) > MAX_BYTES) return refuse('too_large');
  for (const [i, j] of pageOrder(value.groups, offset)) {
    const target = out.data.groups[i];
    const { items } = value.groups[i];
    target.items.push(itemView(items[j], raw.groups[i].items[j].id, ids));
    target.more = j + 1 < items.length;
    if (answerBytes(out, requestId) <= MAX_BYTES) continue;
    target.items.pop();
    target.more = true;
    return group && !target.items.length ? refuse('too_large') : out;
  }
  return out;
}

export function createHomeTool({ homeUrl, actor, getIds, now = () => performance.now() }) {
  const full = FULL_READERS.has(actor);
  const read = homeReader(homeUrl, now);
  return async function home(args = {}, requestId = 0) {
    try {
      const ids = getIds();
      countDeep(null, ids);
      if (args.offset !== undefined && !args.group) return refuse('bad-input');
      const result = await read(args);
      const out = result.ok ? page(select(result.data, full, args.group), full, args, ids, requestId) : result;
      if (result.ok && out.ok && !args.group) result.unsent = new Set(out.data.groups.filter((row) => row.more && !row.items.length).map(({ key }) => key));
      const current = getIds();
      return countDeep(out, current) === 0 && current === ids ? out : deny('listed-id');
    } catch (cause) {
      return cause?.code === 'LISTED_IDS' ? deny('listed-id-list') : error('bad-answer');
    }
  };
}
