/**
 * net-guard.test -- the host check and the workspace rule of the CCv3 copy of extract-taste (card design-extract-taste).
 *
 *   node --test .claude/skills/extract-taste/net-guard.test.mjs
 *
 * No browser and no outside network: names resolve through an injected function, and "public" hosts are local servers reached through an
 * injected connect function. Those two seams are code arguments only.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromeFlags, checkHost, checkNavigation, isPublicAddress, startGuard } from './net-guard.mjs';
import { resolveWorkspace, outputRefusal, isRemotePath, shotPath } from './workspace.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = '93.184.216.34';
const resolveTo = (map) => async (host) => (map[host] ?? []).map((address) => ({ address, family: net.isIP(address) }));
const closers = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-guard-'));
after(async () => { for (const close of closers) await close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/** A local server that counts its hits. */
async function server(handler = (req, res) => res.end('hello')) {
  const hits = [];
  const sockets = new Set();
  const s = http.createServer((req, res) => { hits.push(req.url); handler(req, res); });
  s.on('connection', (k) => { sockets.add(k); k.on('close', () => sockets.delete(k)); });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  closers.push(() => new Promise((ok) => { sockets.forEach((k) => k.destroy()); s.close(ok); }));
  return { port: s.address().port, hits, sockets };
}
async function guard(options) {
  const g = await startGuard({ log: () => {}, ...options });
  closers.push(g.close);
  return g;
}
/** One request the way a browser sends it to a proxy: the full URL as the path. */
const viaProxy = (proxyPort, url, agent = false) => new Promise((ok, fail) => {
  const req = http.request({ host: '127.0.0.1', port: proxyPort, path: url, headers: { host: new URL(url).host }, agent }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', fail);
  req.end();
});
const connectVia = (proxyPort, authority) => new Promise((ok, fail) => {
  const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
  s.once('data', (d) => { ok(String(d).split('\r\n')[0]); s.destroy(); });
  s.on('error', fail);
});

describe('addresses', () => {
  it('1: a public address passes; every reserved range and every form that carries one is refused', () => {
    for (const ip of [PUBLIC, '8.8.8.8', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
    const refused = ['0.0.0.0', '0.1.2.3', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.255.0.9', '169.254.1.1', '172.16.0.1', '172.31.255.255',
      '192.0.0.1', '192.0.2.5', '192.168.1.1', '198.18.0.1', '198.51.100.7', '203.0.113.9', '224.0.0.1', '255.255.255.255',
      '::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:0:4136:e378::1', '2001:db8::1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1', 'not-an-ip', ''];
    for (const ip of refused) assert.equal(isPublicAddress(ip), false, ip);
    assert.equal(isPublicAddress(PUBLIC, [PUBLIC]), false, 'an address of this machine');
  });

  it('1b: local names and decimal or hex host forms are refused', async () => {
    const resolve = resolveTo({ 'a.localhost': [PUBLIC], 'printer.local': [PUBLIC], 'db.internal': [PUBLIC], localhost: [PUBLIC] });
    for (const host of ['localhost', 'LOCALHOST.', 'a.localhost', 'printer.local', 'db.internal']) assert.equal((await checkHost(host, { resolve })).ok, false, host);
    for (const url of ['http://2130706433/', 'http://0x7f000001/', 'http://127.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/']) {
      assert.equal((await checkHost(new URL(url).hostname, { resolve })).ok, false, url);
    }
  });

  it('2: a name that resolves to one public and one private address is refused; a name that does not resolve is refused', async () => {
    const resolve = resolveTo({ 'mixed.example': [PUBLIC, '10.0.0.1'], 'good.example': [PUBLIC] });
    assert.equal((await checkHost('mixed.example', { resolve })).ok, false);
    assert.equal((await checkHost('none.example', { resolve })).ok, false);
    assert.deepEqual(await checkHost('good.example', { resolve }), { ok: true, address: PUBLIC, family: 4 });
  });
});

describe('the proxy', () => {
  it('3: a request for a local server is refused and the server gets nothing', async () => {
    const local = await server();
    const g = await guard({});
    for (const host of ['127.0.0.1', 'localhost']) assert.equal((await viaProxy(g.port, `http://${host}:${local.port}/secret`)).status, 403, host);
    assert.equal(local.hits.length, 0);
    assert.equal(g.refused.length, 2);
    // Control: the same server answers a direct request, so 0 hits above means something.
    assert.equal((await viaProxy(local.port, `http://127.0.0.1:${local.port}/direct`)).status, 200);
    assert.equal(local.hits.length, 1);
  });

  it('4: a CONNECT tunnel to a local server is refused', async () => {
    const local = await server();
    const g = await guard({});
    assert.match(await connectVia(g.port, `localhost:${local.port}`), / 403 /);
    assert.match(await connectVia(g.port, `127.0.0.1:${local.port}`), / 403 /);
    assert.equal(local.sockets.size, 0);
  });

  it('5: an allowed host is reached at the address that was checked, with one lookup', async () => {
    const site = await server();
    const seen = [];
    let lookups = 0;
    const g = await guard({
      resolve: async () => { lookups += 1; return [{ address: PUBLIC, family: 4 }]; },
      connect: (to) => { seen.push(`${to.host}:${to.port}`); return net.connect(site.port, '127.0.0.1'); },
    });
    const r = await viaProxy(g.port, 'http://good.example/page?x=1');
    assert.deepEqual([r.status, r.body], [200, 'hello']);
    assert.deepEqual(seen, [`${PUBLIC}:80`]);
    assert.equal(lookups, 1);
    assert.deepEqual(site.hits, ['/page?x=1']);
  });

  it('5b: each later request of a kept-alive connection is checked again', async () => {
    const site = await server();
    const g = await guard({ resolve: resolveTo({ 'good.example': [PUBLIC] }), connect: () => net.connect(site.port, '127.0.0.1') });
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    assert.equal((await viaProxy(g.port, 'http://good.example/', agent)).status, 200);
    assert.equal((await viaProxy(g.port, 'http://127.0.0.1:9/', agent)).status, 403);
    agent.destroy();
  });

  it('9: a public page that redirects to localhost: the redirect target is refused', async () => {
    const local = await server();
    const front = await server((req, res) => { res.writeHead(302, { location: `http://localhost:${local.port}/inside` }); res.end(); });
    const g = await guard({ resolve: resolveTo({ 'good.example': [PUBLIC] }), connect: () => net.connect(front.port, '127.0.0.1') });
    const first = await viaProxy(g.port, 'http://good.example/start');
    assert.equal(first.status, 302);
    const second = await viaProxy(g.port, first.headers.location);
    assert.equal(second.status, 403);
    assert.equal(local.hits.length, 0);
  });

  it('8: no environment variable changes a refusal', async () => {
    const local = await server();
    const names = ['EXTRACT_TASTE_ALLOW_HOSTS', 'EXTRACT_TASTE_ALLOW_LOCAL', 'NO_PROXY', 'HTTP_PROXY', 'NODE_ENV'];
    const old = names.map((n) => process.env[n]);
    for (const n of names) process.env[n] = n === 'NODE_ENV' ? 'test' : '*';
    try {
      const g = await guard({});
      assert.equal((await viaProxy(g.port, `http://127.0.0.1:${local.port}/`)).status, 403);
    } finally {
      names.forEach((n, i) => { if (old[i] === undefined) delete process.env[n]; else process.env[n] = old[i]; });
    }
    assert.equal(local.hits.length, 0);
  });

  it('10: the browser flags send every request through the proxy, with no loopback bypass, no QUIC and no direct WebRTC', () => {
    const flags = chromeFlags(4321);
    for (const f of ['--proxy-server=http://127.0.0.1:4321', '--proxy-bypass-list=<-loopback>', '--disable-quic',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-background-networking']) assert.ok(flags.includes(f), f);
    assert.match(fs.readFileSync(path.join(HERE, 'measure.mjs'), 'utf8'), /\.\.\.chromeFlags\(guard\.port\)/);
  });
});

describe('navigation and the command line', () => {
  it('6: only public http and https addresses may be opened', async () => {
    const resolve = resolveTo({ 'good.example': [PUBLIC] });
    assert.equal(await checkNavigation('https://good.example/a', { resolve }), 'https://good.example/a');
    for (const url of ['file:///C:/Windows/win.ini', 'data:text/html,x', 'ftp://good.example/', 'chrome://settings', 'http://127.0.0.1:1/', 'http://localhost:3010/', 'not a url']) {
      await assert.rejects(checkNavigation(url, { resolve }), /refused/, url);
    }
  });

  it('6b: site and shot refuse a local or non-web address before a browser starts', () => {
    const out = path.join(tmp, 'out');
    for (const args of [['site', 'file:///C:/Windows/win.ini', out], ['site', 'http://127.0.0.1:1/', out], ['site', 'http://localhost:3010/', out], ['shot', 'file:///C:/Windows/win.ini', path.join(out, 'a.png')], ['shot', 'http://[::1]:1/', path.join(out, 'b.png')]]) {
      const r = spawnSync(process.execPath, [path.join(HERE, 'measure.mjs'), ...args], { encoding: 'utf8', timeout: 20000 });
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.status} ${r.stderr}`);
      assert.match(r.stderr, /refused/, args.join(' '));
    }
    assert.ok(!fs.existsSync(path.join(out, 'a.png')));
  });
});

describe('the workspace', () => {
  const harness = path.join(tmp, 'harness');
  const home = path.join(tmp, 'home');
  const project = path.join(home, 'projects', 'app');
  for (const d of [path.join(harness, 'scripts'), path.join(harness, '.claude', 'skills'), path.join(home, '.claude', 'skills', 'extract-taste'), path.join(project, '.git')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(harness, 'scripts', 'sync-to-active.sh'), '#\n');

  it('7: output inside a CCv3 checkout or inside ~/.claude is refused; a project under a home with the synced skill passes', () => {
    assert.match(outputRefusal(path.join(harness, 'taste', 'x'), { home }), /refused/);
    assert.match(outputRefusal(path.join(harness, '.claude', 'worktrees', 'w', 'taste'), { home }), /refused/);
    assert.match(outputRefusal(path.join(home, '.claude', 'skills', 'extract-taste', 'o'), { home }), /refused/);
    assert.equal(outputRefusal(path.join(project, 'taste', 'x'), { home }), null);
    assert.equal(outputRefusal(path.join(tmp, 'anywhere'), { home }), null);
  });

  it('7b: EXTRACT_TASTE_HOME wins over the git root, and `where` refuses a folder inside the harness', () => {
    assert.equal(resolveWorkspace(project, {}), path.join(project, 'taste'));
    assert.equal(resolveWorkspace(project, { EXTRACT_TASTE_HOME: path.join(tmp, 'w') }), path.join(tmp, 'w'));
    const run = (dir) => spawnSync(process.execPath, [path.join(HERE, 'measure.mjs'), 'where'], { encoding: 'utf8', env: { ...process.env, EXTRACT_TASTE_HOME: dir }, timeout: 20000 });
    const bad = run(path.join(harness, 'taste'));
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /refused/);
    const good = run(path.join(tmp, 'w'));
    assert.equal(good.status, 0, good.stderr);
    assert.equal(good.stdout.trim(), path.join(tmp, 'w'));
  });
});

describe('found by the security review', () => {
  it('11: a canvas template id cannot name a screenshot outside the output folder', () => {
    const dir = path.join(tmp, 'shots');
    for (const id of ['..\\..\\.claude\\skills\\pwn', '../../pwn', 'a/b', 'C:\\x', '', '.', '..']) assert.equal(shotPath(dir, id), null, id);
    assert.equal(shotPath(dir, 'primary-action_2'), path.join(dir, 'primary-action_2.png'));
  });

  it('12: a network or namespaced path is refused, as an output and as an input', () => {
    const home = path.join(tmp, 'home');
    const spellings = ['\\\\host\\share\\x', '//host/share/x', `\\\\?\\${path.join(home, '.claude', 'skills', 'a.png')}`, `\\\\.\\${path.join(home, '.claude', 'a.png')}`];
    for (const p of spellings) {
      assert.match(outputRefusal(p, { home }), /refused/, p);
      assert.equal(isRemotePath(p), true, p);
    }
    if (process.platform === 'win32') assert.match(outputRefusal(`${path.join(home, '.claude')}:stream`, { home }), /refused/);
    assert.equal(isRemotePath(path.join(tmp, 'a.png')), false);
  });

  it('12b: the command line refuses a network path before a browser starts', () => {
    for (const args of [['image', '//host.invalid/share/a.png', path.join(tmp, 'o')], ['shot', '//host.invalid/share/a.html', path.join(tmp, 'o.png')], ['check', '//host.invalid/share/index.html'], ['pick', '//host.invalid/share/a.png', '1,1']]) {
      const r = spawnSync(process.execPath, [path.join(HERE, 'measure.mjs'), ...args], { encoding: 'utf8', timeout: 20000 });
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /refused/, args.join(' '));
    }
  });

  it('13: a malformed answer of a public server does not kill the proxy', async () => {
    const answers = ['HTTP/1.1 099 Bad\r\ncontent-length: 0\r\n\r\n', 'HTTP/1.1 200 OK\r\ntrailer: x\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok'];
    let next = 0;
    const raw = net.createServer((s) => { s.once('data', () => s.end(answers[next++] ?? 'HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok')); });
    await new Promise((ok) => raw.listen(0, '127.0.0.1', ok));
    closers.push(() => new Promise((ok) => raw.close(ok)));
    const g = await guard({ resolve: resolveTo({ 'good.example': [PUBLIC] }), connect: () => net.connect(raw.address().port, '127.0.0.1') });
    assert.equal((await viaProxy(g.port, 'http://good.example/status')).status, 502);
    assert.equal((await viaProxy(g.port, 'http://good.example/trailer')).status, 200);
    assert.equal((await viaProxy(g.port, 'http://good.example/after')).status, 200);
  });

  it('15: a link whose target does not exist yet cannot lead an output into ~/.claude', () => {
    const home = path.join(tmp, 'home2');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const link = path.join(tmp, 'dangling');
    // A junction needs no privilege on Windows; elsewhere this is a plain symlink.
    fs.symlinkSync(path.join(home, '.claude', 'not-made-yet'), link, 'junction');
    assert.match(String(outputRefusal(link, { home })), /refused/);
    assert.match(String(outputRefusal(path.join(link, 'a.png'), { home })), /refused/);
  });

  // A link with no target is not followed by hand: its text can hold `..` behind another link, which no text rule reads the way the OS does.
  it('19: an output through a link with no target is refused, wherever the link points', () => {
    const link = path.join(tmp, 'dangling-outside');
    fs.symlinkSync(path.join(tmp, 'never-made'), link, 'junction');
    assert.match(String(outputRefusal(link, { home: path.join(tmp, 'home') })), /refused/);
    assert.match(String(outputRefusal(path.join(link, 'a.png'), { home: path.join(tmp, 'home') })), /refused/);
  });

  it('20: the IPv6 benchmarking and documentation ranges are not public', () => {
    for (const address of ['2001:2::1', '3fff::1', '3fff:fff:ffff::1']) assert.equal(isPublicAddress(address), false, address);
    assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  });

  it('21: a finished command does not wait for its time limit before the process ends', () => {
    const url = pathToFileURL(path.join(HERE, 'cdp.mjs')).href;
    const code = `import { timeout } from ${JSON.stringify(url)}; process.stdout.write(String(await timeout(Promise.resolve('done'), 60000)) + ' ' + String(await timeout(new Promise(() => {}), 10)))`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr || 'the process was still running after 15 s');
    assert.equal(r.stdout, 'done undefined');
  });

  // The page scripts are template strings: a regex escape with one backslash reaches the page as a plain letter.
  it('22: no page script loses a backslash from a regex escape', () => {
    const source = fs.readFileSync(path.join(HERE, 'measure.mjs'), 'utf8');
    for (const name of ['DIGEST', 'CHECK']) {
      const start = source.indexOf(`const ${name} = \``);
      const body = source.slice(start, source.indexOf('})()`', start));
      assert.ok(start >= 0 && body.length > 500, name);
      assert.deepEqual(body.split('\n').filter((l) => /(?<!\\)\\[sSdDwWb]/.test(l)).map((l) => l.trim().slice(0, 100)), [], name);
    }
  });

  it('16: every file the command line writes passes the output check', () => {
    const source = fs.readFileSync(path.join(HERE, 'measure.mjs'), 'utf8');
    assert.deepEqual(source.split('\n').filter((l) => /writeFileSync\((?!allowed\()/.test(l)).map((l) => l.trim()), []);
  });

  it('17: a command still waiting when the browser ends fails, and so does a later one', async () => {
    const { commandQueue } = await import('./cdp.mjs');
    const sent = [];
    const queue = commandQueue((message) => sent.push(message));
    const first = queue.send({ method: 'a' });
    queue.reply({ id: sent[0].id, result: { x: 1 } });
    assert.deepEqual(await first, { x: 1 });
    const waiting = queue.send({ method: 'Page.captureScreenshot' });
    queue.close('the browser ended');
    await assert.rejects(waiting, /browser ended/);
    await assert.rejects(queue.send({ method: 'b' }), /browser ended/);
    assert.match(fs.readFileSync(path.join(HERE, 'measure.mjs'), 'utf8'), /browser\.on\('exit'/);
  });

  it('18: a navigation that the browser reports as failed throws', async () => {
    const { navigate } = await import('./cdp.mjs');
    const answer = (result) => async () => result;
    await assert.rejects(navigate(answer({ errorText: 'net::ERR_CERT_AUTHORITY_INVALID' }), 'https://good.example/'), /ERR_CERT_AUTHORITY_INVALID/);
    await navigate(answer({ frameId: 'f' }), 'https://good.example/');
    assert.match(fs.readFileSync(path.join(HERE, 'measure.mjs'), 'utf8'), /await navigate\(send, url\)/);
  });

  it('14: a neighbour inside a network of this machine is refused', () => {
    assert.equal(isPublicAddress('2600:1700:1234:5678::1', ['2600:1700:1234:5678:aaaa::5/64']), false);
    assert.equal(isPublicAddress('2600:1700:1234:9999::1', ['2600:1700:1234:5678:aaaa::5/64']), true);
    assert.equal(isPublicAddress('93.184.216.40', ['93.184.216.34/24']), false);
  });
});
