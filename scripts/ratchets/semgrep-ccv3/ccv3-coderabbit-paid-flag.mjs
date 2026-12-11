// Fixtures for ccv3-coderabbit-paid-flag.yml. Wrong on purpose; the ratchet scan excludes this folder.
export function bad(args) {
  // ruleid: ccv3-coderabbit-paid-flag
  const one = ['review', '--use-credits'];
  // ruleid: ccv3-coderabbit-paid-flag
  args.push('--api-key');
  return one;
}

export function good(args) {
  // ok: ccv3-coderabbit-paid-flag
  const one = ['review', '--agent'];
  // ok: ccv3-coderabbit-paid-flag
  const message = 'never pass --use-credits';
  args.push(message);
  return one;
}
