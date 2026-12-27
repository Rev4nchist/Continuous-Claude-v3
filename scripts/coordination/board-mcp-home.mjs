/** Home reads the list built by the app. It never needs a board reader. */
import { get } from 'node:http';
import { z } from 'zod';
import { countDeep, maskDeep, maskText } from './board-mask.mjs';
import { answerBytes, MAX_BYTES, wrap } from './board-mcp-reads.mjs';

const FULL_READERS = new Set(['ext-code', 'ext-desk']);
const PROJECT = 'continuous-claude';
const BODY_BYTES = 256 * 1024;
const groupKey = z.enum(['question', 'merge', 'todo', 'stall', 'old']);
const sectionKey = z.enum(['lanes', 'sessions', 'pulls', 'seat', 'projects', 'spend', 'clock']);
const number = z.int().nonnegative();
const nullable = z.string().nullable();
export const homeInput = { group: groupKey.optional(), offset: number.optional() };

// Mirror HomeAnswer. Strip unknown fields at every level, including inside answer_in.
const item = z.object({
  id: z.string(), kind: groupKey, section: sectionKey, project: nullable, words_of: nullable.optional(),
  sentence: z.string(), typed: z.boolean(), since: nullable, since_at_least: z.boolean(),
  certainty: z.enum(['sure', 'guessed']), detail: nullable, recommend: nullable,
  answer_in: z.object({ name: nullable, handle: z.string() }).nullable(),
  when: z.enum(['now', 'later']).nullable(), condition: nullable, source: z.string(), source_at: nullable,
  opens: z.object({ section: sectionKey, ref: nullable }).nullable(),
});
const group = z.object({
  key: groupKey, state: z.enum(['ok', 'part', 'failed']), last_ok: nullable,
  count: number.nullable(), items: z.array(item),
}).refine(({ state, count, items }) => state === 'failed'
  ? count === null && items.length === 0 : count === items.length);
const section = z.object({
  key: sectionKey, line: z.string(), state: z.enum(['not_checked', 'question', 'merge', 'stall', 'plain']),
  scope: nullable, at: nullable, more: z.array(z.string()), items: z.array(z.string()),
});
const homeAnswer = z.object({
  read_at: z.string(), masked_since: z.string(), sentence: z.string(), sections: z.array(section),
  groups: z.array(group).length(groupKey.options.length)
    .refine((groups) => new Set(groups.map(({ key }) => key)).size === groupKey.options.length),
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

function visibleGroup(row, full) {
  const items = full ? row.items : row.items.filter((one) => one.project === PROJECT && one.words_of === PROJECT);
  return { ...row, items, left_out: row.count === null ? null : row.count - items.length };
}

// Keep only this reader's data before computing any offset or spending bytes on a page.
function select(view, full, key) {
  const groups = view.groups.filter((row) => !key || row.key === key).map((row) => visibleGroup(row, full));
  const silent = full || !view.silent.length ? view.silent : ['Some sessions do not report.'];
  const data = { read_at: view.read_at, problems: view.problems, silent, groups };
  if (full && !key) {
    data.sentence = view.sentence;
    data.sections = view.sections;
  }
  return data;
}

function itemId(id, ids) {
  return id.split(/([:/])/).map((part) => {
    if (!/^\d+$/.test(part)) return part;
    const hit = maskText('#' + part, ids);
    return hit.masked ? hit.text.replace(/^#/, '') : part;
  }).join('');
}

function itemView(row, originalId, ids) {
  const { kind, section, project, certainty, since, since_at_least, when, source, source_at, answer_in } = row;
  const id = itemId(row.id, ids);
  const author = row.typed ? 'session' : 'app';
  const text = (s) => wrap(s, 'home', author, { limit: 1000, ids });
  return {
    id, kind, section, for: 'Dave', project, certainty, since, since_at_least, when, source, source_at,
    sentence: text(row.sentence), recommend: text(row.recommend), detail: text(row.detail), condition: text(row.condition),
    answer_in: answer_in && { name: text(answer_in.name), handle: answer_in.handle },
    address: row.opens && id === originalId ? '/home?item=' + encodeURIComponent(id) : null,
  };
}

function frame(view, full, offset, ids) {
  const groups = view.groups.map(({ items, ...fields }) => ({ ...fields, items: [], more: items.length > offset }));
  const data = {
    for: 'Dave', reads: full ? 'all' : PROJECT, read_at: view.read_at, groups, problems: view.problems, silent: view.silent,
  };
  if (view.sections) {
    const text = (s) => wrap(s, 'home', 'app', { limit: 1000, ids });
    data.sentence = text(view.sentence);
    data.sections = view.sections.map(({ key, state, scope, at, line, more }) =>
      ({ key, state, scope, at, line: text(line), more: more.map(text) }));
  }
  return { ok: true, data };
}

function page(raw, full, { group, offset = 0 }, ids, requestId) {
  const { value } = maskDeep(raw, ids);
  if (countDeep(value, ids) !== 0) return deny('listed-id');
  const out = frame(value, full, offset, ids);
  if (answerBytes(out, requestId) > MAX_BYTES) return refuse('too_large');
  for (const [i, target] of out.data.groups.entries()) {
    const { items } = value.groups[i];
    for (let j = offset; j < items.length; j++) {
      target.items.push(itemView(items[j], raw.groups[i].items[j].id, ids));
      target.more = j + 1 < items.length;
      if (answerBytes(out, requestId) <= MAX_BYTES) continue;
      target.items.pop();
      target.more = true;
      return group && !target.items.length ? refuse('too_large') : out;
    }
  }
  return out;
}

export function createHomeTool({ homeUrl, actor, getIds }) {
  const full = FULL_READERS.has(actor);
  return async function home(args = {}, requestId = 0) {
    try {
      const ids = getIds();
      countDeep(null, ids);
      if (args.offset !== undefined && !args.group) return refuse('bad-input');
      const result = decode(await askApp(homeUrl));
      const out = result.ok ? page(select(result.data, full, args.group), full, args, ids, requestId) : result;
      const current = getIds();
      return countDeep(out, current) === 0 && current === ids ? out : deny('listed-id');
    } catch (cause) {
      return cause?.code === 'LISTED_IDS' ? deny('listed-id-list') : error('bad-answer');
    }
  };
}
