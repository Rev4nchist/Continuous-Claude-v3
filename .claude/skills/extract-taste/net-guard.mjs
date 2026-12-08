// CCv3 addition to extract-taste: the browser may reach public web hosts only.
//
// A proxy on 127.0.0.1 takes EVERY request of the browser: pages, frames, workers, redirects and tunnels. It resolves a name itself,
// refuses unless every address is public, and connects to the address it checked, so there is no second lookup to change the answer.
// `resolve`, `connect` and `own` are code arguments for tests. No environment variable and no command line flag changes a verdict.
import { lookup } from 'node:dns/promises'
import { createServer, request } from 'node:http'
import { BlockList, connect as netConnect, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'

const reserved = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) reserved.addSubnet(net, bits, 'ipv4')
// IPv6: only global unicast passes, and not the ranges inside it that carry an IPv4 address or are for documents.
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
const reserved6 = new BlockList()
for (const [net, bits] of [['2001::', 32], ['2001:2::', 48], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) reserved6.addSubnet(net, bits, 'ipv6')

// the whole network of each interface, not only this machine's address: a neighbour and the router are not public hosts
const ownAddresses = () => Object.values(networkInterfaces()).flat().map((i) => (i.cidr ?? i.address).replace(/%[^/]*/, ''))
const systemResolve = (host) => lookup(host, { all: true, verbatim: true })

export function isPublicAddress(address, own = ownAddresses()) {
  const family = isIP(address)
  if (!family) return false
  const mine = new BlockList()
  for (const entry of own) {
    const [a, bits] = String(entry).split('/')
    const type = isIP(a) === 4 ? 'ipv4' : 'ipv6'
    if (!isIP(a)) continue
    if (bits === undefined || Number(bits) === 0) mine.addAddress(a, type)
    else mine.addSubnet(a, Number(bits), type)
  }
  if (family === 4) return !reserved.check(address, 'ipv4') && !mine.check(address, 'ipv4')
  return global6.check(address, 'ipv6') && !reserved6.check(address, 'ipv6') && !mine.check(address, 'ipv6')
}

const LOCAL_NAME = /(^|\.)(localhost|local|internal|home\.arpa)$/

/** { ok: true, address, family } or { ok: false, reason }. */
export async function checkHost(hostname, { resolve = systemResolve, own } = {}) {
  const host = String(hostname).replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (!host || LOCAL_NAME.test(host)) return { ok: false, reason: 'a local name' }
  let found
  if (isIP(host)) found = [{ address: host, family: isIP(host) }]
  else {
    try {
      found = await resolve(host)
    } catch {
      return { ok: false, reason: 'the name does not resolve' }
    }
  }
  if (!found?.length) return { ok: false, reason: 'the name does not resolve' }
  if (!found.every((f) => isPublicAddress(f.address, own))) return { ok: false, reason: 'not a public address' }
  return { ok: true, address: found[0].address, family: found[0].family }
}

/** The address a command may open. Throws "refused: ..." for anything but a public http or https page. */
export async function checkNavigation(target, options) {
  let url
  try {
    url = new URL(target)
  } catch {
    throw new Error(`refused: not a web address: ${target}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`refused: only http and https pages may be opened, not ${url.protocol}`)
  const verdict = await checkHost(url.hostname, options)
  if (!verdict.ok) throw new Error(`refused: ${url.hostname} (${verdict.reason}). Only public web hosts may be opened.`)
  return url.href
}

/** The browser flags that send all its traffic through the proxy. */
export const chromeFlags = (port) => [
  `--proxy-server=http://127.0.0.1:${port}`,
  '--proxy-bypass-list=<-loopback>', // without this Chromium reaches localhost directly
  '--disable-quic', // QUIC would go around an HTTP proxy
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-background-networking',
]

/** Starts the proxy. { port, refused: [host…], close() }. */
export async function startGuard({ resolve = systemResolve, connect = (to) => netConnect(to), own, log = (line) => console.error(line) } = {}) {
  const refused = []
  const sockets = new Set()
  const track = (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    return socket
  }
  const judge = async (host) => {
    const verdict = await checkHost(host, { resolve, own })
    if (!verdict.ok) {
      refused.push(host)
      log(`Refused a request to ${host}: ${verdict.reason}.`)
    }
    return verdict
  }
  const deny = (res) => {
    res.writeHead(403, { 'content-type': 'text/plain' })
    res.end('refused')
  }

  // a hostile server must not end the run: every failure of one request is one 502
  const fail = (res) => {
    try {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    } catch {
      res.destroy()
    }
  }
  const forward = async (req, res) => {
    let url
    try {
      url = new URL(req.url)
    } catch {
      return deny(res)
    }
    if (url.protocol !== 'http:') return deny(res)
    const verdict = await judge(url.hostname)
    if (!verdict.ok) return deny(res)
    const headers = { ...req.headers }
    delete headers['proxy-connection']
    delete headers['proxy-authorization']
    const port = Number(url.port || 80)
    const upstream = request(
      { method: req.method, path: url.pathname + url.search, headers, createConnection: () => track(connect({ host: verdict.address, port })) },
      (answer) => {
        const passed = { ...answer.headers }
        for (const name of ['connection', 'keep-alive', 'proxy-connection', 'trailer', 'transfer-encoding', 'upgrade']) delete passed[name]
        try {
          res.writeHead(answer.statusCode, passed)
        } catch {
          answer.destroy()
          return fail(res)
        }
        answer.on('error', () => res.destroy())
        answer.pipe(res)
      },
    )
    upstream.on('error', () => (res.headersSent ? res.destroy() : fail(res)))
    req.pipe(upstream)
  }
  const server = createServer((req, res) => {
    forward(req, res).catch(() => fail(res))
  })

  // https and wss: the browser asks for a tunnel to host:port
  server.on('connect', async (req, client, head) => {
    track(client)
    let url
    try {
      url = new URL(`http://${req.url}`)
    } catch {
      return client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    }
    const verdict = await judge(url.hostname)
    if (!verdict.ok) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    const upstream = track(connect({ host: verdict.address, port: Number(url.port || 80) }))
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
    upstream.on('close', () => client.destroy())
    client.on('close', () => upstream.destroy())
  })
  // a browser tunnels websockets; a plain upgrade request has no business here
  server.on('upgrade', (req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'))
  server.on('connection', track)

  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', ok)
  })
  return {
    port: server.address().port,
    refused,
    close: () =>
      new Promise((ok) => {
        sockets.forEach((s) => s.destroy())
        server.close(() => ok())
      }),
  }
}
