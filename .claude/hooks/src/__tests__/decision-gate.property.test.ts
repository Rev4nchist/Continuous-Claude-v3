/**
 * Property tests for pushShapesOf() in decision-gate.ts (lane re-property-tests, Win 6 of v1; brief
 * .claudedocs/adversarial/2026-12-05-fv-stage1-property-brief.md, seat rulings A1 and A2).
 *
 * WHY pushShapesOf: it is a pure string-to-data function (raw shell text and a tool name in, push shapes out). It needs no Deps stub, no
 * git and no files, so a few hundred generated commands run in milliseconds. The thin-guard-tables escape class (flag bundles, long-option
 * prefixes, refspec rewrites, repeated pushes) lives exactly here.
 *
 * VACUITY (testing standard: "a test must fail when its behavior breaks"). decision-gate.ts is not edited. Each invariant has:
 *   1. a LIVE property: fast-check generates commands and the invariant holds on the real pushShapesOf;
 *   2. a PLANTED row: the real output of one fixed command is cloned with ONE mutated field, and the invariant must throw on the clone;
 *   3. a MUTANT run: the same mutation is applied to every generated command, and the live property must reject it. This proves the
 *      generator reaches the cases the invariant is about (a generator that never produced them would let the mutant pass).
 * Each INVARIANTS row names, in `breaks`, the source change that makes its live property fail.
 *
 * Seed: fixed so a CI run is the same run. Set FC_SEED to try another one. A failure prints the seed and the counterexample.
 */
import { strict as assert } from 'node:assert';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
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

beforeAll(() => {
  // The saved run output names the seed and the run count (done check of the lane).
  console.log(`[re-property-tests] fast-check seed=${SEED} numRuns=${NUM_RUNS}`);
});

// ---------- generators: git push <remote> <branch> and the pieces inserted into it ----------

const tools = fc.constantFrom<Tool>('Bash', 'PowerShell');
const remotes = fc.oneof(fc.constantFrom('fork', 'origin', 'up'), fc.stringMatching(/^[a-z][a-z0-9]{1,6}$/));
// The feat/ prefix keeps a branch off the special words (HEAD, tag) that pushShapesOf reads on their own.
const branches = fc.stringMatching(/^feat\/[a-z0-9][a-z0-9-]{0,8}$/);
const tagNames = fc.stringMatching(/^v[0-9]{1,3}(\.[0-9]{1,2})?$/);

/** The long options of `git push --help` that rewrite, delete or add many remote refs. Git's own list, not read from the source. */
const UNSAFE = ['mirror', 'all', 'branches', 'tags', 'delete', 'prune', 'force', 'force-with-lease', 'force-if-includes'];
const WIDE = ['mirror', 'all'];
/**
 * A long option and a prefix of it of 2 or more characters (git takes any unique prefix). `proper`: the prefix is shorter than the name.
 * I5 needs that: the full spelling (--all, --mirror) matches FORCE_LONG, which sets push.force, and force is part of the shape id. So
 * `git push r b && git push --all r b` is two shapes, each judged on its own, and nothing is merged. Found by the first live run.
 */
const longPrefix = (names: string[], proper = false) =>
  fc
    .constantFrom(...names)
    .chain((name) => fc.integer({ min: 2, max: proper ? name.length - 1 : name.length }).map((n) => ({ option: name, prefix: name.slice(0, n) })));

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

const i3Cases = fc.tuple(tools, remotes, branches, longPrefix(UNSAFE)).map(([tool, remote, branch, { option, prefix }]): Case => ({
  tool,
  option,
  wide: WIDE.includes(option),
  cmd: `git push --${prefix} ${remote} ${branch}`,
}));

// pre: letters before the first o (never n, h or o). post: anything after it but n and h. A bare -o is a value option, so it is never built.
const i4Cases = fc
  .tuple(tools, remotes, branches, fc.stringMatching(/^[a-gi-mp-z0-9]{0,3}$/), fc.stringMatching(/^[a-gi-mo-z0-9]{0,3}$/))
  .filter(([, , , pre, post]) => pre + post !== '')
  .map(([tool, remote, branch, pre, post]): Case => ({ tool, pre, cmd: `git push -${pre}o${post} ${remote} ${branch}` }));

