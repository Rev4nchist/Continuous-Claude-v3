/**
 * pre-pr-gate: a CLI-review skip that Dave decided (card prflow-cli-partial-run-rule, rule B; design note
 * .claudedocs/e2e-prflow-cli-skip-decision/01-design-note.md). Own file: pre-pr-gate.test.ts is not part of this change.
 *
 *   - a flag stamp with no decision passes (the flag alone must stay refused)         -> K2
 *   - the decision label is not compared (a "Keep the CLI review" tap passes)        -> K3
 *   - the head or the branch of the decision is not compared                         -> K4
 *   - an unreadable decision store lets the skip through (fail open)                 -> K5
 *   - the decision opens a skip of another reason (cap with no earn)                 -> K6
 *   - the decision is not used up at the allow (one tap opens two PRs)               -> K7
 *   - the allow path never reads the decision (the new rule does nothing)            -> K1
 *   - the tap is used up when decision-gate denies the same create (no open-pr tap)  -> KT1 to KT5 (card tap-used-on-refused-create)
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide, handle, type Deps } from '../pre-pr-gate.js';

const NOW = Date.parse('2026-10-27T12:00:00Z');
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const ROOT = '/work/ccv3';
const REMOTES = 'fork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (fetch)\nfork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n';
const BODY_TEXT = 'default body\n';
const BODY_PATH = resolve('/work/default-body.md');
const BODY_ARG = BODY_PATH.replace(/\\/g, '/');
const CREATE = `gh pr create --body-file ${BODY_ARG}`;
const SKIP_LABEL = 'Skip the CLI review for this head';
const KEY = 'Rev4nchist/Continuous-Claude-v3@feat/x';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');

const stampJson = (over: Record<string, unknown> = {}): string => JSON.stringify({ head: HEAD, branch: 'feat/x', at: new Date(NOW - 3_600_000).toISOString(), body_sha256: sha256(BODY_TEXT), results: [], ...over });
const flagStamp = (over: Record<string, unknown> = {}) => stampJson({ cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0, ...over });

type Row = { label: string; at?: string | null };
/** A store of decisions keyed "step\nkey\nhead", the shape of decisions.mjs. `unreadable` makes every read throw. */
function store(rows: Record<string, Row> = {}, unreadable: boolean | 'open-pr' = false, autoOpenPr = true) {
  const used: string[] = [];
  // A flag skip needs Dave's open-pr tap too (decision-gate denies a create without it). The old rows model a complete pair; the KT rows pass autoOpenPr = false.
  if (autoOpenPr && Object.keys(rows).some((k) => k.startsWith(`cli-skip\n${KEY}\n`))) rows[`open-pr\n${KEY}\n${HEAD}`] = rows[`open-pr\n${KEY}\n${HEAD}`] ?? { label: 'Open draft PR (Recommended)' };
  const idOf = (t: { step: string; key: string; head: string }) => `${t.step}\n${t.key}\n${t.head.toLowerCase()}`;
  return {
    used,
    decisionRead: (t: { step: string; key: string; head: string }): Row | null => {
      if (unreadable === true || (unreadable === 'open-pr' && t.step === 'open-pr')) throw new Error('store unreadable');
      const row = rows[idOf(t)];
      // A real store row always has a time; a row here gets "now" unless it says `at: null` (a row with no time, which the store would prune at the next use).
      return row === undefined ? null : row.at === null ? { label: row.label } : { ...row, at: row.at ?? new Date(NOW).toISOString() };
    },
    decisionUse: (t: { step: string; key: string; head: string }): { ok: boolean } => {
      const id = idOf(t);
      used.push(id);
      const had = id in rows;
      delete rows[id];
      return { ok: had };
    },
  };
}

