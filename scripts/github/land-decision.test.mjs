// Tests for land-decision.mjs, the land-pr.ps1 check of Dave's land tap. Run: node --test scripts/github/land-decision.test.mjs
// Each case runs the real script against a temp decision store (CCV3_DECISIONS_FILE). Nothing is mocked.
//
// Failure modes:
//   LD1 a PR with no decision lands                              (check must exit 1)
//   LD2 Keep open, Return to draft or a non-land label lands     (check must exit 1)
//   LD3 a tap for an earlier head lands the moved head           (check must exit 1)
//   LD4 a tap for another PR lands this one                      (check must exit 1)
//   LD5 Land now or Land when READY for this head is refused     (check must exit 0)
//   LD6 the tap is not used up after the merge                   (use, then check must exit 1)
//   LD7 use deletes the tap of another PR or head                (the other tap must stay)
//   LD8 a corrupt store lands                                    (check must exit 1)
//   LD9 the refusal text tells Dave to type a command            (no "/pathway <", no "/slot pay")
//   LD10 bad usage exits 0                                       (exit 2)
//   LD14 a tap on a card lands when the card is gone, changed or unreadable, or named by a short hash: a fallback to "no card" (check must exit 1)
//   LD16 the refusal for an app PR names a command that asks about the CCv3 PR of that number                                    (full path and --repo)
//   LD15 the card is searched by head, so a tap that a carry moved to a new head is refused                                      (check must exit 0)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./land-decision.mjs', import.meta.url));
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const REPO = 'Rev4nchist/Continuous-Claude-v3';
const dir = mkdtempSync(join(tmpdir(), 'land-decision-'));
after(() => rmSync(dir, { recursive: true, force: true }));
let storeFile;
let n = 0;
beforeEach(() => { storeFile = join(dir, `decisions-${n++}.json`); });

const run = (args) => spawnSync('node', [script, ...args], { encoding: 'utf8', env: { ...process.env, CCV3_DECISIONS_FILE: storeFile } });

/** Dave's tap, through the real store: an offer that holds the label, then the decision. `tree` binds it to a card. */
async function tap(pr, head, label, tree) {
  process.env.CCV3_DECISIONS_FILE = storeFile;
  const s = await import('./lib/decisions.mjs');
  const key = s.decisionKey({ repo: REPO, pr });
  const spec = { header: 'Land', question: 'Land it?', options: [{ label }, { label: 'Some other option' }] };
  assert.equal(s.offerWrite({ step: 'land', key, head, spec, tree }).ok, true);
  assert.deepEqual(s.decisionRecord({ step: 'land', key, head, label }), { ok: true });
}
/** One saved card of PR 7 beside the store of this row. Returns its tree value and the path of its text. */
async function card() {
  const { cardTreeOf, writeLiveCard } = await import('./lib/live-card.mjs');
  storeFile = join(dir, `card-${n++}`, 'decisions.json');
  const folder = join(storeFile, '..', 'pr-cards');
  const row = writeLiveCard({ dir: folder, pr: 7, head: HEAD, band: 'MID', hold: false, prTitle: 'x', text: 'Approve and merge PR 7 at aaaaaaa?', writer: '{}', title: '{}', by: '3917a095' });
  return { tree: cardTreeOf(row.cardSha256), text: join(folder, `7-${row.cardSha256}.txt`) };
}
const check = (pr, head = HEAD) => run(['check', String(pr), '--repo', REPO, '--head', head]);
const use = (pr, head = HEAD) => run(['use', String(pr), '--repo', REPO, '--head', head]);

/** A tap the way ship-ask writes it for an app repo: the key holds the lowercase name. */
async function tapKey(key, pr, head, label) {
  process.env.CCV3_DECISIONS_FILE = storeFile;
  const s = await import('./lib/decisions.mjs');
  const k = s.decisionKey({ repo: key, pr });
  const spec = { header: 'Land', question: 'Land it?', options: [{ label }, { label: 'Some other option' }] };
  assert.equal(s.offerWrite({ step: 'land', key: k, head, spec }).ok, true);
  assert.deepEqual(s.decisionRecord({ step: 'land', key: k, head, label }), { ok: true });
}

describe('land-decision repo case (repo-from-folder part B)', () => {
  it('LD11 a mixed-case app repo finds the tap that ship-ask wrote under the lowercase key', async () => {
    await tapKey('acme/app-one', 7, HEAD, 'Land now (Recommended)');
    const r = run(['check', '7', '--repo', 'Acme/App-One', '--head', HEAD]);
    assert.equal(r.status, 0, r.stdout);
  });

  it('LD12 the CCv3 name in any case finds the CCv3 key, and an app tap is not found under another repo', async () => {
    await tapKey(REPO, 7, HEAD, 'Land now (Recommended)');
    assert.equal(run(['check', '7', '--repo', 'REV4NCHIST/CONTINUOUS-CLAUDE-V3', '--head', HEAD]).status, 0);
    assert.equal(run(['check', '7', '--repo', 'acme/app-one', '--head', HEAD]).status, 1);
  });

  it('LD13 use with a mixed-case app repo uses up the tap', async () => {
    await tapKey('acme/app-one', 7, HEAD, 'Land now (Recommended)');
    assert.equal(run(['use', '7', '--repo', 'ACME/App-One', '--head', HEAD]).status, 0);
    assert.equal(run(['check', '7', '--repo', 'acme/app-one', '--head', HEAD]).status, 1);
  });
});

