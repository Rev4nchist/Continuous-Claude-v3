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

// Card semgrep-ccv3-followups, gap 4: the one allowed declaration lives in ship-ask.mjs and is judged by ccv3-coderabbit-paid-flag-ship-ask.
// Here, in every other file of scripts/github, the same declaration is a finding (critic and aegis on bd58b541).
export function tapTextCopiedElsewhere(full, post) {
  // ruleid: ccv3-coderabbit-paid-flag
  const paidText = full ? '@coderabbitai full review --use-credits' : '@coderabbitai review --use-credits';
  post(paidText);
  // ruleid: ccv3-coderabbit-paid-flag
  post('@coderabbitai review --use-credits');
}

export function good(args) {
  // ok: ccv3-coderabbit-paid-flag
  const one = ['review', '--agent'];
  // ok: ccv3-coderabbit-paid-flag
  const message = 'never pass --use-credits';
  args.push(message);
  return one;
}
