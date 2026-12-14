/**
 * Property tests for pushShapesOf() in decision-gate.ts (lane re-property-tests, Win 6 of v1; brief
 * .claudedocs/adversarial/2026-12-05-fv-stage1-property-brief.md, seat rulings A1 and A2; card pbt-gate-props, C2 of
 * .claudedocs/adversarial/2026-12-13-property-testing-gpt63-review.md).
 *
 * WHY pushShapesOf: it is a pure string-to-data function (raw shell text and a tool name in, push shapes out). It needs no Deps stub, no
 * git and no files, so a few hundred generated commands run in milliseconds. The thin-guard-tables escape class (flag bundles, long-option
 * prefixes, refspec rewrites, repeated pushes) lives exactly here.
 *
 * VACUITY (testing standard: "a test must fail when its behavior breaks"). decision-gate.ts is not edited. Each invariant has:
 *   1. a LIVE property: the invariant holds on the real pushShapesOf, for every enumerated case (I3, I5: the whole table) and for fast-check
 *      commands (the planted row rides along through the `examples` parameter);
 *   2. a PLANTED row: the real output of one fixed command is cloned with ONE mutated field, and the invariant must throw on the clone;
 *   3. a MUTANT loop: each mutation is applied to the real output of every case, one case at a time. A mutation that changes nothing is
 *      skipped and counted; every other one must be rejected by an AssertionError (fc.assert wraps the error, so the loop is per case), and
 *      no other error (a TypeError in `mutate`) is allowed. This proves the cases reach what the invariant is about.
 * Each INVARIANTS row names, in `breaks`, the source change that makes its live property fail. One PROPERTY RUN line per invariant is
 * printed at the end: id, seed, numRuns, enumerated, executed, no-op skipped, rejected.
 *
 * Seed: fixed so a CI run is the same run. Set FC_SEED to try another one. A failure prints the seed and the counterexample.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pushShapesOf } from '../decision-gate.js';

type Tool = 'Bash' | 'PowerShell';
type Shapes = ReturnType<typeof pushShapesOf>;
/** One generated command and the facts the invariant needs about how it was built. */
interface Case {
  cmd: string;
  tool: Tool;
  /** I3: the long option the prefix was cut from, and whether it is one of the wide ones. */
  option?: string;
  wide?: boolean;
  /** I4: the letters before the first o of the short bundle. */
  pre?: string;
  /** I5: the expected AND-merge of the two calls' --no-recurse-submodules and --no-follow-tags. */
  noRecurse?: boolean;
  noFollowTags?: boolean;
}

const SEED = Number(process.env.FC_SEED ?? 20261205);
const NUM_RUNS = 200;
const PARAMS = { seed: SEED, numRuns: NUM_RUNS };
const TOOLS: Tool[] = ['Bash', 'PowerShell'];

beforeAll(() => {
  // The saved run output names the seed and the run count (done check of the lane).
  console.log(`[re-property-tests] fast-check seed=${SEED} numRuns=${NUM_RUNS}`);
});

// ---------- generators: git push <remote> <branch> and the pieces inserted into it ----------

const tools = fc.constantFrom<Tool>(...TOOLS);
const remotes = fc.oneof(fc.constantFrom('fork', 'origin', 'up'), fc.stringMatching(/^[a-z][a-z0-9]{1,6}$/));
// The feat/ prefix keeps a branch off the special words (HEAD, tag) that pushShapesOf reads on their own.
const branches = fc.stringMatching(/^feat\/[a-z0-9][a-z0-9-]{0,8}$/);
const tagNames = fc.stringMatching(/^v[0-9]{1,3}(\.[0-9]{1,2})?$/);
/** n remote and branch names (the only random part of the enumerated tables), the same on every run of one seed. */
const names = (n: number) => fc.sample(fc.tuple(remotes, branches), { seed: SEED, numRuns: n });

/** The long options of `git push --help` that rewrite, delete or add many remote refs. Git's own list, not read from the source. */
const UNSAFE = ['mirror', 'all', 'branches', 'tags', 'delete', 'prune', 'force', 'force-with-lease', 'force-if-includes'];
const WIDE = ['mirror', 'all'];
/** Every prefix of 2 or more characters of each name (git takes any unique prefix). `proper`: shorter than the name. */
const prefixes = (list: string[], proper = false) =>
  list.flatMap((option) => Array.from({ length: option.length - (proper ? 2 : 1) }, (_, i) => ({ option, prefix: option.slice(0, i + 2) })));

