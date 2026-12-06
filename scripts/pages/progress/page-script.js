
/* Day helpers. The words never print a number the page added up: every printed number is a cell of a dataset. */
window.LB = {
  N: (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; },
  dn: (d) => Math.round(Date.parse(d + 'T00:00:00Z') / 864e5),
  dd: (n) => new Date(n * 864e5).toISOString().slice(0, 10),
  HISTORY_FROM: '2026-01-09',
};
/* Burn-up per goal: draws the two lines only (the labels print goal cells). */
dash.calc('burnup', {
  title: 'Burn-up per goal',
  description: 'Per goal and day of the lane board: lanes created so far (scope) and lanes done so far, added up from the per-day file. Drawn as lines; no number of it is printed.',
  inputs: ['daily', 'goals', 'freshness'],
  fn: (daily, goals, fresh) => {
    const by = d3.group(daily, (r) => r.goal);
    const first = LB.dn(fresh[0].lane_era_day), T = LB.dn(fresh[0].today);
    const out = [];
    for (const g of goals) {
      const rows = new Map((by.get(g.key) ?? []).map((r) => [r.day, r]));
      let scope = 0, done = 0;
      for (let n = first; n <= T; n++) { const d = LB.dd(n); const r = rows.get(d); if (r) { scope += LB.N(r.created); done += LB.N(r.closed); } out.push({ goal: g.key, day: d, scope, done }); }
    }
    return out;
  },
});

/*@@script-break@@*/

