// net-check.mjs: ask the hosts that a heavy run needs, before the run takes a place. A dead network then costs seconds, not a run.
//
// netCheck({ hosts, limitMs }) resolves to { ok, line }. Each host is asked at the same time, so the whole check takes about one limit.
// Any HTTP status is an answer: the check is about reach, not about access. PRE_PR_NET_CHECK=off turns it off (tests only need this).

const ask = (url, limitMs) => fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(limitMs) });

/** The host and port only. A URL can hold a user, a key or a query, and the line goes to logs. */
const hostOf = (url) => {
  try { return new URL(url).host; } catch { return 'a host that is not a URL'; }
};

export async function netCheck({ hosts, limitMs, env = process.env, ask: askHost = ask }) {
  if (env.PRE_PR_NET_CHECK === 'off') return { ok: true, line: 'network check: off (PRE_PR_NET_CHECK=off)' };
  if (!hosts?.length) return { ok: false, line: 'network check: no host to ask' };
  const answers = await Promise.allSettled(hosts.map(async (url) => askHost(url, limitMs)));
  const dead = hosts.filter((_, i) => answers[i].status === 'rejected').map(hostOf);
  if (!dead.length) return { ok: true, line: `network check: ${hosts.length} host(s) answered` };
  return { ok: false, line: `network check: no answer within ${limitMs} ms from ${dead.join(', ')}` };
}