const QUIET_LONG = ['--dry-run', '--help'];
/** A short bundle that holds n or h (any position), with other letters that are not o. git reads it as a dry run or a help request. */
const quietBundle = fc
  .tuple(fc.stringMatching(/^[a-gi-mp-z]{0,3}$/), fc.constantFrom('n', 'h'), fc.stringMatching(/^[a-gi-mp-z]{0,3}$/))
  .map(([a, q, b]) => `-${a}${q}${b}`);
const quietFlag = fc.oneof(fc.constantFrom(...QUIET_LONG), quietBundle);

// ---------- invariants: each throws an AssertionError on a violation ----------

/** I1: a quiet flag (--dry-run, -n, --help, -h, any bundle with n or h) before `--` means the call pushes nothing: no shape. */
function assertI1(c: Case, shapes: Shapes): void {
  assert.equal(shapes.length, 0, `I1: ${c.cmd} must give no push shape, got ${shapes.length}`);
}

/** I2: a rewrite, delete or tag refspec marks every shape force: +src:dst, :dst, tag <name>, refs/tags/<name>. */
function assertI2(c: Case, shapes: Shapes): void {
  assert.ok(shapes.length >= 1, `I2: ${c.cmd} must give a push shape`);
  for (const s of shapes) assert.equal(s.push?.force, true, `I2: ${c.cmd} must set push.force`);
}

/** I3: any prefix of 2 or more characters of an unsafe long option sets unsafeOpt, and a prefix of mirror or all sets wideOpt too. */
function assertI3(c: Case, shapes: Shapes): void {
  assert.ok(shapes.length >= 1, `I3: ${c.cmd} must give a push shape`);
  for (const s of shapes) {
    assert.equal(s.push?.unsafeOpt, true, `I3: ${c.cmd} must set push.unsafeOpt`);
    if (c.wide) assert.equal(s.push?.wideOpt, true, `I3: ${c.cmd} must set push.wideOpt`);
  }
}

/** I4: in a short bundle git reads the o as the push option and the rest of the word as its value. So oBundle is set, and unsafeOpt is set only by f or d BEFORE the o. */
function assertI4(c: Case, shapes: Shapes): void {
  assert.ok(shapes.length >= 1, `I4: ${c.cmd} must give a push shape`);
  const unsafe = /[fd]/.test(c.pre ?? '');
  for (const s of shapes) {
    assert.equal(s.push?.oBundle, true, `I4: ${c.cmd} must set push.oBundle`);
    assert.equal(s.push?.unsafeOpt, unsafe, `I4: ${c.cmd} must have push.unsafeOpt ${unsafe} (letters before the o: "${c.pre}")`);
  }
}

/** I5: two pushes with one id merge into ONE shape that fails closed: deny flags OR, allow flags AND, in either order. */
function assertI5(c: Case, shapes: Shapes): void {
  assert.equal(shapes.length, 1, `I5: ${c.cmd} must merge to one shape, got ${shapes.length}`);
  const p = shapes[0].push;
  assert.equal(p?.unsafeOpt, true, `I5: ${c.cmd} merged unsafeOpt must be true`);
  assert.equal(p?.wideOpt, true, `I5: ${c.cmd} merged wideOpt must be true`);
  assert.equal(p?.plain, false, `I5: ${c.cmd} merged plain must be false`);
  assert.equal(p?.noRecurse, c.noRecurse, `I5: ${c.cmd} merged noRecurse must be the AND of the two calls`);
  assert.equal(p?.noFollowTags, c.noFollowTags, `I5: ${c.cmd} merged noFollowTags must be the AND of the two calls`);
}

// ---------- the case generators, one per invariant ----------

const i1Cases = fc.tuple(tools, remotes, branches, quietFlag, fc.boolean()).map(([tool, remote, branch, flag, afterRemote]): Case => ({
  tool,
  cmd: afterRemote ? `git push ${remote} ${flag} ${branch}` : `git push ${flag} ${remote} ${branch}`,
}));