const i5Cases = fc
  .tuple(tools, remotes, branches, longPrefix(WIDE, true), fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean())
  .map(([tool, remote, branch, { prefix }, unsafeFirst, plainNoRec, unsafeNoRec, plainNoTags, unsafeNoTags]): Case => {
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
  check: (c: Case, shapes: Shapes) => void;
  /** The planted row: one fixed command (its real output is the input to `mutate`). */
  planted: Case;
  /** One mutated field (I1: one fabricated shape) applied to a clone of the real output. */
  mutate: (real: Shapes) => Shapes;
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
    // The real output is empty, so there is no field to mutate: the row adds one fabricated push shape.
    mutate: (real) => [...clone(real), ...clone(pushShapesOf('git push fork feat/x', 'Bash'))],
  },
  {
    id: 'I2',
    rule: 'a rewrite, delete or tag refspec sets push.force',
    breaks: 'decision-gate.ts pushShapesFrom: drop the `+` handling, the `:dst` delete rule, the `tag <name>` rule or the refs/tags/ rule',
    arb: i2Cases,
    check: assertI2,
    planted: { cmd: 'git push fork :feat/old-branch', tool: 'Bash' },
    mutate: editPush((p) => { p.force = false; }),
  },
  {
    id: 'I3',
    rule: 'a prefix (2 or more characters) of an unsafe long option sets unsafeOpt; of mirror or all, wideOpt too',
    breaks: 'decision-gate.ts readLongFlag: an option removed from UNSAFE_LONG or WIDE_LONG, or `n.startsWith(name)` changed to an exact match',
    arb: i3Cases,
    check: assertI3,
    planted: { cmd: 'git push --mirr fork feat/x', tool: 'Bash', option: 'mirror', wide: true },
    mutate: editPush((p) => { p.unsafeOpt = false; p.wideOpt = false; }),
  },
  {
    id: 'I4',
    rule: 'in a short bundle the o ends the flags: oBundle is set, and only an f or d before the o sets unsafeOpt',
    breaks: 'decision-gate.ts appFlagsOf: test the whole bundle for [fd] instead of the letters before the o, or stop setting oBundle',
    arb: i4Cases,
    check: assertI4,
    planted: { cmd: 'git push -oforce fork feat/x', tool: 'Bash', pre: '' },
    mutate: editPush((p) => { p.unsafeOpt = true; }),
  },
  {
    id: 'I5',
    rule: 'two pushes of one id merge into one fail-closed shape (deny flags OR, allow flags AND), in either order',
    breaks: 'decision-gate.ts pushShapesOf: first copy wins instead of the `||=` and `&&=` merge of the dropped copy',
    arb: i5Cases,
    check: assertI5,
    planted: { cmd: 'git push fork feat/x && git push --mirr fork feat/x', tool: 'Bash', noRecurse: false, noFollowTags: false },
    mutate: editPush((p) => { p.unsafeOpt = false; p.wideOpt = false; p.plain = true; }),
  },
];

// ---------- the tests ----------

describe.each(INVARIANTS)('pushShapesOf $id: $rule', (inv) => {
  // Change that breaks it: see `breaks` of the row.
  it('live: holds on generated commands (real pushShapesOf)', () => {
    fc.assert(fc.property(inv.arb, (c) => inv.check(c, pushShapesOf(c.cmd, c.tool))), PARAMS);
  });

  it('planted row: the real output passes, a clone with one mutated field is rejected', () => {
    const real = pushShapesOf(inv.planted.cmd, inv.planted.tool);
    expect(() => inv.check(inv.planted, real), 'the real output of the planted command must satisfy the invariant').not.toThrow();
    expect(() => inv.check(inv.planted, inv.mutate(real))).toThrow(assert.AssertionError);
  });

  it('mutant: the live property rejects the same mutation on every generated command', () => {
    const mutant = fc.property(inv.arb, (c) => inv.check(c, inv.mutate(pushShapesOf(c.cmd, c.tool))));
    expect(() => fc.assert(mutant, PARAMS)).toThrow();
  });
});
