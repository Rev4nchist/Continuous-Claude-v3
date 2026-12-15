// Fixtures for ccv3-coderabbit-paid-flag-ship-ask.yml. Wrong on purpose; the ratchet scan excludes this folder.
// ship-ask.mjs shows the paid comment in the tap question. The rule allows that one declaration and nothing else in the file.
export function tapText(full) {
  // ok: ccv3-coderabbit-paid-flag-ship-ask
  const paidText = full ? '@coderabbitai full review --use-credits' : '@coderabbitai review --use-credits';
  return paidText;
}

// The same text under another name, or in another place of the file, is still a finding.
export function sameTextElsewhere(full, post) {
  // ruleid: ccv3-coderabbit-paid-flag-ship-ask
  const body = full ? '@coderabbitai full review --use-credits' : '@coderabbitai review --use-credits';
  // ruleid: ccv3-coderabbit-paid-flag-ship-ask
  post('@coderabbitai review --use-credits');
  // ruleid: ccv3-coderabbit-paid-flag-ship-ask
  post('--use-credits');
  return body;
}

// CLI run 1 at 6c90d3d2: the condition of the allowed declaration is the plain name full. A prohibited literal in the condition is a finding.
export function literalInCondition(post) {
  // ruleid: ccv3-coderabbit-paid-flag-ship-ask
  const paidText = post('@coderabbitai review --use-credits') ? '@coderabbitai full review --use-credits' : '@coderabbitai review --use-credits';
  return paidText;
}

export function good(args) {
  // ok: ccv3-coderabbit-paid-flag-ship-ask
  args.push('never pass --use-credits');
}