(function () {
  const VIEWS = { overview: 'Overview', goals: 'Goals', assignments: 'Assignments', waves: 'Review waves', upgrades: 'Planned upgrades' };
  const STATE = { done: 'Done', held: 'Held', active: 'Lease lapsed', ready: 'Ready', backlog: 'Backlog', blocked: 'Blocked', master: 'Master card' };
  const N = LB.N;
  const REM = 16; /* chart sizes in rem steps of 16 px */
  /* Fixed references the words name; the k drawing prints them, so words and arithmetic cannot drift. */
  const K = { better_pct: 10, worse_pct: 25, min_compare: 5, table_days: 35, top_goals: 3 };
  const fmt = (v) => String(v); /* digits as the file holds them: no thousands separator */
  const dayP = d3.utcParse('%Y-%m-%d');
  const dShort = d3.utcFormat('%-d %b');
  const dLong = d3.utcFormat('%a %-d %b');
  const tChi = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const day = (d) => (d ? dShort(dayP(d)) : '');
  const when = (iso) => (iso ? tChi.format(new Date(iso)) : '');
  const P = () => dash.params() || {};
  /* Set an attribute only when it changes: a same-value write still counts as a write. */
  const hide = (x, v) => { if (x.hidden !== v) x.hidden = v; };
  const attr = (x, k, v) => { if (x.getAttribute(k) !== v) x.setAttribute(k, v); };
  let view = 'overview';
  let started = false; /* set once every drawing is registered */
  let printing = false; /* while the browser prints, every ask day is open */
  /* The list a lane was picked in: only that list opens the peek (a link or a hash load opens it in each list). */
  let peekIn = null;
  const peekHere = (el, k) => P().p_lane === k && (!peekIn || peekIn === el.getAttribute('data-draw'));
  /* Ask days the reader opened or closed: a redraw keeps them as they were. */
  const dayOpen = new Map();

  /* ---- small builders ---- */
  const h = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; for (const k of kids) if (k != null && k !== false) e.append(k); return e; };
  const t = (s) => document.createTextNode(s);
  const fill = (el, ...kids) => el.replaceChildren(...kids.filter((k) => k != null && k !== false)); /* replaceChildren would print a null */
  const sr = (s) => h('span', 'lb-sr', s);
  const W = (k, v) => `${k}=${encodeURIComponent(v)}`;
  const mark = (e, src, field, where) => { e.setAttribute('data-source', src); e.setAttribute('data-field', field); if (where) e.setAttribute('data-where', where); else e.setAttribute('data-row', '0'); return e; };
  const num = (text, src, field, where, tag = 'b') => mark(h(tag, 'num', String(text)), src, field, where);
  const btn = (cls, act, val, ...kids) => { const b = h('button', cls, ...kids); b.type = 'button'; b.setAttribute('data-act', act); if (val != null) b.setAttribute('data-val', val); return b; };
  const chip = (cls, ...kids) => h('span', 'lb-chip ' + (cls || ''), h('span', null, ...kids)); /* one inline run: a flex gap would eat spaces */
  const crit = (...kids) => chip('is-crit', '! ', sr('Critical: '), ...kids);
  const flag = (...kids) => chip('is-flag', '! ', ...kids);
  const notShown = () => h('span', 'lb-meta', 'not shown');
  const tdc = (v) => h('td', 'n', v === '' || v === undefined ? notShown() : String(v)); /* a table cell: the table marks it */

  /* ---- data access ---- */
  const D = (id) => dash.data(id) || { status: 'loading' };
  const R = (id) => { const d = D(id); return d.status === 'ok' && Array.isArray(d.data) ? d.data : null; };
  const status = (ids) => { let s = 'ok'; for (const id of ids) { const x = D(id).status; if (x === 'error') return 'error'; if (x !== 'ok') s = 'loading'; } return s; };
  const memo = new WeakMap();
  const idx = (id, key) => { const r = R(id); if (!r) return new Map(); let m = memo.get(r); if (!m) { m = new Map(); memo.set(r, m); } if (!m.has(key)) m.set(key, new Map(r.map((x) => [x[key], x]))); return m.get(key); };
  /* Rollup cells. A blank cell is "not shown", never zero: rv gives null and every comparison skips a null side. */
  const RU = (id) => idx('rollup', 'id').get(id);
  const rv = (id) => { const r = RU(id); return !r || r.value === '' ? null : Number(r.value); };
  const rt = (id) => RU(id)?.text ?? '';
  const rn = (id, f = fmt, tag = 'b') => { const v = rv(id); return v === null ? notShown() : num(f(v), 'rollup', 'value', W('id', id), tag); };
  const lim = (k) => rv('limit.' + k);
  const cell = (v, src, field, where, tag = 'span', f = fmt) => (v === '' || v === null || v === undefined ? notShown() : num(f(v), src, field, where, tag));
  const lane = (k) => idx('lanes', 'k').get(k);
  const goal = (key) => idx('goals', 'key').get(key);
  const gname = (key) => goal(key)?.name ?? key;
  const win = () => (['1', '7', '14'].includes(String(P().p_win)) ? String(P().p_win) : '7');
  const SERIES = { prs: 'PRs landed', commits: 'commits', closed: 'lanes closed' };
  const series = () => (SERIES[P().p_series] ? P().p_series : 'prs');
  const fresh = () => (R('freshness') || [])[0] || {};
  const resolve = (id) => id.replace('{w}', win()).replace('{s}', series());

  /* A drawing that waits for its sources, says in place when one failed, and otherwise draws. */
  function draw(name, needs, fn, opt = {}) {
    dash.draw(name, (el) => {
      const s = status(needs);
      if (s === 'loading') return;
      el.classList.remove('dash-skeleton');
      if (s === 'error') {
        if (opt.inline) { el.textContent = '—'; return; }
        if (el.tagName === 'TBODY') { const td = h('td', null, h('strong', null, 'Error: ' + (opt.what || 'this table') + ' did not load.')); td.colSpan = el.closest('table')?.querySelectorAll('thead th').length || 1; fill(el, h('tr', null, td)); return; }
        fill(el, h('div', 'lb-error', h('strong', null, 'Error: ' + (opt.what || 'this part') + ' did not load.'), t('The other parts of the page still work.')));
        return;
      }
      fn(el);
    });
  }
  const empty = (strong) => h('div', 'lb-empty', h('strong', null, strong));
  const tip = () => { const x = h('div', 'lb-tip'); x.setAttribute('aria-hidden', 'true'); return x; };
  const showTip = (x, el, ev, ...kids) => { fill(x, ...kids); x.classList.add('is-show'); x.setAttribute('aria-hidden', 'false'); const b = el.getBoundingClientRect(); let lx = ev.clientX - b.left - x.offsetWidth / 2; lx = Math.max(0, Math.min(b.width - x.offsetWidth, lx)); x.style.transform = `translate(${lx}px,${Math.max(0, ev.clientY - b.top - x.offsetHeight - 12)}px)`; };
  const hideTip = (x) => { x.classList.remove('is-show'); x.setAttribute('aria-hidden', 'true'); };

  /* ---- lane rows and the lane peek ---- */
  function laneMeta(r, opt) {
    const w = W('k', r.k), out = h('span', 'lb-lane-meta', t(`${gname(r.project)} · ${r.band || 'no band'} · `));
    if (r.state === 'done') out.append(t('done ' + day(r.done_day))); else out.append(cell(r.age_d, 'lanes', 'age_d', w), t(' d old'));
    if (opt && opt.ask && r.ask_day) out.append(t(` · asked ${day(r.ask_day)}`));
    if (r.never_claimed === 'y') { if (r.state !== 'done') out.append(t(' · never claimed')); } else out.append(t(' · '), cell(r.claims, 'lanes', 'claims', w), t(r.claims === '1' ? ' claim' : ' claims'));
    return out;
  }
  function askPill(r) {
    const a = N(r.ask_age_d), text = cell(r.ask_age_d, 'lanes', 'ask_age_d', W('k', r.k), 'span', (v) => `${v} d`);
    const alertD = lim('ask_alert_days'), markD = lim('ask_mark_days');
    if (alertD !== null && a > alertD) return crit(text, sr(' since the ask'));
    if (markD !== null && a > markD) return chip('is-hl', text, sr(' since the ask'));
    return chip('', text, sr(' since the ask'));
  }
  function stateChip(r) {
    if (r.state === 'blocked') return flag(STATE.blocked);
    if (r.state === 'held') return chip('is-good', STATE.held);
    if (r.state === 'master') return chip('', STATE.master);
    return chip('', STATE[r.state] || r.state);
  }
  function laneItem(r, opt, host) {
    const sel = peekHere(host, r.k);
    const li = h('li', 'lb-lane' + (sel ? ' is-sel' : ''));
    const lead = h('span', 'lb-lane-lead', opt.ask && r.ask_day ? askPill(r) : null, stateChip(r));
    const b = btn('lb-lane-btn', 'lane', r.k, lead, mark(h('span', 'lb-lane-title', r.title || r.lane), 'lanes', 'title', W('k', r.k)), laneMeta(r, opt));
    b.setAttribute('aria-expanded', sel ? 'true' : 'false');
    li.append(b);
    if (sel) li.append(peek(r, host));
    return li;
  }
  /* A list owns the peek of a lane picked in it; a lane reached by a link and not in the list is drawn at the top. */
  function laneList(el, rows, opt = {}) {
    const host = opt.host || el;
    const shown = rows.slice(0, opt.limit || rows.length);
    const sel = P().p_lane, extra = sel && peekIn === host.getAttribute('data-draw') && !shown.some((r) => r.k === sel) && lane(sel) ? lane(sel) : null;
    if (!shown.length && !extra) { fill(el, empty(opt.empty || 'No lanes here.')); return; }
    const ul = h('ul', 'lb-lanes');
    if (extra) ul.append(laneItem(extra, opt, host));
    shown.forEach((r) => ul.append(laneItem(r, opt, host)));
    fill(el, ul);
  }
  function claimStrip(r, width) {
    const rows = (R('claims') || []).filter((c) => c.k === r.k);
    if (!rows.length) return h('p', 'lb-meta', 'No claim rows.');
    if (width < 520) {
      const ul = h('ul', 'lb-plain');
      rows.forEach((c) => ul.append(h('li', null, chip(c.by === 'owner' ? '' : 'is-good', c.how), t(` ${day(c.day)}`), c.reassigned === 'y' ? flag('moved') : null)));
      return ul;
    }
    const first = fresh().lane_era_day, last = fresh().today;
    const w = width - 32, ht = 34;
    const x = d3.scaleUtc().domain([dayP(first), dayP(last)]).range([8, w - 8]);
    const svg = d3.create('svg').attr('viewBox', `0 0 ${w} ${ht}`).attr('height', ht).attr('role', 'img').attr('aria-label', `${r.claims} claims, claim rows from ${day(rows[0].day)} to ${day(rows[rows.length - 1].day)}`);
    svg.append('line').attr('x1', 8).attr('x2', w - 8).attr('y1', 14).attr('y2', 14).style('stroke', 'var(--cds-chart-axis)');
    svg.append('g').selectAll('circle').data(rows).join('circle').attr('cx', (c) => x(dayP(c.day))).attr('cy', 14).attr('r', 5)
      .style('fill', (c) => (c.how === 'reclaim' ? 'var(--color-panel)' : c.by === 'owner' ? 'var(--lb-slate)' : 'var(--lb-c0)'))
      .style('stroke', (c) => (c.reassigned === 'y' ? 'var(--color-fg)' : 'var(--lb-c0)')).style('stroke-width', (c) => (c.reassigned === 'y' ? 2.5 : 1.5));
    svg.append('text').attr('x', 8).attr('y', 32).attr('class', 'lb-month').text(day(first));
    svg.append('text').attr('x', w - 8).attr('y', 32).attr('text-anchor', 'end').attr('class', 'lb-month').text(day(last));
    return h('div', null, svg.node(), h('ul', 'lb-legend', h('li', null, h('i', 'lb-key s-done'), 'claim'), h('li', null, h('i', 'lb-key s-backlog'), 'reclaim'), h('li', null, h('i', 'lb-key s-blocked'), 'your placement'), h('li', null, 'dark ring: moved to another session')));
  }
  function peek(r, host) {
    const box = h('div', 'lb-peek'), kv = h('dl', 'lb-kv'), w = W('k', r.k);
    const row = (k, ...v) => kv.append(h('dt', null, k), h('dd', null, ...v));
    row('Lane', mark(h('span', null, r.lane), 'lanes', 'lane', w));
    row('State', stateChip(r), t(r.band ? ` ${r.band}, rank ` : ' no band'), r.band ? cell(r.rank, 'lanes', 'rank', w) : null);
    row('Age', cell(r.age_d, 'lanes', 'age_d', w, 'span', (v) => `${v} d`), t(` (created ${day(r.created_day)})`));
    row('First claim', t(r.first_claim_day ? day(r.first_claim_day) : 'never claimed'));
    if (r.last_work_day) row('Last work', t(day(r.last_work_day)));
    if (r.ask_day) row('Asked you', t(`${day(r.ask_day)}, `), cell(r.ask_age_d, 'lanes', 'ask_age_d', w, 'span', (v) => `${v} d`), t(' ago'));
    if (r.state === 'held') {
      row('Holder', mark(h('span', null, r.holder || 'a session'), 'lanes', 'holder', w));
      if (r.goal) row('Working on', mark(h('span', null, r.goal), 'lanes', 'goal', w));
      row('Idle', cell(r.idle_d, 'lanes', 'idle_d', w, 'span', (v) => `${v} d`), t(' since the last work. A note is not work.'), t(r.lease_live === 'y' ? ' Lease live.' : ' Lease lapsed.'));
    }
    if (r.state === 'done') row('Done', t(`${day(r.done_day)}${r.first_claim_at ? `, claimed ${when(r.first_claim_at)}, done ${when(r.done_at)}` : ''}`));
    row('Done-when set', t(r.has_done_when === 'y' ? 'yes' : 'no'), t(r.terminal === 'y' ? ' · finish lane' : ''));
    if (r.wave !== '') row('Wave', t(`wave ${r.wave}`), r.gate_path ? t(` · on the path of the wave ${r.gate_path.split(' ').join(' and ')} gate`) : null);
    box.append(kv, h('div', null, h('p', 'lb-meta', 'Claims'), claimStrip(r, (host.clientWidth || 360) - 60)));
    const waits = (r.waits_on || '').split(' ').filter(Boolean).map(lane).filter(Boolean);
    if (waits.length) {
      const ul = h('ul', 'lb-links');
      waits.forEach((x) => ul.append(h('li', null, btn('lb-linkbtn', 'lane', x.k, x.lane), t(` (${STATE[x.state] || x.state})`))));
      box.append(h('div', null, h('p', 'lb-meta', t('Waits on '), cell(r.waits_on_n, 'lanes', 'waits_on_n', w), t(', as of the program read')), ul));
    }
    return box;
  }

  /* ---- navigation, params, panels and data-picked sentences (outside drawings: class, hidden and aria only) ---- */
  const replacedGoal = () => (R('goals') || []).find((g) => g.code === 'replaced');
  const SHOW = {
    met: () => rv('goals.met') !== null && rv('goals.met') > 0, notmet: () => rv('goals.met') === 0,
    'al-go': () => N(rv('alert.go_idle')) > 0, 'al-idle': () => N(rv('alert.idle')) > 0, 'al-asks': () => N(rv('alert.old_asks')) > 0, 'al-unb': () => N(rv('alert.unbanded')) > 0,
    'idle-one': () => rv('alert.idle') === 1, 'idle-many': () => rv('alert.idle') !== 1,
    p0over: () => rv('board.p0_open') !== null && rv('limit.p0_cap') !== null && rv('board.p0_open') > rv('limit.p0_cap'),
    'upg-all': () => rv('upg.not_checked') === 0, 'upg-nc': () => N(rv('upg.not_checked')) > 0,
    replaced: () => !!replacedGoal(),
    's-prs': () => series() === 'prs', 's-commits': () => series() === 'commits', 's-closed': () => series() === 'closed',
    'left-replaced': () => goal(P().p_goal)?.code === 'replaced',
    'left-weeks': () => { const g = goal(P().p_goal); return !!g && g.code !== 'replaced' && g.weeks_left !== ''; },
    'left-none': () => { const g = goal(P().p_goal); return !!g && g.code !== 'replaced' && g.weeks_left === '' && N(g.open) > 0; },
    'left-nothing': () => { const g = goal(P().p_goal); return !!g && g.code !== 'replaced' && g.weeks_left === '' && !(N(g.open) > 0); },
  };
  function sync() {
    const p = P(), ok = D('rollup').status === 'ok' && D('goals').status === 'ok';
    const def = { p_win: '7', p_series: 'prs', p_tab: 'blocked' };
    document.querySelectorAll('[data-pgroup]').forEach((b) => { const g = b.getAttribute('data-pgroup'); attr(b, 'aria-pressed', String((p[g] ?? def[g] ?? '') === b.getAttribute('data-val'))); });
    document.querySelectorAll('[data-act="close"]').forEach((b) => { const id = b.getAttribute('data-close'); document.querySelectorAll('#' + id).forEach((x) => hide(x, !p[b.getAttribute('data-param')])); });
    if (!ok) return;
    document.querySelectorAll('[data-show]').forEach((x) => { const f = SHOW[x.getAttribute('data-show')]; if (f) hide(x, !f()); });
    document.querySelectorAll('#ov-alerts').forEach((x) => hide(x, !['al-go', 'al-idle', 'al-asks', 'al-unb'].some((k) => SHOW[k]())));
    document.querySelectorAll('#wv-stall').forEach((x) => hide(x, !(N(rv('alert.go_idle')) > 0)));
  }
  function show(v, focus) {
    view = VIEWS[v] ? v : 'overview';
    document.querySelectorAll('.lb-view').forEach((s) => hide(s, s.id !== view));
    document.querySelectorAll('.lb-nav-item').forEach((b) => { if (b.getAttribute('data-val') === view) attr(b, 'aria-current', 'page'); else if (b.hasAttribute('aria-current')) b.removeAttribute('aria-current'); });
    if (dash.setLink) dash.setLink(view);
    if (started) dash.draw('status');
    if (focus) document.querySelectorAll('#' + view + ' .lb-h1').forEach((x) => x.focus());
  }
  function set(o) { dash.setParams(o); sync(); }
  const root = document.querySelectorAll('#lb');
  /* Lane links in a list with no lanes of its own open the peek in the list beside them. */
  const PEEK_TO = { 'gd-finish': 'gd-lanes' };
  root.forEach((r) => r.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !r.contains(b)) return;
    const act = b.getAttribute('data-act'), val = b.getAttribute('data-val'), p = P();
    if (act === 'view') { show(val, true); return; }
    if (act === 'win') set({ p_win: val });
    else if (act === 'series') set({ p_series: val });
    else if (act === 'tab') set({ p_tab: val, p_lane: null });
    else if (act === 'goal') { set({ p_goal: p.p_goal === val ? null : val, p_tab: 'blocked', p_lane: null }); if (view !== 'goals') show('goals', false); }
    else if (act === 'lane') { const d = b.closest('[data-draw]'); const n = d ? d.getAttribute('data-draw') : null; peekIn = PEEK_TO[n] || n; set({ p_lane: p.p_lane === val && !b.closest('.lb-peek') && !PEEK_TO[n] ? null : val }); }
    else if (act === 'metric') set({ p_metric: p.p_metric === val ? null : val, p_lane: null });
    else if (act === 'cell') set({ p_cell: p.p_cell === val ? null : val, p_lane: null });
    else if (act === 'gate') set({ p_gate: p.p_gate === val ? null : val, p_lane: null });
    else if (act === 'wave') set({ p_wave: p.p_wave === val ? null : val, p_lane: null });
    else if (act === 'close') set({ [b.getAttribute('data-param')]: null, p_lane: null });
    else if (act === 'allgoals') set({ p_goal: null, p_tab: null, p_lane: null, p_metric: null, p_cell: null });
    else if (act === 'page') set({ p_page: String(Math.max(0, N(p.p_page) + N(val))) });
    else if (act === 'day') moveDay(N(val));
    else if (act === 'alert') { const [v2, k] = val.split('|'); peekIn = null; if (k === 'idle' && rt('alert.idle')) set({ p_lane: rt('alert.idle') }); show(v2, true); }
  }));
  function moveDay(step) {
    const d = P().p_day || fresh().today;
    if (!d) return;
    set({ p_day: LB.dd(Math.min(LB.dn(fresh().today), Math.max(LB.dn(LB.HISTORY_FROM), LB.dn(d) + step))) });
  }
  root.forEach((r) => r.addEventListener('toggle', (e) => { const d = e.target; if (d.classList && d.classList.contains('lb-day') && d.isConnected) dayOpen.set(d.getAttribute('data-day'), d.open); }, true));
  root.forEach((r) => r.addEventListener('keydown', (e) => {
    const heat = e.target.closest && e.target.closest('.lb-heat');
    if (heat) {
      const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[e.key];
      if (step) { e.preventDefault(); moveDay(step); return; }
      if (e.key === 'PageUp') { e.preventDefault(); set({ p_page: String(N(P().p_page) + 1) }); return; }
      if (e.key === 'PageDown') { e.preventDefault(); set({ p_page: String(Math.max(0, N(P().p_page) - 1)) }); return; }
    }
    if (e.key === 'Escape') document.querySelectorAll('#lb .lb-tip.is-show').forEach(hideTip);
  }));
  dash.onData(sync);
  document.querySelectorAll('#lb').forEach((x) => { const c = dash.colors || []; x.style.setProperty('--lb-c0', c[0] || 'var(--color-fg-muted)'); x.style.setProperty('--lb-c1', c[1] || c[0] || 'var(--color-fg-muted)'); x.style.setProperty('--lb-c2', c[2] || c[0] || 'var(--color-fg-muted)'); });
  /* Print: every view on a page of its own, with every folded table open. beforeprint and afterprint can each fire twice. */
  const printed = new Set();
  window.addEventListener('beforeprint', () => { printing = true; dash.draw('ask-days'); document.querySelectorAll('#lb .lb-view[hidden], #lb details:not([open])').forEach((x) => { printed.add(x); if (x.tagName === 'DETAILS') x.open = true; else hide(x, false); }); });
  window.addEventListener('afterprint', () => { printed.forEach((x) => { if (x.tagName === 'DETAILS' && x.isConnected) x.open = false; }); printed.clear(); printing = false; dash.draw('ask-days'); show(view, false); });

  /* ================= number-only drawings in the static sentences ================= */
  dash.draw('status', (el) => { el.textContent = VIEWS[view] + ' view'; });
  const FMT = { pct: (v) => v + '%', sign: (v) => (v > 0 ? '+' + v : v < 0 ? '−' + -v : '0'), h: (v) => v + ' h', pctp: (v) => ` (${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}%)` };
  draw('n', ['rollup'], (el) => {
    const id = resolve(el.getAttribute('data-id')), f = el.getAttribute('data-fmt');
    if (f === 'pctp' && rv(id) === null) { fill(el); return; }
    fill(el, rn(id, FMT[f] || fmt, 'span'));
  }, { inline: true });
  const TXF = { day: (s) => day(s), range: (s) => { const p = s.split(' '); return p.length === 2 ? `${day(p[0])} to ${day(p[1])}` : ''; } };
  draw('tx', ['rollup'], (el) => { const id = resolve(el.getAttribute('data-id')), f = TXF[el.getAttribute('data-fmt')]; const s = rt(id); fill(el, s ? mark(h('span', null, f ? f(s) : s), 'rollup', 'text', W('id', id)) : notShown()); }, { inline: true });
  dash.draw('k', (el) => { el.textContent = String(K[el.getAttribute('data-k')] ?? '—'); });
  /* one or many: the word that agrees with a count cell */
  draw('pl', ['rollup'], (el) => { el.textContent = rv(el.getAttribute('data-id')) === 1 ? el.getAttribute('data-one') : el.getAttribute('data-many'); }, { inline: true });
  dash.draw('ww', (el) => { el.textContent = win() === '1' ? 'day' : `${win()} days`; });
  dash.draw('sw', (el) => { const s = SERIES[series()]; el.textContent = el.getAttribute('data-cap') ? s[0].toUpperCase() + s.slice(1) : s; });
  /* better: 1 when a higher value is better, -1 when lower is better; better by 10% or more, worse by 25% or more. */
  const BETTER = { closed: 1, net: -1, prs: 1, blocked: -1, cycle: -1 };
  draw('dw', ['rollup'], (el) => {
    const m = el.getAttribute('data-m'), w = win(), now = rv(`w${w}.now.${m}`), prior = rv(`w${w}.prior.${m}`);
    if (now === null || prior === null) { fill(el, t('no comparison')); return; }
    if (Math.abs(now) < K.min_compare || Math.abs(prior) < K.min_compare) { fill(el, t('too few to compare')); return; }
    const diff = now - prior, rel = diff / Math.abs(prior);
    fill(el, diff * BETTER[m] > 0 && Math.abs(rel) >= K.better_pct / 100 ? chip('is-good', 'better') : diff * BETTER[m] < 0 && Math.abs(rel) >= K.worse_pct / 100 ? flag('worse') : t('about the same'));
  }, { inline: true });
  draw('cat', ['rollup'], (el) => { const id = el.getAttribute('data-id'), v = rv(id); el.classList.toggle('is-none', v === 0); fill(el, v === 0 ? h('span', null, 'None') : rn(id, fmt, 'span')); }, { inline: true });
  draw('fresh', ['freshness'], (el) => { const f = el.getAttribute('data-f'), v = fresh()[f] ?? '—'; fill(el, mark(h('span', null, el.getAttribute('data-fmt') === 'day' ? day(v) : v), 'freshness', f)); }, { inline: true });
  draw('wavenow', ['waves'], (el) => { const w = R('waves').find((x) => x.phase === 'now'); fill(el, w ? num(w.wave, 'waves', 'wave', W('wave', w.wave), 'span') : t('none')); }, { inline: true });
  draw('gn', ['goals'], (el) => {
    const g = goal(P().p_goal), f = el.getAttribute('data-f');
    if (!g) { fill(el); return; }
    fill(el, cell(g[f], 'goals', f, W('key', g.key), 'span', /^net/.test(f) ? (v) => `${N(v) > 0 ? '+' : ''}${v}` : fmt));
  }, { inline: true });
  draw('gw', ['goals'], (el) => { const g = goal(P().p_goal); fill(el, g ? mark(h('span', null, g.name), 'goals', 'name', W('key', g.key)) : t('—')); }, { inline: true });
  draw('gx', ['goals'], (el) => { const g = replacedGoal(), f = el.getAttribute('data-f'); if (!g) { fill(el); return; } fill(el, f === 'name' ? mark(h('span', null, g.name), 'goals', 'name', W('key', g.key)) : cell(g[f], 'goals', f, W('key', g.key))); }, { inline: true });
  const FIG = { created: 'created', closed: 'closed', claimed: 'claimed by a session', net: 'created or closed' };
  dash.draw('mw', (el) => { el.textContent = FIG[P().p_metric] || '—'; });
  draw('cw', ['goals'], (el) => { const c = (P().p_cell || '').split('~'); el.textContent = el.getAttribute('data-f') === 'goal' ? gname(c[0] || '') : c[1] === 'none' ? 'no band' : c[1] || '—'; }, { inline: true });
  draw('gtw', ['finish'], (el) => { const g = R('finish').find((r) => r.kind === 'gate' && r.k === P().p_gate); fill(el, g ? mark(h('span', null, g.note), 'finish', 'note', W('k', g.k)) : t('—')); }, { inline: true });
  draw('wvw', ['waves'], (el) => { const w = P().p_wave; fill(el, w !== undefined && w !== null && w !== '' ? num(w, 'waves', 'wave', W('wave', w), 'span') : t('—')); }, { inline: true });
  draw('uv', ['upgrades'], (el) => { const u = (R('upgrades') || []).find((x) => x.section === 'program'), f = el.getAttribute('data-f'); fill(el, u ? cell(u[f], 'upgrades', f, W('item', u.item)) : t('not checked')); }, { inline: true });
  draw('p0bar', ['rollup'], (el) => {
    const p0 = rv('board.p0_open'), cap = rv('limit.p0_cap');
    if (p0 === null || !cap) { fill(el); return; }
    const bar = h('div', 'lb-track'); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'P0 lanes open against the cap');
    bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', String(cap)); bar.setAttribute('aria-valuenow', String(p0));
    const f = h('div', 'lb-fill'); f.style.width = Math.min(100, (100 * p0) / cap) + '%'; bar.append(f);
    fill(el, bar);
  });

  /* ================= overview lists and charts ================= */
  const asksOldest = () => (R('lanes') || []).filter((l) => l.state !== 'done' && l.ask_day).sort((a, b) => N(b.ask_age_d) - N(a.ask_age_d) || (a.k < b.k ? -1 : 1));
  const ROWS = 4;
  const LANES = ['lanes', 'goals', 'claims', 'freshness', 'rollup'];
  draw('needs-rows', LANES, (el) => laneList(el, asksOldest(), { ask: true, limit: ROWS, empty: 'Nothing waits on you.' }), { what: 'the asks' });
  draw('needs-all', LANES, (el) => laneList(el, asksOldest().slice(ROWS), { ask: true, empty: 'No more asks.' }), { what: 'the asks' });
  draw('spark', ['history', 'rollup'], (el) => {
    const rows = R('history').filter((r) => r.created !== '');
    if (rows.length < 2) { fill(el, h('p', 'lb-meta', 'Not enough history.')); return; }
    const pts = rows.map((r, i) => ({ i, v: r.open_eod === '' ? null : N(r.open_eod) }));
    const w = Math.max(12.5 * REM, el.clientWidth), ht = 3 * REM;
    const x = d3.scaleLinear().domain([0, rows.length - 1]).range([4, w - 40]);
    const y = d3.scaleLinear().domain(d3.extent(pts.filter((p) => p.v !== null), (p) => p.v)).nice().range([ht - 6, 6]);
    const peak = rv('board.open_peak'), now = rv('board.open');
    const svg = d3.create('svg').attr('viewBox', `0 0 ${w} ${ht}`).attr('height', ht).attr('role', 'img')
      .attr('aria-label', `Open lanes at the end of each day since ${day(rows[0].day)}. Highest ${peak === null ? 'not shown' : peak} on ${day(rt('board.open_peak'))}; now ${now === null ? 'not shown' : now}.`);
    svg.append('path').attr('d', d3.line().defined((p) => p.v !== null).x((p) => x(p.i)).y((p) => y(p.v))(pts)).style('fill', 'none').style('stroke', 'var(--lb-mu)').style('stroke-width', 2).style('stroke-linejoin', 'round');
    const last = pts[pts.length - 1];
    if (last.v !== null) svg.append('circle').attr('cx', x(last.i)).attr('cy', y(last.v)).attr('r', 4).style('fill', 'var(--lb-c0)').style('stroke', 'var(--color-panel)').style('stroke-width', 2);
    if (now !== null && last.v !== null) svg.append('text').attr('class', 'lb-lab').attr('x', x(last.i) + 8).attr('y', y(last.v) + 4).text(String(now)).attr('data-source', 'rollup').attr('data-field', 'value').attr('data-where', W('id', 'board.open'));
    fill(el, svg.node());
  }, { what: 'the open-lane line' });

  /* ---- lens: heat colours (history.lv_*) and every printed number are cells ---- */
  const L = (f) => `lens.${series()}.${f}`;
  const dayCell = (r, s) => (r[s] === '' ? (r[`lv_${s}`] === '' ? t('no data') : notShown()) : num(r[s], 'history', s, W('day', r.day), 'span'));
  let lensDrawn = false;
  draw('lens-grid', ['history', 'rollup', 'freshness'], (el) => {
    const s = series(), rows = R('history'), byDay = new Map(rows.map((r) => [r.day, r]));
    const T = LB.dn(fresh().today), F = LB.dn(LB.HISTORY_FROM);
    const mon = (n) => n - ((new Date(n * 864e5).getUTCDay() + 6) % 7);
    const firstWeek = mon(F), lastWeek = mon(T), weeks = (lastWeek - firstWeek) / 7 + 1;
    const W0 = Math.max(15 * REM, el.clientWidth), left = 30, top = 18, gap = W0 < 30 * REM ? 2 : 3;
    const nW = Math.max(6, Math.min(weeks, Math.floor((W0 - left + gap) / (11 + gap))));
    const cs = Math.max(8, Math.min(16, Math.floor((W0 - left + gap) / nW) - gap));
    const page = Math.min(Math.max(0, Math.ceil(weeks / nW) - 1), N(P().p_page));
    const endWeek = lastWeek - page * nW * 7, startWeek = Math.max(firstWeek, endWeek - (nW - 1) * 7);
    const ht = top + 7 * (cs + gap);
    const svg = d3.create('svg').attr('viewBox', `0 0 ${W0} ${ht}`).attr('height', ht).attr('aria-hidden', 'true');
    const pid = 'lbh' + Math.random().toString(36).slice(2, 7);
    const pat = svg.append('defs').append('pattern').attr('id', pid).attr('width', 4).attr('height', 4).attr('patternUnits', 'userSpaceOnUse').attr('patternTransform', 'rotate(45)');
    pat.append('rect').attr('width', 4).attr('height', 4).attr('class', 'lb-hatch'); pat.append('line').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 4).attr('class', 'lb-hatch-line');
    ['Mon', '', 'Wed', '', 'Fri', '', ''].forEach((d, i) => d && svg.append('text').attr('class', 'lb-month').attr('x', 0).attr('y', top + i * (cs + gap) + cs - 2).text(d));
    let lastMonth = -9;
    const cells = [];
    for (let wk = startWeek, c = 0; wk <= endWeek; wk += 7, c++) {
      const g = svg.append('g').attr('class', 'lb-col').style('--i', c);
      if (new Date(wk * 864e5).getUTCMonth() !== new Date((wk - 7) * 864e5).getUTCMonth() && c - lastMonth >= 3) { svg.append('text').attr('class', 'lb-month').attr('x', left + c * (cs + gap)).attr('y', 11).text(d3.utcFormat('%b')(new Date(wk * 864e5))); lastMonth = c; }
      for (let i = 0; i < 7; i++) {
        const n = wk + i; if (n > T || n < F) continue;
        const d = LB.dd(n), r = byDay.get(d), lv = r ? r[`lv_${s}`] : '';
        const x = left + c * (cs + gap), y = top + i * (cs + gap);
        const rect = g.append('rect').attr('x', x).attr('y', y).attr('width', cs).attr('height', cs).attr('rx', 2);
        if (lv === '') rect.style('fill', `url(#${pid})`); else rect.attr('class', 'lb-cell').attr('data-level', lv);
        cells.push({ d, x, y });
      }
    }
    const ring = (d, cls, pad) => { const c = cells.find((x) => x.d === d); if (c) svg.append('rect').attr('class', cls).attr('x', c.x - pad).attr('y', c.y - pad).attr('width', cs + 2 * pad).attr('height', cs + 2 * pad).attr('rx', 3); };
    const best = cells.find((x) => x.d === rt(L('best_day')));
    if (best) svg.append('path').attr('class', 'lb-tick-best').attr('d', `M${best.x + cs - 6},${best.y}h6v6z`);
    ring(fresh().today, 'lb-ring-today', 1.5);
    if (P().p_day) ring(P().p_day, 'lb-ring-sel', 2.5);
    const tp = tip();
    const hit = (ev) => { const b = svg.node().getBoundingClientRect(), sx = W0 / b.width; const px = (ev.clientX - b.left) * sx, py = (ev.clientY - b.top) * sx; return cells.find((c) => px >= c.x - gap / 2 && px < c.x + cs + gap / 2 && py >= c.y - gap / 2 && py < c.y + cs + gap / 2); };
    svg.on('pointermove', (ev) => {
      if (ev.pointerType === 'touch') return;
      const c = hit(ev); if (!c) { hideTip(tp); return; }
      const r = byDay.get(c.d);
      fill(tp, h('div', null, h('b', null, dLong(dayP(c.d)))), h('div', null, dayCell(r, 'prs'), t(' PRs landed · '), dayCell(r, 'commits'), t(' commits · '), dayCell(r, 'closed'), t(' lanes closed')));
      tp.classList.add('is-show'); tp.setAttribute('aria-hidden', 'false');
      const b = el.getBoundingClientRect(), sx = b.width / W0;
      let lx = c.x * sx - tp.offsetWidth / 2 + (cs * sx) / 2; lx = Math.max(0, Math.min(b.width - tp.offsetWidth, lx));
      let ly = c.y * sx - tp.offsetHeight - 8; if (ly < 0) ly = (c.y + cs) * sx + 8;
      tp.style.transform = `translate(${lx}px,${ly}px)`;
    });
    svg.on('pointerleave', () => hideTip(tp));
    svg.on('click', (ev) => { const c = hit(ev); if (c) set({ p_day: c.d }); });
    fill(el, svg.node(), tp);
    if (!lensDrawn && cells.length) { lensDrawn = true; el.classList.add('is-entering'); setTimeout(() => el.classList.remove('is-entering'), 700); }
  }, { what: 'the shipped-work grid' });
  draw('lens-readout', ['history', 'rollup', 'freshness'], (el) => {
    const d = P().p_day;
    if (!d) { fill(el, t('Pick a day: point at it, tap it, or focus the grid and use the arrow keys.')); return; }
    const r = idx('history', 'day').get(d);
    if (!r) { fill(el, t(`${dLong(dayP(d))}: no data.`)); return; }
    const lg = rt(L('longest')).split(' ');
    fill(el, h('b', null, dLong(dayP(d)) + ': '), dayCell(r, 'prs'), t(' PRs landed · '), dayCell(r, 'commits'), t(' commits · '), dayCell(r, 'closed'), t(' lanes closed '),
      d === rt(L('best_day')) ? chip('is-hl', '◆ best day') : null, lg.length === 2 && d >= lg[0] && d <= lg[1] ? chip('', 'in the longest streak') : null);
  }, { inline: true });
  draw('lens-table', ['history'], (el) => {
    const td = (r, s) => h('td', 'n', r[s] !== '' ? r[s] : r[`lv_${s}`] === '' || r[`lv_${s}`] === undefined ? (s === 'created' && r.claims !== '' ? notShown() : '—') : notShown());
    fill(el, ...R('history').slice(-K.table_days).reverse().map((r) => { const tr = h('tr'); tr.setAttribute('data-key', encodeURIComponent(r.day)); tr.append(h('td', null, dLong(dayP(r.day))), td(r, 'prs'), td(r, 'commits'), td(r, 'closed'), td(r, 'created')); return tr; }));
  });

  /* ================= goals ================= */
  /* Geometry comes from the lane rows (a dropped count cell still draws); the printed numbers are goal cells. */
  const goalLanes = (key) => (R('lanes') || []).filter((l) => l.project === key);
  const PARTS = [['done', 'Done', 's-done', (l) => l.state === 'done'], ['inwork', 'In work', 's-work', (l) => l.state === 'held' || l.state === 'active'], ['ready', 'Ready', 's-ready', (l) => l.state === 'ready'], ['backlog', 'Backlog', 's-backlog', (l) => l.state === 'backlog'], ['blocked', 'Blocked', 's-blocked', (l) => l.state === 'blocked']];
  function ringSvg(g, size) {
    const r = size / 2 - 6, sw = 8, gates = g.gates_total !== '' && N(g.gates_total) > 0, ls = goalLanes(g.key);
    const share = gates ? N(g.gates_done) / N(g.gates_total) : ls.filter((l) => l.state === 'done').length / Math.max(1, ls.length);
    const svg = d3.create('svg').attr('class', 'lb-ring').attr('width', size).attr('height', size).attr('viewBox', `0 0 ${size} ${size}`).attr('role', 'img')
      .attr('aria-label', gates ? `${g.name}: ${g.gates_done} of ${g.gates_total} gates done` : `${g.name}: ${g.pct === '' ? 'share not shown' : g.pct + ' percent of lanes done'}`);
    const G = svg.append('g').attr('transform', `translate(${size / 2},${size / 2})`);
    const arc = d3.arc().innerRadius(r - sw / 2).outerRadius(r + sw / 2);
    G.append('path').attr('d', arc({ startAngle: 0, endAngle: 2 * Math.PI })).style('fill', 'var(--lb-raised)').style('stroke', 'var(--lb-edge)').style('stroke-width', 0.75);
    if (share > 0) G.append('path').attr('d', arc({ startAngle: 0, endAngle: 2 * Math.PI * share })).style('fill', 'var(--lb-accent)');
    const label = gates ? `${g.gates_done}/${g.gates_total}` : g.pct === '' ? '' : `${g.pct}%`;
    const tx = G.append('text').attr('text-anchor', 'middle').attr('dy', '0.35em').attr('font-size', gates ? 15 : 16).text(label);
    if (label) tx.attr('data-source', 'goals').attr('data-field', gates ? 'gates_done' : 'pct').attr('data-where', W('key', g.key));
    return svg.node();
  }
  function stateBar(g, where) {
    const ls = goalLanes(g.key), total = PARTS.reduce((a, p) => a + ls.filter(p[3]).length, 0) || 1;
    const bar = h('div', 'lb-bar'); bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', PARTS.map(([k, l]) => `${g[k] === '' ? 'not shown' : g[k]} ${l.toLowerCase()}`).join(', '));
    const key = h('ul', 'lb-bar-key');
    for (const [k, l, cls, test] of PARTS) {
      const n = ls.filter(test).length; if (!n) continue;
      const i = h('i', cls); i.style.width = (100 * n) / total + '%'; bar.append(i);
      key.append(h('li', null, k === 'blocked' ? t('! ') : null, cell(g[k], 'goals', k, where, 'b'), t(' ' + l.toLowerCase())));
    }
    return [bar, key];
  }
  function statusChip(g) {
    const s = mark(h('span', null, g.status), 'goals', 'status', W('key', g.key));
    if (g.code === 'replaced') return flag(s);
    if (g.code === 'met') return chip('is-good', s);
    return chip('', s);
  }
  draw('goal-cards', ['goals', 'lanes'], (el) => {
    const sel = P().p_goal;
    fill(el, ...R('goals').map((g) => {
      const where = W('key', g.key), quiet = g.key === 'unassigned';
      const card = h('article', 'lb-card lb-goal' + (sel === g.key ? ' is-sel' : '') + (quiet ? ' is-quiet' : ''));
      const b = btn('lb-goal-btn', 'goal', g.key, mark(h('span', null, g.name), 'goals', 'name', where));
      b.setAttribute('aria-expanded', sel === g.key ? 'true' : 'false'); b.setAttribute('aria-controls', 'goal-detail');
      card.append(h('div', 'lb-goal-top', quiet ? null : ringSvg(g, 76), h('div', null, h('h3', 'lb-h3', b), h('div', 'lb-badges', statusChip(g), g.proposed === 'y' ? chip('', 'Proposed') : null, g.growing === 'y' ? chip('is-hl', 'Growing') : null))));
      card.append(mark(h('p', 'lb-goal-text', g.why), 'goals', 'why', where), ...stateBar(g, where));
      const fin = h('p', 'lb-goal-text');
      if (g.gates_total !== '' && N(g.gates_total)) fin.append(t('Gates: '), cell(g.gates_done, 'goals', 'gates_done', where, 'b'), t(' of '), cell(g.gates_total, 'goals', 'gates_total', where, 'b'), t(' done. Program lanes: '), cell(g.program_done, 'goals', 'program_done', where, 'b'), t(' done, '), cell(g.program_open, 'goals', 'program_open', where, 'b'), t(' open.'));
      else if (N(g.finish_total)) fin.append(t('Finish lanes: '), cell(g.finish_done, 'goals', 'finish_done', where, 'b'), t(' of '), cell(g.finish_total, 'goals', 'finish_total', where, 'b'), t(' done.'));
      else fin.append(t('No finish lanes set.'));
      card.append(fin);
      return card;
    }));
  }, { what: 'the goals' });
  draw('gd-why', ['goals'], (el) => {
    const g = goal(P().p_goal); if (!g) { el.textContent = '—'; return; }
    const w = W('key', g.key);
    fill(el, h('div', 'lb-badges', statusChip(g)), mark(h('p', 'lb-goal-text', g.why), 'goals', 'why', w),
      h('p', 'lb-goal-text', h('b', null, 'Goal: '), mark(h('span', null, g.goal), 'goals', 'goal', w)), g.next_goal ? h('p', 'lb-goal-text', h('b', null, 'Next: '), mark(h('span', null, g.next_goal), 'goals', 'next_goal', w)) : null);
  }, { inline: true });
  draw('gd-burnup', ['burnup', 'goals'], (el) => {
    const key = P().p_goal, g = goal(key), rows = R('burnup').filter((r) => r.goal === key);
    if (!rows.length || !g) { fill(el, empty('No lane history for this goal.')); return; }
    const w = Math.max(16 * REM, el.clientWidth), ht = 12.5 * REM, m = { t: 12, r: 96, b: 28, l: 34 };
    const x = d3.scaleUtc().domain(d3.extent(rows, (r) => dayP(r.day))).range([m.l, w - m.r]);
    const y = d3.scaleLinear().domain([0, d3.max(rows, (r) => r.scope) || 1]).nice().range([ht - m.b, m.t]);
    const svg = d3.create('svg').attr('viewBox', `0 0 ${w} ${ht}`).attr('height', ht).attr('role', 'img')
      .attr('aria-label', `${g.name} burn-up since ${day(rows[0].day)}: ${g.done === '' ? 'not shown' : g.done} lanes done, ${g.open === '' ? 'not shown' : g.open} open.`);
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(w - m.l - m.r))).call((a) => a.select('.domain').remove());
    svg.append('g').attr('transform', `translate(0,${ht - m.b})`).call(d3.axisBottom(x).ticks(Math.max(2, Math.floor(w / (7 * REM)))).tickFormat(dShort));
    const line = (f) => d3.line().x((r) => x(dayP(r.day))).y((r) => y(r[f]))(rows);
    svg.append('path').attr('d', line('scope')).style('fill', 'none').style('stroke', 'var(--lb-mu)').style('stroke-width', 2).style('stroke-dasharray', '4 3');
    svg.append('path').attr('d', line('done')).style('fill', 'none').style('stroke', 'var(--lb-c0)').style('stroke-width', 2.5);
    const last = rows[rows.length - 1];
    const lab = (f, text, yv, dy) => { const tx = svg.append('text').attr('class', 'lb-lab').attr('x', w - m.r + 6).attr('y', y(yv) + dy).text(g[f] === '' ? `${text} not shown` : `${text} ${g[f]}`); if (g[f] !== '') tx.attr('data-source', 'goals').attr('data-field', f).attr('data-where', W('key', key)); };
    const gapPx = y(last.done) - y(last.scope);
    lab('created', 'created', last.scope, 4); lab('done', 'done', last.done, 4);
    if (gapPx >= 34) lab('open', 'open', (last.scope + last.done) / 2, 4); else lab('open', 'open', last.done, 18);
    fill(el, svg.node());
  }, { what: 'the burn-up' });
  draw('gd-finish', ['finish', 'goals', 'lanes'], (el) => {
    const rows = R('finish').filter((r) => r.goal === P().p_goal);
    if (!rows.length) { fill(el, h('li', 'lb-meta', 'No finish lanes set.')); return; }
    fill(el, ...rows.map((r) => {
      const w = W('k', r.k), name = lane(r.k) ? btn('lb-linkbtn', 'lane', r.k, r.lane) : h('span', null, r.lane);
      if (r.kind === 'gate') return h('li', null, chip('', 'gate'), name, t(` (${r.note}, wave ${r.wave}): `), flag(STATE[r.state] || r.state), t(' · dependencies '), cell(r.deps_done, 'finish', 'deps_done', w), t(' of '), cell(r.deps_total, 'finish', 'deps_total', w), t(' done'));
      return h('li', null, name, t(': '), r.state === 'done' ? chip('', 'Done') : flag(STATE[r.state] || r.state), r.note ? flag(r.note) : null);
    }));
  });
  const TABS = { blocked: 1, work: 1, ready: 1, backlog: 1, asks: 1, done7: 1 };
  const tab = () => (TABS[P().p_tab] ? P().p_tab : 'blocked');
  const tabRows = (g, tb) => goalLanes(g).filter((l) => (tb === 'work' ? l.state === 'held' || l.state === 'active' : tb === 'asks' ? l.state !== 'done' && l.ask_day : tb === 'done7' ? l.state === 'done' && LB.dn(fresh().today) - LB.dn(l.done_day) < (lim('done_tab_days') ?? 7) : l.state === tb));
  draw('gd-lanes', LANES, (el) => {
    const g = P().p_goal; if (!g) { fill(el); return; }
    laneList(el, tabRows(g, tab()).sort((a, b) => (a.band || 'P9').localeCompare(b.band || 'P9') || N(a.rank) - N(b.rank)), { ask: tab() === 'asks', empty: 'No lanes in this tab.' });
  }, { what: 'the lanes' });
  draw('wp-lanes', LANES, (el) => {
    const m = P().p_metric, w = N(win()), T = LB.dn(fresh().today);
    const inW = (d) => d && T - LB.dn(d) < w && T - LB.dn(d) >= 0;
    const ks = new Set((R('claims') || []).filter((c) => c.by === 'session' && inW(c.day)).map((c) => c.k));
    laneList(el, (R('lanes') || []).filter((l) => (m === 'created' ? inW(l.created_day) : m === 'closed' ? l.state === 'done' && inW(l.done_day) : m === 'claimed' ? ks.has(l.k) : inW(l.created_day) || (l.state === 'done' && inW(l.done_day)))).reverse(), { empty: 'No lanes in this window.' });
  }, { what: 'the lanes' });
  const BANDS = ['P0', 'P1', 'P2', 'none'];
  draw('ns-grid', ['rollup', 'goals'], (el) => {
    const max = rv('grid.max'), sel = P().p_cell;
    fill(el, ...R('goals').map((g) => {
      const tr = h('tr', null, h('th', null, g.name));
      for (const b of BANDS) {
        const id = `grid.${g.key}.${b}`, td = h('td', 'n');
        if (RU(id)) { const v = rv(id); const c = btn('lb-cellbtn' + (v !== null && v === max ? ' is-max' : ''), 'cell', `${g.key}~${b}`, rn(id, fmt, 'span'), sr(` never-started lanes in ${g.name}, ${b === 'none' ? 'no band' : b}`)); c.setAttribute('aria-pressed', String(sel === `${g.key}~${b}`)); c.setAttribute('aria-controls', 'cell-panel'); td.append(c); }
        else td.append(h('span', 'lb-meta', '·'));
        tr.append(td);
      }
      return tr;
    }));
  });
  draw('cp-lanes', LANES, (el) => {
    const c = P().p_cell; if (!c) { fill(el); return; }
    const [g, b] = c.split('~');
    laneList(el, (R('lanes') || []).filter((l) => l.state !== 'done' && l.never_claimed === 'y' && l.project === g && (l.band || 'none') === b).sort((x, y) => N(y.age_d) - N(x.age_d)), { empty: 'No lanes in this cell.' });
  }, { what: 'the lanes' });
  /* Weekly bars: heights from the per-day rows; labels and tooltips print the weekly cells. */
  draw('weekly', ['weekly', 'daily', 'goals'], (el) => {
    const rows = R('weekly'), focus = P().p_goal;
    const weeks = [...new Set(rows.map((r) => r.week_end))].sort();
    const wkOf = new Map(rows.filter((r) => r.goal === '_all').map((r) => [r.week_end, r]));
    const inWeek = (d, wk) => { const n = LB.dn(d), e = LB.dn(wk), s = LB.dn(wkOf.get(wk)?.week_start || wk); return n >= s && n <= e; };
    const daily = R('daily');
    const height = (wk, goalKey) => d3.sum(daily.filter((r) => r.goal === goalKey && inWeek(r.day, wk)), (r) => N(r.closed));
    const rank = d3.rollups(daily, (v) => d3.sum(v, (r) => N(r.closed)), (r) => r.goal).sort((a, b) => b[1] - a[1]);
    const top = focus ? [focus] : rank.slice(0, K.top_goals).map((x) => x[0]);
    const keys = [...top, 'other'];
    const COL = focus ? ['var(--lb-c0)', 'var(--cds-chart-muted)'] : ['var(--lb-c0)', 'var(--lb-c1)', 'var(--lb-c2)', 'var(--cds-chart-muted)'];
    const goalsAll = R('goals').map((g) => g.key);
    const table = weeks.map((wk) => { const o = { week_end: wk }; for (const k of top) o[k] = height(wk, k); o.other = d3.sum(goalsAll.filter((k) => !top.includes(k)), (k) => height(wk, k)); o.h = keys.reduce((a, k) => a + o[k], 0); return o; });
    const w = Math.max(17.5 * REM, el.clientWidth), ht = 13.75 * REM, m = { t: 22, r: 8, b: 40, l: 34 };
    const x = d3.scaleBand().domain(weeks).range([m.l, w - m.r]).padding(0.3);
    const bw = Math.min(56, x.bandwidth());
    const y = d3.scaleLinear().domain([0, d3.max(table, (r) => r.h) || 1]).nice().range([ht - m.b, m.t]);
    const totText = (wk) => { const r = wkOf.get(wk); return !r || r.closed === '' ? 'not shown' : r.closed; };
    const svg = d3.create('svg').attr('viewBox', `0 0 ${w} ${ht}`).attr('height', ht).attr('role', 'img')
      .attr('aria-label', `Lanes closed per week for 5 weeks: ${weeks.map((wk) => `week to ${day(wk)} ${totText(wk)}`).join(', ')}.`);
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(w - m.l - m.r))).call((a) => a.select('.domain').remove());
    const xa = svg.append('g').attr('transform', `translate(0,${ht - m.b})`).call(d3.axisBottom(x).tickFormat(() => '').tickSize(0));
    xa.selectAll('.tick').each(function (wk) { const tx = d3.select(this).append('text').attr('y', 14).attr('text-anchor', 'middle'); tx.append('tspan').attr('x', 0).text(day(wkOf.get(wk)?.week_start || wk)); tx.append('tspan').attr('x', 0).attr('dy', '1.2em').text('to ' + day(wk)); });
    const tp = tip();
    d3.stack().keys(keys)(table).forEach((s, i) => {
      svg.append('g').selectAll('rect').data(s).join('rect').attr('x', (d) => x(d.data.week_end) + (x.bandwidth() - bw) / 2).attr('width', bw)
        .attr('y', (d) => y(d[1]) + (d[1] > d[0] ? 1 : 0)).attr('height', (d) => Math.max(0, y(d[0]) - y(d[1]) - (d[1] > d[0] ? 2 : 0)))
        .style('fill', COL[i] || COL[COL.length - 1])
        .on('pointermove', function (ev, d) {
          if (ev.pointerType === 'touch') return;
          const wk = d.data.week_end;
          if (s.key === 'other') showTip(tp, el, ev, h('b', null, 'Other goals'), t(` · week to ${day(wk)} · week total `), cell(wkOf.get(wk)?.closed ?? '', 'weekly', 'closed', W('key', `${wk}~_all`), 'b'));
          else { const r = rows.find((q) => q.week_end === wk && q.goal === s.key); showTip(tp, el, ev, cell(r ? r.closed : '', 'weekly', 'closed', W('key', `${wk}~${s.key}`), 'b'), t(` closed · ${gname(s.key)} · week to ${day(wk)}`)); }
        })
        .on('pointerleave', () => hideTip(tp));
    });
    /* The open goal: a 2 px orange line on top of each of its segments, none under 6 px (a mark, not a fill). */
    if (focus) svg.append('g').selectAll('rect').data(table.filter((r) => y(0) - y(r[focus]) >= 6)).join('rect').attr('x', (r) => x(r.week_end) + (x.bandwidth() - bw) / 2).attr('width', bw).attr('y', (r) => y(r[focus]) + 1).attr('height', 2).style('fill', 'var(--color-warn)').style('pointer-events', 'none');
    svg.append('g').selectAll('text').data(table).join('text').attr('class', 'lb-lab').attr('x', (r) => x(r.week_end) + x.bandwidth() / 2).attr('y', (r) => y(r.h) - 6).attr('text-anchor', 'middle').text((r) => totText(r.week_end))
      .attr('data-source', 'weekly').attr('data-field', 'closed').attr('data-where', (r) => W('key', `${r.week_end}~_all`));
    const cur = weeks[weeks.length - 1];
    svg.append('rect').attr('x', x(cur) + x.bandwidth() / 2 - 10).attr('y', ht - m.b + 2).attr('width', 20).attr('height', 3).attr('rx', 1.5).style('fill', 'var(--color-warn)');
    fill(el, svg.node(), tp, h('ul', 'lb-legend', ...keys.map((k, i) => { const sw = h('i', 'lb-key'); sw.style.background = COL[i] || COL[COL.length - 1]; return h('li', null, sw, k === 'other' ? (focus ? 'all other goals' : 'Other') : gname(k)); })));
  }, { what: 'the weekly chart' });

  /* ================= assignments ================= */
  draw('held-tiles', LANES, (el) => {
    const rows = (R('lanes') || []).filter((l) => l.state === 'held' || l.state === 'active').sort((a, b) => N(b.idle_d) - N(a.idle_d));
    if (!rows.length) { fill(el, empty('No lane is held now.')); return; }
    const grid = h('div', 'lb-tiles'), alertD = lim('idle_alert_days'), markD = lim('idle_mark_days');
    let open = null;
    for (const r of rows) {
      const d = N(r.idle_d), w = W('k', r.k);
      const tag = r.state === 'active' ? flag('lease lapsed') : alertD !== null && d > alertD && r.lease_live === 'y' ? crit('idle over ', rn('limit.idle_alert_days', fmt, 'span'), ' days') : markD !== null && d > markD ? chip('is-hl', 'idle over ', rn('limit.idle_mark_days', fmt, 'span'), markD === 1 ? ' day' : ' days') : chip('is-good', 'working');
      const idle = cell(r.idle_d, 'lanes', 'idle_d', w, 'span', (v) => `${v} d`); idle.classList.add('lb-idle');
      const b = btn('lb-tile', 'lane', r.k, h('span', 'lb-badges', tag), mark(h('span', 'lb-lane-title', r.title), 'lanes', 'title', w), h('span', 'lb-lane-meta', gname(r.project)),
        h('span', null, idle, h('span', 'lb-meta', ' idle')), h('span', 'lb-lane-meta', r.holder ? `held by ${r.holder}` : 'no holder'));
      const here = peekHere(el, r.k);
      b.setAttribute('aria-expanded', String(here));
      grid.append(b);
      if (here) open = r;
    }
    const sel = P().p_lane;
    if (!open && sel && peekIn === 'held-tiles' && lane(sel)) open = lane(sel);
    fill(el, grid, open ? peek(open, el) : null);
  }, { what: 'the held lanes' });
  draw('ask-days', LANES, (el) => {
    const rows = (R('lanes') || []).filter((l) => l.state !== 'done' && l.ask_day);
    if (!rows.length) { fill(el, empty('Nothing waits on you.')); return; }
    const alertD = lim('ask_alert_days');
    fill(el, ...d3.groups(rows, (l) => l.ask_day).sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([d, ls], i) => {
      const det = h('details', 'lb-day'); det.setAttribute('data-day', d); det.open = printing || (dayOpen.has(d) ? dayOpen.get(d) : i === 0);
      const id = 'ask.' + d, tog = rt(id);
      det.append(h('summary', null, h('span', null, t(`${dLong(dayP(d))} · `), rn(id, fmt, 'span'), t(ls.length === 1 ? ' ask ' : ' asks '), tog ? chip('is-hl', tog) : null, t(' '), alertD !== null && N(ls[0].ask_age_d) > alertD ? crit('older than ', rn('limit.ask_alert_days', fmt, 'span'), ' days') : null)));
      const body = h('div'); laneList(body, ls.sort((a, b) => (a.state === 'blocked' ? -1 : 1) - (b.state === 'blocked' ? -1 : 1)), { host: el }); det.append(body);
      return det;
    }));
  }, { what: 'the asks' });
  draw('claims-chart', ['history', 'freshness'], (el) => {
    const table = R('history').filter((r) => r.created !== '').map((r) => ({ day: r.day, claim: N(r.claims), reclaim: N(r.reclaims), owner: N(r.placements), row: r }));
    const days = table.map((r) => r.day), keys = ['claim', 'reclaim', 'owner'], COL = ['var(--lb-c0)', 'var(--lb-heat-1)', 'var(--lb-slate)'];
    const w = Math.max(17.5 * REM, el.clientWidth), ht = 12.5 * REM, m = { t: 10, r: 8, b: 24, l: 30 };
    const x = d3.scaleBand().domain(days).range([m.l, w - m.r]).padding(0.2);
    const y = d3.scaleLinear().domain([0, d3.max(table, (r) => r.claim + r.reclaim + r.owner) || 1]).nice().range([ht - m.b, m.t]);
    const svg = d3.create('svg').attr('viewBox', `0 0 ${w} ${ht}`).attr('height', ht).attr('role', 'img').attr('aria-label', `Session claims, reclaims and your placements per day, ${day(days[0])} to ${day(days[days.length - 1])}. The table under the chart lists each day.`);
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(-(w - m.l - m.r))).call((a) => a.select('.domain').remove());
    svg.append('g').attr('transform', `translate(0,${ht - m.b})`).call(d3.axisBottom(x).tickValues(days.filter((d, i) => i % Math.max(1, Math.ceil(days.length / Math.max(1, Math.floor((w - m.l - m.r) / (6 * REM))))) === 0)).tickFormat((d) => day(d)).tickSize(0)).call((a) => a.select('.domain').remove());
    const tp = tip(), wd = (r, f) => cell(r[f], 'history', f, W('day', r.day), 'b');
    d3.stack().keys(keys)(table).forEach((s, i) => svg.append('g').selectAll('rect').data(s).join('rect').attr('x', (d) => x(d.data.day)).attr('width', x.bandwidth())
      .attr('y', (d) => y(d[1])).attr('height', (d) => Math.max(0, y(d[0]) - y(d[1]) - (d[1] > d[0] ? 1 : 0))).style('fill', COL[i])
      .on('pointermove', (ev, d) => ev.pointerType === 'touch' ? null : showTip(tp, el, ev, h('b', null, dLong(dayP(d.data.day))), h('div', null, wd(d.data.row, 'claims'), t(' claims · '), wd(d.data.row, 'reclaims'), t(' reclaims · '), wd(d.data.row, 'placements'), t(' placements'))))
      .on('pointerleave', () => hideTip(tp)));
    fill(el, svg.node(), tp);
  }, { what: 'the claims chart' });
  draw('claims-table', ['history'], (el) => {
    fill(el, ...R('history').filter((r) => r.created !== '').reverse().map((r) => { const tr = h('tr'); tr.setAttribute('data-key', encodeURIComponent(r.day)); tr.append(h('td', null, dLong(dayP(r.day))), tdc(r.claims), tdc(r.reclaims), tdc(r.placements)); return tr; }));
  }, { what: 'the claims table' });
  draw('churn-rows', LANES, (el) => {
    const min = lim('churn_claims') ?? 3;
    const rows = (R('lanes') || []).filter((l) => l.state !== 'done' && (N(l.claims) >= min || N(l.reassigned_n) > 0)).sort((a, b) => N(b.claims) - N(a.claims));
    const sel = P().p_lane, out = [];
    const peekRow = (r) => { const pr = h('tr'); const td = h('td'); td.colSpan = 5; td.append(peek(r, el)); pr.append(td); return pr; };
    if (sel && peekIn === 'churn-rows' && !rows.some((r) => r.k === sel) && lane(sel)) out.push(peekRow(lane(sel)));
    if (!rows.length) { const tr = h('tr'); const td = h('td', null, 'No churn now.'); td.colSpan = 5; tr.append(td); fill(el, ...out, tr); return; }
    for (const r of rows) {
      const here = peekHere(el, r.k);
      const tr = h('tr', here ? 'is-sel' : null); tr.setAttribute('data-key', encodeURIComponent(r.k));
      const b = btn('lb-linkbtn', 'lane', r.k, r.title); b.setAttribute('aria-expanded', String(here));
      tr.append(h('td', null, b), h('td', null, gname(r.project)), h('td', null, STATE[r.state] || r.state), tdc(r.claims), tdc(r.reassigned_n));
      out.push(tr);
      if (here) out.push(peekRow(r));
    }
    fill(el, ...out);
  });

  /* ================= waves ================= */
  draw('gates', ['finish'], (el) => {
    const gates = R('finish').filter((r) => r.kind === 'gate'), sel = P().p_gate;
    if (!gates.length) { fill(el, empty('No gate replaces a finish lane.')); return; }
    fill(el, ...gates.map((g) => {
      const w = W('k', g.k);
      const tr = h('div', 'lb-track'); tr.setAttribute('role', 'progressbar'); tr.setAttribute('aria-label', `${g.note}: dependency lanes done`);
      tr.setAttribute('aria-valuemin', '0'); tr.setAttribute('aria-valuemax', g.deps_total || '0'); tr.setAttribute('aria-valuenow', g.deps_done || '0');
      const f = h('div', 'lb-fill'); f.style.width = (100 * N(g.deps_done)) / Math.max(1, N(g.deps_total)) + '%'; tr.append(f);
      const b = btn('lb-gate', 'gate', g.k, h('span', 'lb-gate-row', h('b', null, g.note), h('span', 'lb-meta', `wave ${g.wave} · ${g.lane}`), flag(STATE[g.state] || g.state)),
        h('span', 'lb-gate-row', tr, h('span', 'num', cell(g.deps_done, 'finish', 'deps_done', w, 'b'), t(' of '), cell(g.deps_total, 'finish', 'deps_total', w), t(' done'))),
        h('span', 'lb-meta', cell(g.deps_blocked, 'finish', 'deps_blocked', w), t(' blocked, '), cell(g.deps_inwork, 'finish', 'deps_inwork', w), t(' in work')));
      b.setAttribute('aria-pressed', String(sel === g.k)); b.setAttribute('aria-controls', 'gate-panel');
      return b;
    }));
  }, { what: 'the gates' });
  draw('gp-lanes', [...LANES, 'finish'], (el) => {
    const g = R('finish').find((r) => r.kind === 'gate' && r.k === P().p_gate); if (!g) { fill(el); return; }
    laneList(el, (R('lanes') || []).filter((l) => l.state !== 'done' && l.gate_path.split(' ').includes(String(g.wave))).sort((a, b) => N(a.wave) - N(b.wave)), { empty: 'Every dependency lane is done.' });
  }, { what: 'the lanes' });
  draw('ladder', ['waves'], (el) => {
    const sel = P().p_wave;
    fill(el, ...R('waves').map((w) => {
      const where = W('wave', w.wave), size = N(w.size) || 1;
      const bar = h('div', 'lb-bar'); bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', `Wave ${w.wave}: ${w.done} done, ${w.in_work} in work, ${w.blocked} blocked, ${w.rest} not started`);
      for (const [k, cls] of [['done', 's-done'], ['in_work', 's-work'], ['blocked', 's-blocked'], ['rest', 's-backlog']]) { const v = N(w[k]); if (v) { const i = h('i', cls); i.style.width = (100 * v) / size + '%'; bar.append(i); } }
      const word = w.phase === 'done' ? 'done' : w.phase === 'now' ? 'next open' : 'waiting';
      const note = h('span', 'lb-rung-note', cell(w.done, 'waves', 'done', where, 'b'), t('/'), cell(w.size, 'waves', 'size', where, 'b'), t(' done · '), cell(w.in_work, 'waves', 'in_work', where), t(' in work'), N(w.blocked) ? h('span', null, t(' · ! '), cell(w.blocked, 'waves', 'blocked', where), t(' blocked')) : null);
      const b = btn('lb-rung', 'wave', w.wave, h('span', 'lb-node' + (w.phase === 'done' ? ' is-done' : w.phase === 'now' ? ' is-now' : '')), h('span', 'lb-rung-label', h('b', null, `Wave ${w.wave}`), h('small', null, word + (w.gate ? ` · gate: ${w.gate}` : ''))), bar, note);
      b.setAttribute('aria-pressed', String(sel === String(w.wave))); b.setAttribute('aria-controls', 'wave-panel');
      return h('li', null, b);
    }));
  }, { what: 'the waves' });
  draw('wvp-lanes', LANES, (el) => {
    const w = P().p_wave; if (w === undefined || w === null || w === '') { fill(el); return; }
    const order = { held: 0, active: 1, ready: 2, blocked: 3, backlog: 4, done: 5 };
    laneList(el, (R('lanes') || []).filter((l) => l.wave === String(w)).sort((a, b) => order[a.state] - order[b.state]), { ask: true, empty: 'No lanes in this wave.' });
  }, { what: 'the lanes' });

  /* ================= upgrades ================= */
  const upg = (s) => (R('upgrades') || []).filter((u) => u.section === s);
  const trow = (u, cells) => { const tr = h('tr'); tr.setAttribute('data-key', `${encodeURIComponent(u.section)},${encodeURIComponent(u.ord)}`); cells.forEach((c) => tr.append(c)); return tr; };
  const none = () => { const tr = h('tr'); tr.append(h('td', null, 'not checked')); return tr; };
  draw('upg-tracks', ['upgrades'], (el) => { const rows = upg('track'); fill(el, ...(rows.length ? rows.map((u) => trow(u, [h('td', null, u.item), tdc(u.planned), tdc(u.in_work), tdc(u.blocked)])) : [none()])); });
  draw('upg-road', ['upgrades'], (el) => { const rows = upg('roadmap'); fill(el, ...(rows.length ? rows.map((u) => trow(u, [h('td', null, u.item), h('td', null, chip(u.priority === 'high' ? 'is-flag' : '', u.priority))])) : [none()])); });
  draw('upg-phases', ['upgrades'], (el) => { const rows = upg('phase'); fill(el, ...(rows.length ? rows.map((u) => h('li', null, mark(h('span', null, u.item), 'upgrades', 'item', W('item', u.item)))) : [h('li', 'lb-meta', 'not checked')])); });
  /* Open the view the link names, now that every drawing is registered. */
  started = true;
  const start = (location.hash || '').slice(1);
  show(VIEWS[start] ? start : 'overview', false);
})();