const i2Cases = fc
  .tuple(tools, remotes, branches, branches, tagNames, fc.constantFrom('rewrite', 'rewrite-pair', 'delete', 'tag', 'tag-ref'))
  .map(([tool, remote, a, b, tag, form]): Case => {
    const spec = { rewrite: `+${a}`, 'rewrite-pair': `+${a}:${b}`, delete: `:${a}`, tag: `tag ${tag}`, 'tag-ref': `refs/tags/${tag}` }[form]!;
    return { tool, cmd: `git push ${remote} ${spec}` };
  });

// I3, the whole table: every prefix of every unsafe option in both shells. Only the remote and the branch are random.
const I3_TABLE = TOOLS.flatMap((tool) => prefixes(UNSAFE).map((p) => ({ tool, ...p })));
const I3_NAMES = names(I3_TABLE.length);
const i3List = I3_TABLE.map(({ tool, option, prefix }, i): Case => {
  const [remote, branch] = I3_NAMES[i];
  return { tool, option, wide: WIDE.includes(option), cmd: `git push --${prefix} ${remote} ${branch}` };
});

// pre: letters before the first o (never n, h or o). post: anything after it but n and h. A bare -o is a value option, so it is never built.
const i4Cases = fc
  .tuple(tools, remotes, branches, fc.stringMatching(/^[a-gi-mp-z0-9]{0,3}$/), fc.stringMatching(/^[a-gi-mo-z0-9]{0,3}$/))
  .filter(([, , , pre, post]) => pre + post !== '')
  .map(([tool, remote, branch, pre, post]): Case => ({ tool, pre, cmd: `git push -${pre}o${post} ${remote} ${branch}` }));

/**
 * I5, the whole structure: each proper prefix of mirror and all (the full spelling matches FORCE_LONG, sets push.force, and so is another
 * shape id: found by the first live run), the order of the two calls, and every on/off of the two allow flags in each call.
 */
const I5_TABLE = TOOLS.flatMap((tool) =>
  prefixes(WIDE, true).flatMap((p) => Array.from({ length: 32 }, (_, bits) => ({ tool, prefix: p.prefix, bits }))),
);
const I5_NAMES = names(I5_TABLE.length);
const i5List = I5_TABLE.map(({ tool, prefix, bits }, i): Case => {
  const [remote, branch] = I5_NAMES[i];
  const [unsafeFirst, plainNoRec, unsafeNoRec, plainNoTags, unsafeNoTags] = [0, 1, 2, 3, 4].map((b) => Boolean(bits & (1 << b)));
  const plain = ['git push', plainNoRec && '--no-recurse-submodules', plainNoTags && '--no-follow-tags', remote, branch].filter(Boolean).join(' ');
  const unsafe = ['git push', `--${prefix}`, unsafeNoRec && '--no-recurse-submodules', unsafeNoTags && '--no-follow-tags', remote, branch].filter(Boolean).join(' ');
  return {
    tool,
    cmd: unsafeFirst ? `${unsafe} && ${plain}` : `${plain} && ${unsafe}`,
    noRecurse: plainNoRec && unsafeNoRec,
    noFollowTags: plainNoTags && unsafeNoTags,
  };
});

// ---------- the table ----------

interface Invariant {
  id: string;
  rule: string;
  /** The source change that makes the live property fail (docs/testing-standard.md: name the change that breaks it). */
  breaks: string;
  arb: fc.Arbitrary<Case>;
  /** The whole enumerated table, when the invariant has one (I3, I5): run in full, not drawn. */
  list?: Case[];
  check: (c: Case, shapes: Shapes) => void;
  /** The planted row: one fixed command (its real output is the input to every mutant). */
  planted: Case;
  /** Mutations of the real output (I1: one fabricated shape): each must be rejected on every case it changes. */
  mutants: Array<[name: string, mutate: (real: Shapes) => Shapes]>;
}

const clone = (s: Shapes): Shapes => structuredClone(s);
/** Apply `edit` to the push part of every shape of a clone. */
const editPush = (edit: (p: NonNullable<Shapes[number]['push']>) => void) => (real: Shapes): Shapes => {
  const out = clone(real);
  for (const s of out) if (s.push) edit(s.push);
  return out;
};