describe('land-decision', () => {
  it('LD1 refuses a PR with no decision and names the question', () => {
    const r = check(7);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /ship-ask\.mjs land --pr 7/);
  });

  it('LD16 the refusal for an app PR names the full script path and the repo; the CCv3 text stays', () => {
    const app = run(['check', '7', '--repo', 'Acme/App-One', '--head', HEAD]);
    assert.equal(app.status, 1);
    assert.match(app.stdout, /node '[^']+\/scripts\/github\/ship-ask\.mjs' land --pr 7 --repo acme\/app-one --json/);
    assert.match(check(7).stdout, /run node scripts\/github\/ship-ask\.mjs land --pr 7 --json and pass/);
    const odd = run(['check', '7', '--repo', 'acme/app; echo x', '--head', HEAD]);
    assert.equal(odd.status, 1);
    assert.match(odd.stdout, /--repo <owner\/repo> --json/);
    assert.doesNotMatch(odd.stdout, /echo x/);
  });

  it('LD2 refuses Keep open, Return to draft and any other label', async () => {
    for (const label of ['Keep open', 'Return to draft', 'Land never']) {
      await tap(7, HEAD, label);
      assert.equal(check(7).status, 1, label);
    }
  });

  it('LD3 refuses a tap for another head', async () => {
    await tap(7, OTHER, 'Land now (Recommended)');
    assert.equal(check(7, HEAD).status, 1);
  });

  it('LD4 refuses a tap for another PR', async () => {
    await tap(8, HEAD, 'Land now (Recommended)');
    assert.equal(check(7).status, 1);
  });

  it('LD5 accepts Land now and Land when READY for this PR and head', async () => {
    await tap(7, HEAD, 'Land now (Recommended)');
    assert.equal(check(7).status, 0);
    storeFile = join(dir, `decisions-${n++}.json`);
    await tap(7, HEAD, 'Land when READY (Recommended)');
    assert.equal(check(7).status, 0);
  });

  it('LD6 use takes the tap up: the same land is refused after it', async () => {
    await tap(7, HEAD, 'Land now (Recommended)');
    assert.equal(check(7).status, 0);
    assert.equal(use(7).status, 0);
    assert.equal(check(7).status, 1);
  });

  it('LD7 use keeps the taps of another PR and another head', async () => {
    await tap(7, HEAD, 'Land now (Recommended)');
    await tap(8, HEAD, 'Land now (Recommended)');
    await tap(7, OTHER, 'Land now (Recommended)');
    use(7, HEAD);
    assert.equal(check(8).status, 0);
    assert.equal(check(7, OTHER).status, 0);
  });

  it('LD8 refuses when the store is corrupt', () => {
    writeFileSync(storeFile, '{ not json');
    assert.equal(check(7).status, 1);
  });

  it('LD9 no refusal text tells Dave to type a command', () => {
    const r = check(7);
    assert.doesNotMatch(r.stdout + r.stderr, /\/pathway <|\/slot pay|run \/pathway/i);
  });

  it('LD14 a tap on a card lands only while that card stands unchanged under the full hash; oneTap is not "on" here, and that opens nothing', async () => {
    const good = await card();
    await tap(7, HEAD, 'Land now', good.tree);
    assert.equal(check(7).status, 0, check(7).stdout);
    const refused = (why) => { const r = check(7); assert.equal(r.status, 1, why); assert.match(r.stdout, /REFUSED: the card that Dave read|REFUSED: the tap names a card/, why); assert.match(r.stdout, /ship-ask\.mjs land --pr 7/); };
    writeFileSync(good.text, 'Approve and merge PR 7 at aaaaaab?');
    refused('one letter changed');
    rmSync(good.text);
    refused('the text is gone');
    mkdirSync(good.text);
    refused('the text cannot be read');
    const other = await card();
    await tap(7, HEAD, 'Land now', other.tree.slice(0, 17));
    refused('the first 12 characters of the hash');
  });

  it('LD15 the card is found by its hash, so a tap that a carry moved to a new head still lands', async () => {
    const good = await card();
    await tap(7, OTHER, 'Land when READY (from the review pick)', good.tree);
    assert.equal(check(7, OTHER).status, 0, check(7, OTHER).stdout);
  });

  it('LD10 bad usage exits 2', () => {
    assert.equal(run([]).status, 2);
    assert.equal(run(['check', 'x', '--head', HEAD]).status, 2);
    assert.equal(run(['check', '7']).status, 2);
    assert.equal(run(['wipe', '7', '--head', HEAD]).status, 2);
  });
});