function deps(stamp: string, s = store()): Deps {
  return {
    git: (cwd, args) => {
      const key = args.join(' ');
      // fork/main serves the same config text as the checkout, so these tests keep judging the checkout config (coord-cap-override PR A: the hook reads the stricter of the two).
      if (key === 'rev-parse --verify --quiet refs/remotes/fork/main') return { status: 0, stdout: '' };
      if (key === 'show refs/remotes/fork/main:review-router.config.json') return { status: 0, stdout: stamp }; // readFile serves the stamp for every path, the config path too
      if (key === 'rev-parse --show-toplevel') return { status: 0, stdout: `${cwd}\n` };
      if (key === 'remote -v') return { status: 0, stdout: REMOTES };
      if (key === 'worktree list --porcelain') return { status: 0, stdout: '' };
      if (key === 'rev-parse HEAD') return { status: 0, stdout: `${HEAD}\n` };
      if (key === 'branch --show-current') return { status: 0, stdout: 'feat/x\n' };
      if (args[0] === 'rev-parse' && args[1]?.endsWith('^{commit}')) return { status: 0, stdout: `${HEAD}\n` };
      return { status: 1, stdout: '' };
    },
    readFile: (p) => (p === BODY_PATH ? BODY_TEXT : stamp),
    now: () => NOW,
    env: {},
    decisionRead: s.decisionRead,
    decisionUse: s.decisionUse,
  } as Deps;
}

const payload = { tool_name: 'Bash', tool_input: { command: CREATE }, cwd: ROOT };
const run = (stamp: string, s = store()) => decide(payload, deps(stamp, s));
const reasonOf = (d: ReturnType<typeof run>) => (d.action === 'deny' ? d.reason : '');
const tap = (over: Partial<{ step: string; key: string; head: string }> = {}) => `${over.step ?? 'cli-skip'}\n${over.key ?? KEY}\n${over.head ?? HEAD}`;

describe('KS: a CLI skip that Dave decided', () => {
  it('K1: a flag stamp with an unused cli-skip decision for this branch and head, with the skip label, allows', () => {
    // Breaks when: the gate never reads the decision (today a flag skip is always denied).
    const s = store({ [tap()]: { label: SKIP_LABEL } });
    expect(run(flagStamp(), s).action).toBe('allow');
    // ship-ask marks the recommended option with a suffix; the same tap counts.
    const rec = store({ [tap()]: { label: `${SKIP_LABEL} (Recommended)` } });
    expect(run(flagStamp(), rec).action).toBe('allow');
  });

  it('K2: a flag stamp with no decision denies with today\'s text', () => {
    // Breaks when: the flag alone passes.
    const d = run(flagStamp());
    expect(d.action).toBe('deny');
    expect(reasonOf(d)).toMatch(/skipped the CodeRabbit CLI review \(reason: flag\)/);
    expect(reasonOf(d)).toMatch(/Run pre-pr\.mjs again without --skip-cr/);
  });

  it('K3: a decision with another label ("Keep the CLI review", any text but the skip label) denies', () => {
    // Breaks when: any recorded label opens the skip (a label that ends the question is still a decision).
    for (const label of ['Keep the CLI review', 'skip the cli review for this head', `${SKIP_LABEL} now`, '']) {
      const s = store({ [tap()]: { label } });
      expect(run(flagStamp(), s).action, label).toBe('deny');
    }
  });

  it('K4: a decision for another head, another branch, another repo or another step denies', () => {
    // Breaks when: the key or the head is not part of the lookup.
    const cases = [tap({ head: OTHER_HEAD }), tap({ key: 'Rev4nchist/Continuous-Claude-v3@feat/other' }), tap({ key: 'someone/else@feat/x' }), tap({ step: 'open-pr' }), tap({ step: 'ship' })];
    for (const id of cases) {
      const s = store({ [id]: { label: SKIP_LABEL } });
      expect(run(flagStamp(), s).action, id).toBe('deny');
    }
  });

  it('K5: an unreadable decision store denies (fail closed)', () => {
    // Breaks when: a read error counts as "no problem" or as a decision.
    const s = store({ [tap()]: { label: SKIP_LABEL } }, true);
    expect(run(flagStamp(), s).action).toBe('deny');
  });

  it('K6: the decision does not open a cap skip with no earn, nor any other reason', () => {
    // Breaks when: the decision check is not tied to reason === "flag".
    const s = store({ [tap()]: { label: SKIP_LABEL } });
    expect(run(stampJson({ cr_skipped: true, cr_skip_reason: 'cap', cr_finished_runs: 0, cr_partial_earned: 0 }), s).action).toBe('deny');
    expect(run(stampJson({ cr_skipped: true, cr_skip_reason: 'cli-error' }), s).action).toBe('deny');
    expect(run(stampJson({ cr_skipped: true, cr_skip_reason: 'rate-limited' }), s).action).toBe('deny');
  });

  it('K7: handle() uses the decision up at the allow: a second create with the same tap denies', () => {
    // Breaks when: the decision is never used (one tap would open any number of PRs), or is used when the create is denied.
    const rows: Record<string, Row> = { [tap()]: { label: SKIP_LABEL } };
    const s = store(rows);
    const raw = JSON.stringify(payload);
    const first = JSON.parse(handle(raw, deps(flagStamp(), s)) || '{}');
    expect(first.hookSpecificOutput?.permissionDecision).not.toBe('deny');
    expect(s.used).toEqual([tap()]);
    const second = JSON.parse(handle(raw, deps(flagStamp(), s)) || '{}');
    expect(second.hookSpecificOutput?.permissionDecision).toBe('deny');
    // A denied create (no decision) uses nothing.
    const none = store();
    handle(raw, deps(flagStamp(), none));
    expect(none.used).toEqual([]);
  });
});