const INVARIANTS: Invariant[] = [
  {
    id: 'I1',
    rule: 'a quiet flag (--dry-run, -n, --help, -h) gives no push shape',
    breaks: 'decision-gate.ts pushShapesFrom: delete the `if (quiet) return [];` line, or drop `--help` or the [nh] letters from the quiet reading',
    arb: i1Cases,
    check: assertI1,
    planted: { cmd: 'git push --dry-run fork feat/x', tool: 'Bash' },
    // The real output is empty, so there is no field to mutate: the mutant adds one fabricated push shape.
    mutants: [['extra-shape', (real) => [...clone(real), ...clone(pushShapesOf('git push fork feat/x', 'Bash'))]]],
  },
  {
    id: 'I2',
    rule: 'a rewrite, delete or tag refspec sets push.force',
    breaks: 'decision-gate.ts pushShapesFrom: drop the `+` handling, the `:dst` delete rule, the `tag <name>` rule or the refs/tags/ rule',
    arb: i2Cases,
    check: assertI2,
    planted: { cmd: 'git push fork :feat/old-branch', tool: 'Bash' },
    mutants: [['force-off', editPush((p) => { p.force = false; })]],
  },
  {
    id: 'I3',
    rule: 'a prefix (2 or more characters) of an unsafe long option sets unsafeOpt; of mirror or all, wideOpt too',
    breaks: 'decision-gate.ts readLongFlag: an option removed from UNSAFE_LONG or WIDE_LONG, or `n.startsWith(name)` changed to an exact match',
    arb: fc.constantFrom(...i3List),
    list: i3List,
    check: assertI3,
    planted: { cmd: 'git push --mirr fork feat/x', tool: 'Bash', option: 'mirror', wide: true },
    mutants: [
      ['unsafe-off', editPush((p) => { p.unsafeOpt = false; p.wideOpt = false; })],
      ['wide-off', editPush((p) => { p.wideOpt = false; })], // a no-op on the options that are not wide: skipped and counted
    ],
  },
  {
    id: 'I4',
    rule: 'in a short bundle the o ends the flags: oBundle is set, and only an f or d before the o sets unsafeOpt',
    breaks: 'decision-gate.ts appFlagsOf: test the whole bundle for [fd] instead of the letters before the o, or stop setting oBundle',
    arb: i4Cases,
    check: assertI4,
    planted: { cmd: 'git push -oforce fork feat/x', tool: 'Bash', pre: '' },
    mutants: [
      ['unsafe-on', editPush((p) => { p.unsafeOpt = true; })], // a no-op when an f or d came before the o: skipped and counted
      ['obundle-off', editPush((p) => { p.oBundle = false; })],
    ],
  },
  {
    id: 'I5',
    rule: 'two pushes of one id merge into one fail-closed shape (deny flags OR, allow flags AND), in either order',
    breaks: 'decision-gate.ts pushShapesOf: first copy wins instead of the `||=` and `&&=` merge of the dropped copy',
    arb: fc.constantFrom(...i5List),
    list: i5List,
    check: assertI5,
    planted: { cmd: 'git push fork feat/x && git push --mirr fork feat/x', tool: 'Bash', noRecurse: false, noFollowTags: false },
    mutants: [['first-wins', editPush((p) => { p.unsafeOpt = false; p.wideOpt = false; p.plain = true; })]],
  },
];

// ---------- the tests ----------

const stats: Record<string, { executed: number; noop: number; rejected: number }> = {};
const stat = (id: string) => (stats[id] ??= { executed: 0, noop: 0, rejected: 0 });

afterAll(() => {
  for (const inv of INVARIANTS) {
    const s = stat(inv.id);
    console.log(`PROPERTY RUN ${inv.id} seed=${SEED} numRuns=${NUM_RUNS} enumerated=${inv.list?.length ?? 0} executed=${s.executed} no-op-skipped=${s.noop} rejected=${s.rejected}`);
  }
});

