// A secret mask for scripts (card seat-ledger-core, counsel T2). Pure: no file, no output, no environment.
//
// COPY of `MASKS`, `SECRET_WORD`, `NAME_START`, `ASSIGNED_NAME` and `FLAG_NAME` from
// .claude/hooks/src/shared/guard-log.ts:81-121 (the pattern block starts at guard-log.ts:95). A script cannot import that TypeScript
// file, so the lines are copied as they stand. The test scripts/coordination/seat-ledger.test.mjs (row F3) reads guard-log.ts and
// fails when one pattern line of it is missing here. Change a pattern in guard-log.ts: copy the same line here in the same commit.
//
// EXTRA_MASKS adds the shapes that scripts/lib/api-scrub.mjs refuses (its SECRETS list) and the hook mask lacks: npg_, ntn_,
// sk_live_, xai-, lin_api_, sntrys_ and a PEM private key block. After this mask no api-scrub shape is left in the text.

const SECRET_WORD = '(?:key|token|secret|passw(?:or)?d|pwd|auth|credential|cookie)';
const NAME_START = '(?<![\\w.-])';
const ASSIGNED_NAME = `${NAME_START}(?=[\\w.-]*?${SECRET_WORD})([\\w.-]+)`;
const FLAG_NAME = `${NAME_START}(?=[\\w.]*-[\\w.-]*?${SECRET_WORD})([\\w.-]+)`;

/** @type {Array<[RegExp, string]>} Ordered: specific shapes first, the generic long-token catch last. */
const MASKS = [
  // A URL inside quotes may hold a password with a space: the closing quote ends it, not the space.
  [/(["'])([a-z][\w+.-]*:\/\/)[^\s/@:"']+:(?:(?!\1)[^/@])+@/gi, '$1$2***@'],
  [/(:\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1***@'],
  // `curl -u user:pass`, `curl --user user:pass`. A numeric user (`docker run -u 1000:1000`) is a uid:gid.
  // Quoting decides where the credential ends: `-u "user:two words"`, `-u user:"two words"`.
  [/(\s(?:-u[\s=]*|--user[\s=]+)")(?!\d+:)([^":]+):[^"]*"/g, '$1$2:***"'],
  [/(\s(?:-u[\s=]*|--user[\s=]+)')(?!\d+:)([^':]+):[^']*'/g, "$1$2:***'"],
  [/(\s(?:-u[\s=]*|--user[\s=]+))(?!\d+:)([^\s:"']+):(?:"[^"]*"|'[^']*'|[^\s"'])+/g, '$1$2:***'],
  // `mysql -uroot -pS3cret`: the password is glued to -p. Case matters: -P is the port.
  [/(\b(?:mysql|mariadb)\w*\b[^|;&\n]*?\s-p)(?:"[^"]*"|'[^']*'|[^\s"'])+/g, '$1***'],
  // `sshpass -p pw ssh host`
  [/(\bsshpass\s+-p\s*)(?:"[^"]*"|'[^']*'|[^\s"']+)/g, '$1***'],
  [/\b(Bearer|Basic|Token)\s+[^\s'"]+/gi, '$1 ***'],
  [new RegExp(`${ASSIGNED_NAME}(\\s*[=:]\\s*)("[^"]*"|'[^']*'|[^\\s'"]+)`, 'gi'), '$1$2***'],
  [new RegExp(`${FLAG_NAME}(\\s+)("[^"]*"|'[^']*'|[^\\s'"-][^\\s'"]*)`, 'gi'), '$1$2***'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '***'],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, '***'],
  [/\bgithub_pat_\w+/g, '***'],
  [/\bxox[abprs]-[\w-]+/g, '***'],
  [/\bnpm_[A-Za-z0-9]{20,}/g, '***'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '***'],
  [/\bAIza[\w-]{30,}/g, '***'],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '***'],
  // Any other long opaque run that mixes letters and digits (hex, base64url keys).
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g, '***'],
];

/** @type {Array<[RegExp, string]>} The api-scrub shapes the hook mask lacks. They run first: a PEM block must go whole. */
const EXTRA_MASKS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '***'],
  [/\bnpg_[A-Za-z0-9]{8,}/g, '***'],
  [/\bntn_[A-Za-z0-9]{20,}/g, '***'],
  [/\bsk_live_[A-Za-z0-9]{16,}/g, '***'],
  [/\bxai-[A-Za-z0-9]{20,}/g, '***'],
  [/\blin_api_[A-Za-z0-9]{20,}/g, '***'],
  [/\bsntrys_[A-Za-z0-9_=-]{20,}/g, '***'],
];

/** The most text the masks see. Several masks are quadratic on a long run of one character (the hook bounds its input the same way). */
export const MASK_INPUT_CHARS = 4096;

/** The part of a long text that is safe to mask: its first MASK_INPUT_CHARS, cut at a space so no word is left half. Pure. */
export function boundedForMask(text) {
  const s = String(text ?? '');
  if (s.length <= MASK_INPUT_CHARS) return s;
  let end = MASK_INPUT_CHARS;
  while (end > 0 && !/\s/.test(s[end - 1])) end -= 1;
  return s.slice(0, end);
}

/** Replace obvious credentials with `***`. Pure. The caller bounds a long text first (boundedForMask). */
export function maskSecrets(text) {
  return [...EXTRA_MASKS, ...MASKS].reduce((acc, [re, to]) => acc.replace(re, to), String(text ?? ''));
}