describe('KT: a tap is used up only when the create can run (card tap-used-on-refused-create)', () => {
  const OPEN_PR = `open-pr\n${KEY}\n${HEAD}`;
  const OPEN_LABEL = 'Open draft PR (Recommended)';
  const rawCreate = JSON.stringify(payload);
  const verdictOf = (s: ReturnType<typeof store>): string => JSON.parse(handle(rawCreate, deps(flagStamp(), s)) || '{}').hookSpecificOutput?.permissionDecision ?? 'allow';

  it('KT1: a flag stamp with the cli-skip tap but no open-pr tap denies and leaves the cli-skip tap unused', () => {
    // Breaks when: pre-pr-gate allows and uses the tap while decision-gate denies the same command (PR 1114: Dave tapped cli-skip twice).
    const s = store({ [tap()]: { label: SKIP_LABEL } }, false, false);
    expect(verdictOf(s)).toBe('deny');
    expect(s.used).toEqual([]);
    const d = run(flagStamp(), store({ [tap()]: { label: SKIP_LABEL } }, false, false));
    expect(reasonOf(d)).toMatch(/open-pr/);
  });

  it('KT2: with both taps the create is allowed and only the cli-skip tap is used by this gate', () => {
    // Breaks when: the new check blocks the pair, or this gate uses the open-pr tap (decision-gate owns that one).
    const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL } }, false, false);
    expect(verdictOf(s)).toBe('allow');
    expect(s.used).toEqual([tap()]);
  });

  it('KT3: an open-pr tap with another label does not count', () => {
    // Breaks when: any recorded open-pr row counts, "Stop here" and "Show the PR body first" included.
    for (const label of ['Stop here', 'Show the PR body first', '']) {
      const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label } }, false, false);
      expect(verdictOf(s), label).toBe('deny');
      expect(s.used, label).toEqual([]);
    }
  });

  it('KT4: an open-pr tap for another head or another branch does not count, and the tap stays unused', () => {
    // Breaks when: the open-pr lookup ignores the head or the key.
    for (const id of [`open-pr\n${KEY}\n${OTHER_HEAD}`, `open-pr\nRev4nchist/Continuous-Claude-v3@feat/other\n${HEAD}`]) {
      const s = store({ [tap()]: { label: SKIP_LABEL }, [id]: { label: OPEN_LABEL } }, false, false);
      expect(verdictOf(s), id).toBe('deny');
      expect(s.used, id).toEqual([]);
    }
  });

  it('KT5: a store that fails to read the open-pr row denies and uses nothing', () => {
    // Breaks when: an open-pr read error counts as "present". The cli-skip read works, so only the open-pr catch is tested.
    const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL } }, 'open-pr', false);
    expect(verdictOf(s)).toBe('deny');
    expect(s.used).toEqual([]);
  });

  it('KT6: a create that names two heads denies and leaves the cli-skip tap unused (decision-gate denies two heads too)', () => {
    // Breaks when: pre-pr-gate reads only the first head, allows, and uses the tap while decision-gate refuses the create.
    for (const command of [`gh pr create --head feat/x --head feat/y --body-file ${BODY_ARG}`, `gh pr create -H feat/x -H feat/y --body-file ${BODY_ARG}`]) {
      const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL } }, false, false);
      const out = JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', session_id: 'ks-kt6', tool_input: { command }, cwd: ROOT }), deps(flagStamp(), s)) || '{}');
      expect(out.hookSpecificOutput?.permissionDecision, command).toBe('deny');
      expect(s.used, command).toEqual([]);
    }
  });

  it('KT7: the denial for a held tap names the open-pr question and the real branch, and does not send the builder back to a CLI run', () => {
    // Breaks when: the text ends with "Run pre-pr.mjs again without --skip-cr" (a paid run the case does not need) or prints a <branch> placeholder.
    const d = run(flagStamp(), store({ [tap()]: { label: SKIP_LABEL } }, false, false));
    const text = reasonOf(d);
    expect(text).toMatch(/open-pr/);
    expect(text).toMatch(/--branch feat\/x/);
    expect(text).not.toMatch(/<branch>/);
    expect(text).not.toMatch(/without --skip-cr/);
    // Counsel T1: deny() appends "Run this from the repo root ... pre-pr.mjs --body-file <file> ... runs one CodeRabbit CLI review". A held tap must not carry that footer.
    expect(text).not.toMatch(/pre-pr\.mjs --body/);
    expect(text).not.toMatch(/Run this from the repo root/);
    expect(text).not.toMatch(/runs one CodeRabbit CLI review/);
  });

  it('KT8: a create with one real head and the text --head in its title is not refused as two heads, and the tap is used once', () => {
    // Breaks when: the head count reads the title (counsel T2): a valid create is refused and the false claim "decision-gate refuses it too" is printed.
    for (const command of [`gh pr create --draft --head feat/x --title "Fix --head parsing" --body-file ${BODY_ARG}`, `gh pr create --draft --head feat/x --head feat/x --body-file ${BODY_ARG}`, `gh pr list --head feat/x && gh pr create --draft --head feat/x --body-file ${BODY_ARG}`]) {
      const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL } }, false, false);
      const out = JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', session_id: 'ks-kt8', tool_input: { command }, cwd: ROOT }), deps(flagStamp(), s)) || '{}');
      expect(out.hookSpecificOutput?.permissionDecision, command).not.toBe('deny');
      expect(s.used, command).toEqual([tap()]);
    }
  });

  it('KT9: two different heads in any spelling deny and leave the tap unused (counsel T3 and T4)', () => {
    // Breaks when: --field=head=, --raw-field=head= or a clustered -dH is not read as a head, so a second head slips past.
    const R = 'Rev4nchist/Continuous-Claude-v3';
    for (const command of [
      `gh pr create --draft --head feat/x -dH feat/y --body-file ${BODY_ARG}`,
      `gh api repos/${R}/pulls -X POST -f head=feat/x --field=head=feat/y -F body=@${BODY_ARG}`,
      `gh api repos/${R}/pulls -X POST --field=head=feat/x --raw-field=head=feat/y -F body=@${BODY_ARG}`,
    ]) {
      const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL } }, false, false);
      const out = JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', session_id: 'ks-kt9', tool_input: { command }, cwd: ROOT }), deps(flagStamp(), s)) || '{}');
      expect(out.hookSpecificOutput?.permissionDecision, command).toBe('deny');
      expect(s.used, command).toEqual([]);
    }
  });

  it('KT10: a head named only by --field=head= is the head the taps are looked up for', () => {
    // Breaks when: the gate reads the checkout branch while decision-gate reads feat/y (counsel T3): the taps of feat/x would pay for a create of feat/y.
    const R = 'Rev4nchist/Continuous-Claude-v3';
    const command = `gh api repos/${R}/pulls -X POST --field=head=feat/y -F body=@${BODY_ARG}`;
    const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL } }, false, false);
    const out = JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', session_id: 'ks-kt10', tool_input: { command }, cwd: ROOT }), deps(flagStamp(), s)) || '{}');
    expect(out.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(s.used).toEqual([]);
  });

  it('KT11 (counsel 1851 T4): an open-pr row older than the store keeps rows does not count, and the cli-skip tap stays unused', () => {
    // Breaks when: openPrDecided reads a row the store prunes at the next use (7 days, decisions.mjs MAX_AGE_MS): the gate allows, the use call deletes the expired open-pr row
    // and the cli-skip tap with it, and decision-gate then finds no open-pr tap and refuses.
    const DAY = 24 * 3600 * 1000;
    for (const [ageDays, expected] of [[8, 'deny'], [6, 'allow']] as const) {
      const at = new Date(NOW - ageDays * DAY).toISOString();
      const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL, at } }, false, false);
      expect(verdictOf(s), `${ageDays} days`).toBe(expected);
      expect(s.used, `${ageDays} days`).toEqual(expected === 'allow' ? [tap()] : []);
    }
  });

  it('KT14 (critic, closing review): an open-pr row with no time counts as stale: the store prunes such a row at the next use, so it cannot pay for the create', () => {
    // Breaks when: a row with no `at` passes openPrDecided (the store drops it during the use of the cli-skip tap and decision-gate then refuses the create).
    const s = store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL, at: null } }, false, false);
    expect(verdictOf(s)).toBe('deny');
    expect(s.used).toEqual([]);
  });

  it('KT12 (counsel 1851 T6): the denial for two heads has no pre-pr rerun footer and no CLI review advice', () => {
    // Breaks when: the two-heads denial goes through deny(), which appends "node scripts/github/pre-pr.mjs --body <file>" and "runs one CodeRabbit CLI review" (a paid run the case does not need).
    const command = `gh pr create --head feat/x --head feat/y --body-file ${BODY_ARG}`;
    const d = decide({ tool_name: 'Bash', session_id: 'ks-kt12', tool_input: { command }, cwd: ROOT }, deps(flagStamp(), store({ [tap()]: { label: SKIP_LABEL }, [OPEN_PR]: { label: OPEN_LABEL } }, false, false)));
    expect(d.action).toBe('deny');
    const text = reasonOf(d);
    expect(text).toMatch(/more than one head/);
    expect(text).not.toMatch(/pre-pr\.mjs --body/);
    expect(text).not.toMatch(/Run this from the repo root/);
    expect(text).not.toMatch(/runs one CodeRabbit CLI review/);
  });

  it('KT13 (counsel 1851 T7): a changed body file is named before the held-tap text, and "the stamp is fine" is never printed for it', () => {
    // Breaks when: stampProblem asks the open-pr question first and says "the stamp is fine" while the body hash does not match: the builder wastes a tap and meets the body denial on the next try.
    const d = run(flagStamp({ body_sha256: sha256('another body\n') }), store({ [tap()]: { label: SKIP_LABEL } }, false, false));
    expect(d.action).toBe('deny');
    const text = reasonOf(d);
    expect(text).toMatch(/body/i);
    expect(text).not.toMatch(/the stamp is fine/);
  });
});

