/**
 * lane-say-warn.test.mjs -- card comms-latency, part (1). `lane.mjs say` warns when a word meant for the seat goes with no --to.
 * Seat ruling 12-09 11:2x CST: the text below, both paths stay (the lane DM is the log; SendMessage wakes the seat), exit code and banner unchanged.
 *
 * Failure list, each with the source change that turns it red:
 *   W1  a seat word with no --to from a builder gives the warning text of the ruling      -> drop the warning, or change its wording
 *   W2  any --to value gives no warning                                                    -> warn when --to is set
 *   W3  a text that does not start with a seat word gives no warning                       -> match a seat word anywhere in the text
 *   W4  the seat itself gets no warning                                                    -> skip the sender check
 *   W5  every listed seat word warns, in any letter case, after leading blanks             -> a shorter word list, or a case-sensitive match
 *   W6  a seat word inside a longer word does not warn (ENDING, STARTUP)                    -> drop the word boundary
 *   W7  an empty body or a body of blanks gives no warning                                  -> warn on an empty text
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SEAT_WORDS, SEAT_WARN_TEXT, seatWordNoTo, sayWarning } from './lane-say-warn.mjs';

const WANT = 'WARN: this word looks meant for the seat and has no --to. A lane say does not wake an idle seat. Also send it to the seat with SendMessage, and add --to <seat name> here.';

describe('lane say seat-word warning', () => {
  it('W1 a seat word with no --to from a builder gives the text of the ruling', () => {
    assert.equal(SEAT_WARN_TEXT, WANT);
    assert.equal(sayWarning({ body: 'START pre-pr on the head', to: null, sender: 'Flake budgets #0a92d79e' }), WANT);
  });
  it('W2 any --to value gives no warning', () => {
    assert.equal(sayWarning({ body: 'START pre-pr on the head', to: '8920e6c2', sender: 'Flake budgets #0a92d79e' }), null);
    assert.equal(sayWarning({ body: 'START pre-pr on the head', to: 'a-builder', sender: 'Flake budgets #0a92d79e' }), null);
  });
  it('W3 a text that does not start with a seat word gives no warning', () => {
    assert.equal(sayWarning({ body: 'the START word is sent by SendMessage', to: null, sender: 'x' }), null);
    assert.equal(sayWarning({ body: '10:12 CST status note for all', to: null, sender: 'x' }), null);
  });
  it('W4 the seat itself gets no warning', () => {
    assert.equal(sayWarning({ body: 'WRAP now', to: null, sender: 'RE Program Seat #8920e6c2' }), null);
  });
  it('W5 every listed seat word warns, in any case, after leading blanks', () => {
    assert.ok(SEAT_WORDS.length >= 11);
    for (const w of SEAT_WORDS) {
      assert.equal(seatWordNoTo(`${w} on head abc`, null), true, w);
      assert.equal(seatWordNoTo(`  ${w.toLowerCase()}: done`, null), true, w);
    }
  });
  it('W6 a seat word inside a longer word does not warn', () => {
    assert.equal(seatWordNoTo('ENDING the day', null), false);
    assert.equal(seatWordNoTo('STARTUP note', null), false);
    assert.equal(seatWordNoTo('READYING the head', null), false);
  });
  it('W7 an empty body or blanks give no warning', () => {
    assert.equal(seatWordNoTo('', null), false);
    assert.equal(seatWordNoTo('   ', null), false);
  });
});
