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

export function good(args) {
  // ok: ccv3-coderabbit-paid-flag
  const one = ['review', '--agent'];
  // ok: ccv3-coderabbit-paid-flag
  const message = 'never pass --use-credits';
  args.push(message);
  return one;
}