describe('KM: one cli-skip tap serves one create (PR 576 follow-up, item 1)', () => {
  const REPO = 'Rev4nchist/Continuous-Claude-v3';
  // Second creates in other spellings: each is a PR open in the eyes of GitHub and must not ride on the tap of the first.
  const SECOND = [
    CREATE,
    `gh -R ${REPO} pr create --body-file ${BODY_ARG}`,
    `gh.exe pr create --body-file ${BODY_ARG}`,
    `gh   pr   create --body-file ${BODY_ARG}`,
    `gh api repos/${REPO}/pulls -X POST -F body=@${BODY_ARG}`,
    // A second create with no body flag: the body check sees only the first file, so only the count of creates can stop it.
    'gh pr create --fill',
    `gh -R ${REPO} pr create --fill`,
    `gh api repos/${REPO}/pulls -X POST -f title=x -f head=feat/x -f base=main`,
  ];
  const JOIN = [' && ', ' ; ', ' || ', '\n'];
  const verdict = (command: string, s: ReturnType<typeof store>): string =>
    JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', session_id: 'ks-km', tool_input: { command }, cwd: ROOT }), deps(flagStamp(), s)) || '{}').hookSpecificOutput?.permissionDecision ?? 'allow';

  it('K9: two creates in one command, in any spelling and with any joiner, deny and leave the tap unused', () => {
    // Breaks when: one tap opens two PRs in one command (same branch and head), or a denied command still uses the tap up.
    for (const second of SECOND) {
      for (const join of JOIN) {
        const s = store({ [tap()]: { label: SKIP_LABEL } });
        expect(verdict(`${CREATE}${join}${second}`, s), JSON.stringify(`${join}${second}`)).toBe('deny');
        expect(s.used, JSON.stringify(`${join}${second}`)).toEqual([]);
      }
    }
  });

  it('K9b: control: one create still uses the tap up once', () => {
    const s = store({ [tap()]: { label: SKIP_LABEL } });
    expect(verdict(CREATE, s)).not.toBe('deny');
    expect(s.used).toEqual([tap()]);
  });

  it('K10: the use call carries the label that was read, so a changed row is not used up by the earlier read', () => {
    // Breaks when: decisionUse gets no label and deletes whatever row is there (item 2, the read and use race).
    const s = store({ [tap()]: { label: SKIP_LABEL } });
    const d = deps(flagStamp(), s);
    const seen: Array<string | undefined> = [];
    const inner = d.decisionUse as (t: unknown) => { ok: boolean };
    (d as { decisionUse: unknown }).decisionUse = (t: { label?: string }) => { seen.push(t.label); return inner(t); };
    handle(JSON.stringify({ tool_name: 'Bash', session_id: 'ks-k10', tool_input: { command: CREATE }, cwd: ROOT }), d);
    expect(seen).toEqual([SKIP_LABEL]);
  });

  it('K12: an earlier gh call with the stamped body file, a separator, then a create with another body: deny and the tap stays unused', () => {
    // Breaks when: the option prefix of OPEN_SEGMENT crosses a separator, so the open text starts at the EARLIER gh call and its stamped
    // body file is read as the body of the later create (CodeRabbit finding 1 on PR 592; deny turns into allow).
    const OTHER = '/work/other-body.md';
    const FIRSTS = [`gh issue comment 1 --body-file ${BODY_ARG}`, `gh x --body-file ${BODY_ARG}`, `gh a b c --body-file ${BODY_ARG}`];
    for (const first of FIRSTS) {
      for (const join of [' ; ', ' && ', ' || ', ' | ']) {
        for (const create of [`gh pr create --body-file ${OTHER}`, 'gh pr create --fill', 'gh pr create --title t --body inline']) {
          const s = store({ [tap()]: { label: SKIP_LABEL } });
          const command = `${first}${join}${create}`;
          expect(verdict(command, s), JSON.stringify(command)).toBe('deny');
          expect(s.used, JSON.stringify(command)).toEqual([]);
        }
      }
    }
  });

  it('K12c: the same with a line end between the earlier call and the create: deny and the tap stays unused', () => {
    // Breaks when: the space between prefix tokens takes a line end, so the open text starts at the earlier gh call (seat round, item 1).
    for (const first of [`gh x --body-file ${BODY_ARG}`, `gh a b c --body-file ${BODY_ARG}`]) {
      for (const nl of ['\n', '\r\n']) {
        const s = store({ [tap()]: { label: SKIP_LABEL } });
        const command = `${first}${nl}gh pr create --fill`;
        expect(verdict(command, s), JSON.stringify(command)).toBe('deny');
        expect(s.used, JSON.stringify(command)).toEqual([]);
      }
    }
  });

  it('K12d: the create inside a command substitution after an earlier stamped call: deny and the tap stays unused', () => {
    // Breaks when: the token class is a deny-list, so `$(gh` is one more token and the open text starts at the earlier gh call (seat round, item 2).
    const s = store({ [tap()]: { label: SKIP_LABEL } });
    const command = `gh x --body-file ${BODY_ARG} $(gh pr create --fill)`;
    expect(verdict(command, s), JSON.stringify(command)).toBe('deny');
    expect(s.used, JSON.stringify(command)).toEqual([]);
  });

  it('K12e: the create inside a backtick substitution after an earlier stamped call: deny and the tap stays unused', () => {
    // Breaks when: the backtick is no anchor of OPEN_SEGMENT, so no open is found, the whole text is the body view, and the earlier stamped file is read
    // as the body of the create. This form was ALLOWED on main before this change (seat round, backtick).
    for (const create of ['gh pr create --fill', 'gh pr create --title t --body inline']) {
      const s = store({ [tap()]: { label: SKIP_LABEL } });
      const command = `gh x --body-file ${BODY_ARG} \`${create}\``;
      expect(verdict(command, s), JSON.stringify(command)).toBe('deny');
      expect(s.used, JSON.stringify(command)).toEqual([]);
    }
  });

  it('K13: a create with a global option before pr, alone and with no stamp or tap, is gated: deny', () => {
    // Breaks when: the recognizer (isPrOpenCommand) misses `gh -R <repo> pr create`, so the gate returns {} and the create passes with no stamp (CodeRabbit finding 2).
    const REPO = 'Rev4nchist/Continuous-Claude-v3';
    for (const command of [`gh -R ${REPO} pr create --fill`, `gh --repo ${REPO} pr create --fill`, `gh --repo=${REPO} pr create --title t --body inline`, `gh.exe -R ${REPO} pr create --fill`]) {
      const s = store();
      expect(verdict(command, s), command).toBe('deny');
      expect(s.used, command).toEqual([]);
    }
  });

  it('K13b: controls: a read with a global option is no open and is not gated', () => {
    // Breaks when: the widened recognizer takes a list or a view for a create.
    for (const command of ['gh pr list -R Rev4nchist/Continuous-Claude-v3', 'gh -R Rev4nchist/Continuous-Claude-v3 pr view 1', 'gh -R Rev4nchist/Continuous-Claude-v3 pr list']) {
      const s = store();
      expect(verdict(command, s), command).toBe('allow');
      expect(s.used, command).toEqual([]);
    }
  });

  it('K12b: control: an earlier gh call that is no create, then a create with the stamped body, uses the tap once', () => {
    // Breaks when: the separator class is too strict and a plain earlier gh call hides or doubles the create.
    for (const first of ['gh pr list', 'gh x', 'gh issue view 1']) {
      const s = store({ [tap()]: { label: SKIP_LABEL } });
      expect(verdict(`${first} ; gh pr create --draft --body-file ${BODY_ARG}`, s), first).not.toBe('deny');
      expect(s.used, first).toEqual([tap()]);
    }
  });
});

