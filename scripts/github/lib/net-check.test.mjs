// net-check.mjs: the hosts a heavy run needs must answer before the run takes a place. No test uses the live network: each host is a server on 127.0.0.1.
//
// How the check can fail, one test each below:
//   a host that answers with an error status counts as dead     a silent host passes, or holds the run past the limit
//   a refused connection passes                                 the line does not name the dead host, or names a live one
//   two silent hosts wait one after the other                   the off switch still asks, or no host at all passes
//   a URL with a secret in it prints the secret
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { netCheck } from './net-check.mjs';

/** A local server. `handle` may answer or stay silent. Returns its url and a close that drops open sockets. */
async function host(handle) {
  const server = createServer(handle);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.closeAllConnections(); server.close(); } };
}
const answers = (status) => host((req, res) => { res.writeHead(status); res.end(); });
const silent = () => host(() => {});
const timed = async (args) => { const t = Date.now(); const r = await netCheck(args); return { ...r, ms: Date.now() - t }; };

test('every host answers: ok, also when the answer is an error status', async () => {
  const a = await answers(200); const b = await answers(403);
  try {
    const r = await netCheck({ hosts: [a.url, b.url], limitMs: 2000, env: {} });
    assert.equal(r.ok, true, r.line);
    assert.match(r.line, /2 host\(s\) answered/);
  } finally { a.close(); b.close(); }
});

test('a silent host stops the check within the limit, and the line names it and no other', async () => {
  const good = await answers(200); const dead = await silent();
  try {
    const r = await timed({ hosts: [good.url, dead.url], limitMs: 400, env: {} });
    assert.equal(r.ok, false);
    assert.ok(r.ms < 3000, `${r.ms} ms`);
    assert.ok(r.line.includes(new URL(dead.url).host), r.line);
    assert.ok(!r.line.includes(new URL(good.url).host), r.line);
    assert.ok(!r.line.includes('\n'));
  } finally { good.close(); dead.close(); }
});

test('a refused connection stops the check', async () => {
  const gone = await answers(200);
  gone.close();
  const r = await netCheck({ hosts: [gone.url], limitMs: 2000, env: {} });
  assert.equal(r.ok, false);
  assert.ok(r.line.includes(new URL(gone.url).host), r.line);
});

test('silent hosts are asked together, not one after the other', async () => {
  const all = [await silent(), await silent(), await silent(), await silent()];
  try {
    const r = await timed({ hosts: all.map((h) => h.url), limitMs: 1000, env: {} });
    assert.equal(r.ok, false);
    assert.ok(r.ms < 2500, `${r.ms} ms for 4 hosts with a 1000 ms limit`);
  } finally { all.forEach((h) => h.close()); }
});

test('the off switch asks no host', async () => {
  let asked = 0;
  const r = await netCheck({ hosts: ['https://example.invalid/'], limitMs: 1000, env: { PRE_PR_NET_CHECK: 'off' }, ask: async () => { asked += 1; } });
  assert.deepEqual([r.ok, asked], [true, 0]);
  assert.match(r.line, /off/);
});

test('no host to ask is a fail, never a pass', async () => {
  const r = await netCheck({ hosts: [], limitMs: 1000, env: {} });
  assert.equal(r.ok, false);
});

test('the line holds the host only, never a user, a path or a query', async () => {
  const r = await netCheck({ hosts: ['https://user:secretword@dead.invalid/path?token=abc'], limitMs: 500, env: {}, ask: async () => { throw new Error('secretword'); } });
  assert.equal(r.ok, false);
  assert.ok(r.line.includes('dead.invalid'), r.line);
  assert.ok(!/secretword|token=|\/path/.test(r.line), r.line);
});
