// Fixtures for ccv3-coderabbit-paid-flag.yml. Wrong on purpose; the ratchet scan excludes this folder.
export function bad(args) {
  // ruleid: ccv3-coderabbit-paid-flag
  const one = ['review', '--use-credits'];
  // ruleid: ccv3-coderabbit-paid-flag
  args.push('--api-key');
  return one;
}

// The shapes an array-only match missed (security and critic review of 165d06c0): a constant, upper case, the paid comment text.
// ruleid: ccv3-coderabbit-paid-flag
export const FLAG = '--use-credits';
// ruleid: ccv3-coderabbit-paid-flag
export const SHOUT = '--API-KEY=abc';
// ruleid: ccv3-coderabbit-paid-flag
export const PAID = '@coderabbitai review --use-credits';

// Card semgrep-ccv3-followups, gap 4: ship-ask.mjs shows the paid comment in the tap question. The rule allows that one declaration, not the whole file.
export function tapText(full) {
  // ok: ccv3-coderabbit-paid-flag
  const paidText = full ? '@coderabbitai full review --use-credits' : '@coderabbitai review --use-credits';
  return paidText;
}

// The same text under another name, or in another place of that file, is still a finding.
export function sameTextElsewhere(full, post) {
  // ruleid: ccv3-coderabbit-paid-flag
  const body = full ? '@coderabbitai full review --use-credits' : '@coderabbitai review --use-credits';
  // ruleid: ccv3-coderabbit-paid-flag
  post('@coderabbitai review --use-credits');
  return body;
}

export function good(args) {
  // ok: ccv3-coderabbit-paid-flag
  const one = ['review', '--agent'];
  // ok: ccv3-coderabbit-paid-flag
  const message = 'never pass --use-credits';
  args.push(message);
  return one;
}