describe('KR: the tap is used up through the REAL store (CodeRabbit nitpick, PR 576)', () => {
  it('K8: with the real store, one tap allows one create, the second is denied, and another label never allows', async () => {
    // Breaks when: the real store changes its consumption behaviour (K7 uses a small fake that copies it).
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const real = await import('../shared/decisions-store.js');
    const file = join(mkdtempSync(join(tmpdir(), 'cli-skip-real-')), 'decisions.json');
    const saved = process.env.CCV3_DECISIONS_FILE;
    process.env.CCV3_DECISIONS_FILE = file;
    try {
      const spec = { header: 'CLI skip', question: 'Q?', options: [{ label: SKIP_LABEL }, { label: 'Keep the CLI review' }] };
      const record = (label: string) => {
        expect(real.offerWrite({ step: 'cli-skip', key: KEY, head: HEAD, spec }).ok).toBe(true);
        expect(real.decisionRecord({ step: 'cli-skip', key: KEY, head: HEAD, label })).toEqual({ ok: true });
      };
      const recordOpenPr = () => {
        const openSpec = { header: 'Open PR', question: 'Q?', options: [{ label: 'Open draft PR (Recommended)' }, { label: 'Stop here' }] };
        expect(real.offerWrite({ step: 'open-pr', key: KEY, head: HEAD, spec: openSpec }).ok).toBe(true);
        expect(real.decisionRecord({ step: 'open-pr', key: KEY, head: HEAD, label: 'Open draft PR (Recommended)' })).toEqual({ ok: true });
      };
      const realDeps = (): Deps => ({ ...deps(flagStamp()), decisionRead: real.decisionRead, decisionUse: real.decisionUse } as Deps);
      const raw = JSON.stringify({ tool_name: 'Bash', session_id: 'ks-k8-session', tool_input: { command: CREATE }, cwd: ROOT });
      const verdictOf = (): string => JSON.parse(handle(raw, realDeps()) || '{}').hookSpecificOutput?.permissionDecision ?? 'allow';
      record('Keep the CLI review');
      expect(verdictOf()).toBe('deny');
      record(SKIP_LABEL);
      recordOpenPr();
      expect(verdictOf()).toBe('allow');
      expect(verdictOf()).toBe('deny');
    } finally {
      if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
      rmSync(file, { force: true });
    }
  });

  it('K11: with the real store, a use call with a label that differs from the stored row keeps the row; the same label uses it up', async () => {
    // Breaks when: the store door ignores the label argument (item 2: a tap with another label, recorded between the read and the use, would be used up).
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const real = await import('../shared/decisions-store.js');
    const file = join(mkdtempSync(join(tmpdir(), 'cli-skip-label-')), 'decisions.json');
    const saved = process.env.CCV3_DECISIONS_FILE;
    process.env.CCV3_DECISIONS_FILE = file;
    try {
      const spec = { header: 'CLI skip', question: 'Q?', options: [{ label: SKIP_LABEL }, { label: 'Keep the CLI review' }] };
      const record = (label: string) => {
        expect(real.offerWrite({ step: 'cli-skip', key: KEY, head: HEAD, spec }).ok).toBe(true);
        expect(real.decisionRecord({ step: 'cli-skip', key: KEY, head: HEAD, label })).toEqual({ ok: true });
      };
      const t = { step: 'cli-skip' as const, key: KEY, head: HEAD };
      record('Keep the CLI review');
      expect(real.decisionUse({ ...t, label: SKIP_LABEL })).toEqual({ ok: false, reason: 'label-changed' });
      expect(real.decisionRead(t)?.label).toBe('Keep the CLI review');
      record(SKIP_LABEL);
      expect(real.decisionUse({ ...t, label: SKIP_LABEL })).toEqual({ ok: true });
      expect(real.decisionUse(t)).toEqual({ ok: false, reason: 'no-decision' });
    } finally {
      if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
      rmSync(file, { force: true });
    }
  });
});