describe.each(INVARIANTS)('pushShapesOf $id: $rule', (inv) => {
  // Change that breaks it: see `breaks` of the row.
  it('live: holds on every enumerated case and on generated commands (real pushShapesOf)', () => {
    const s = stat(inv.id);
    for (const c of inv.list ?? []) { inv.check(c, pushShapesOf(c.cmd, c.tool)); s.executed++; }
    fc.assert(fc.property(inv.arb, (c) => { inv.check(c, pushShapesOf(c.cmd, c.tool)); s.executed++; }), { ...PARAMS, examples: [[inv.planted]] });
  });

  it('planted row: the real output passes, a clone with one mutated field is rejected', () => {
    const real = pushShapesOf(inv.planted.cmd, inv.planted.tool);
    expect(() => inv.check(inv.planted, real), 'the real output of the planted command must satisfy the invariant').not.toThrow();
    for (const [name, mutate] of inv.mutants) {
      expect(() => inv.check(inv.planted, mutate(real)), `planted row, mutant ${name}`).toThrow(assert.AssertionError);
    }
  });

  it('mutants: every effective mutation is rejected by an AssertionError, and no other error is thrown', () => {
    const s = stat(inv.id);
    const cases = inv.list ?? fc.sample(inv.arb, PARAMS);
    for (const [name, mutate] of inv.mutants) {
      let rejected = 0;
      const bad: string[] = [];
      for (const c of cases) {
        const real = pushShapesOf(c.cmd, c.tool);
        const mutated = mutate(real);
        if (isDeepStrictEqual(real, mutated)) { s.noop++; continue; }
        try {
          inv.check(c, mutated);
          bad.push(`survived: ${c.cmd}`);
        } catch (e) {
          if (e instanceof assert.AssertionError) rejected++;
          else bad.push(`${(e as Error).name} (not an assertion): ${c.cmd}`);
        }
      }
      s.rejected += rejected;
      expect(bad.slice(0, 3), `${inv.id} mutant ${name}: cases the mutation changed and the invariant let through`).toEqual([]);
      expect(rejected, `${inv.id} mutant ${name} must be rejected on at least one case`).toBeGreaterThan(0);
    }
  });
});

// ---------- negative controls: what must stay unflagged (they fail under an over-deny mutant) ----------

describe('pushShapesOf negative controls', () => {
  /** decision-gate.ts:1790 STRICT_OPTS, copied (the set is not exported). The drift row reads the source text, so a change there fails here. */
  const STRICT = ['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '--porcelain', '--progress', '--no-progress'];
  /** Push options that are on no list of the gate: not strict (plain false), and not force, unsafe, wide or an o bundle. */
  const OFF_LIST = ['--no-verify', '--atomic', '--thin', '--no-thin', '--ipv4', '--ipv6', '--signed=if-asked', '-4', '-6'];
  const flags = (cmd: string, tool: Tool) => pushShapesOf(cmd, tool).map((s) => s.push!);

  it('the local STRICT_OPTS copy matches decision-gate.ts (drift check)', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'decision-gate.ts'), 'utf8');
    const m = /const STRICT_OPTS[^=]*=\s*new Set\(\[([^\]]*)\]\)/.exec(src);
    expect(m, 'STRICT_OPTS not found in decision-gate.ts').not.toBeNull();
    expect([...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1])).toEqual(STRICT);
  });

  it('an option of STRICT_OPTS keeps plain true, and sets no deny flag, in both shells', () => {
    for (const tool of TOOLS) for (const opt of STRICT) {
      const [p] = flags(`git push ${opt} fork feat/x`, tool);
      expect(p, `${tool} ${opt}`).toMatchObject({ plain: true, force: false, unsafeOpt: false, wideOpt: false, oBundle: false });
    }
  });

  it('an option off the list sets plain false and no other flag', () => {
    for (const tool of TOOLS) for (const opt of OFF_LIST) {
      const [p] = flags(`git push ${opt} fork feat/x`, tool);
      expect(p, `${tool} ${opt}`).toMatchObject({ plain: false, force: false, unsafeOpt: false, wideOpt: false, oBundle: false });
    }
  });

  it('the one-letter prefix asymmetry: --m and --a set unsafeOpt (decision-gate.ts:1847) but not wideOpt (:1849 needs 2 characters)', () => {
    for (const tool of TOOLS) for (const one of ['--m', '--a']) {
      const [p] = flags(`git push ${one} fork feat/x`, tool);
      expect(p, `${tool} ${one}`).toMatchObject({ unsafeOpt: true, wideOpt: false });
    }
  });
});
