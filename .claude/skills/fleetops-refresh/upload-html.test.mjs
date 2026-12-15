// Failure list for upload-html.mjs. Run: node --test .claude/skills/fleetops-refresh/upload-html.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { upload } from './upload-html.mjs';

const KEY = 'Bearer k3y-VALUE-that-must-never-print';
const HTML = '<!doctype html><p>board</p>\n';
const URL_OK = 'https://api.notion.com/v1/mcp/file_uploads/abc/send';
const SOURCE = 'file-upload://42f76fd7-ac82-8167-acb0-00b2edd53b43';

function folder(t, { url = URL_OK, spec, htmlBytes, sha } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'upload-html-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'fleetops.html'), HTML);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    htmlBytes: htmlBytes ?? Buffer.byteLength(HTML),
    sha256Html: sha ?? createHash('sha256').update(HTML).digest('hex'),
  }));
  writeFileSync(join(dir, 'upload-spec.json'),
    spec ?? JSON.stringify({ upload_url: url, upload_headers: { authorization: KEY } }));
  return dir;
}

const reply = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
const good = () => reply({ status: 'uploaded', content_length: Buffer.byteLength(HTML), markdown_source: SOURCE });

async function run(dir, fetchImpl = async () => good()) {
  const lines = [];
  const calls = [];
  const code = await upload(dir, {
    fetchImpl: async (url, init) => { calls.push({ url: String(url), init }); return fetchImpl(url, init); },
    log: (line) => lines.push(String(line)),
  });
  return { code, text: lines.join('\n'), calls, specLeft: existsSync(join(dir, 'upload-spec.json')) };
}

test('U1 a good upload exits 0, prints the source and deletes the spec file', async (t) => {
  const r = await run(folder(t));
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, new RegExp(SOURCE));
  assert.equal(r.specLeft, false);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].init.redirect, 'error', 'the key must not follow a redirect');
});

test('U2 a url that is not https api.notion.com is refused, with no request', async (t) => {
  for (const url of ['https://api.notion.com.evil.example/v1/x', 'http://api.notion.com/v1/x',
    'https://evil.example/v1/x', 'https://api.notion.com:8443/v1/x', 'https://a@api.notion.com/v1/x', 'not a url']) {
    const r = await run(folder(t, { url }));
    assert.equal(r.code, 1, url);
    assert.equal(r.calls.length, 0, url);
    assert.equal(r.specLeft, false, url);
  }
});

test('U3 the spec file is deleted when the request throws, is refused, or the spec is broken', async (t) => {
  const thrown = await run(folder(t), async () => { throw new Error(`boom ${KEY}`); });
  const refused = await run(folder(t), async () => reply({ message: `no ${KEY}` }, false, 401));
  const broken = await run(folder(t, { spec: `{"upload_headers":{"authorization":"${KEY}"` }));
  for (const r of [thrown, refused, broken]) {
    assert.equal(r.code, 1, r.text);
    assert.equal(r.specLeft, false);
  }
});

test('U4 a local file unlike the manifest is not sent', async (t) => {
  for (const options of [{ htmlBytes: 3 }, { sha: '0'.repeat(64) }]) {
    const r = await run(folder(t, options));
    assert.equal(r.code, 1);
    assert.equal(r.calls.length, 0);
    assert.equal(r.specLeft, false);
  }
});

test('U5 a stored byte count unlike the manifest fails and prints no source', async (t) => {
  for (const content_length of [3, undefined]) {
    const r = await run(folder(t), async () => reply({ status: 'uploaded', content_length, markdown_source: SOURCE }));
    assert.equal(r.code, 1);
    assert.ok(!r.text.includes(SOURCE), r.text);
  }
});

test('U6 an answer that is not uploaded, or has an odd source, fails', async (t) => {
  const size = Buffer.byteLength(HTML);
  const pending = await run(folder(t), async () => reply({ status: 'pending', content_length: size, markdown_source: SOURCE }));
  const odd = await run(folder(t), async () => reply({ status: 'uploaded', content_length: size, markdown_source: KEY }));
  assert.equal(pending.code, 1);
  assert.equal(odd.code, 1);
  assert.ok(!odd.text.includes('k3y-VALUE'), odd.text);
});

test('U7 no output or error text holds a header value', async (t) => {
  const runs = [
    await run(folder(t)),
    await run(folder(t), async () => { throw new Error(`boom ${KEY}`); }),
    await run(folder(t), async () => { throw Object.assign(new TypeError('x'), { cause: { code: KEY } }); }),
    await run(folder(t), async () => reply({ message: KEY }, false, 401)),
    await run(folder(t, { spec: `{"upload_headers": ${KEY}` })),
    await run(folder(t, { url: `https://evil.example/${KEY}` })),
  ];
  for (const r of runs) assert.ok(!r.text.includes('k3y-VALUE'), r.text);
});

test('U8 a good upload records its time and source; a failed one leaves no record of an older upload', async (t) => {
  const dir = folder(t);
  const before = Date.now();
  assert.equal((await run(dir)).code, 0);
  const record = JSON.parse(readFileSync(join(dir, 'upload.json'), 'utf8'));
  assert.equal(record.source, SOURCE);
  assert.ok(Date.parse(record.uploadedAt) >= before - 1000 && Date.parse(record.uploadedAt) <= Date.now() + 1000, record.uploadedAt);
  writeFileSync(join(dir, 'upload-spec.json'), JSON.stringify({ upload_url: URL_OK, upload_headers: { authorization: KEY } }));
  assert.equal((await run(dir, async () => reply({}, false, 500))).code, 1);
  assert.equal(existsSync(join(dir, 'upload.json')), false);
});
