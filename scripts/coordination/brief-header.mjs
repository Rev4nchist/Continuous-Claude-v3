// The one header rule of a seat brief. t3-advisory-guard.ts and t3-to-seat.mjs both read it, so the guard and the
// sender cannot disagree. No imports: the guard bundles this file into its dist.
//
// The header is the block of lines above the first blank line. One exception: when that block is a single "# " title
// line, the header is the next block. A line in the body is never part of the header.
// The byte order mark is written as \uFEFF here, never as the raw character, so an editor cannot drop it.

const REVIEW_LINE = /^dave-reviewed\b/i;

/** The lines of the header block. A leading byte order mark does not count. */
export function headerLines(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const blank = (line) => line.trim() === '';
  let start = 0;
  if (/^# /.test(lines[0] ?? '') && blank(lines[1] ?? '')) {
    start = 1;
    while (start < lines.length && blank(lines[start])) start++;
  }
  const end = lines.findIndex((line, i) => i >= start && blank(line));
  return lines.slice(start, end === -1 ? lines.length : end);
}

/** The Dave-Reviewed lines of the header, in any case. */
export const reviewLines = (text) => headerLines(text).filter((line) => REVIEW_LINE.test(line));

const isOnly = (text, pattern) => {
  const found = reviewLines(text);
  return found.length === 1 && pattern.test(found[0]);
};

/** The header holds exactly one review line, and it says pending. */
export const isPending = (text) => isOnly(text, /^Dave-Reviewed: pending[ \t]*$/);

/** The header holds exactly one review line, and it says yes. Only this may be sent. */
export const isApproved = (text) => isOnly(text, /^Dave-Reviewed: yes[ \t]*$/);

/** True when any line of the whole text starts like a review line, indented or not. Used for a file with no header. */
export const mentionsReviewLine = (text) => String(text).split(/\r?\n|\r/).some((line) => REVIEW_LINE.test(line.replace(/^[\s\uFEFF]+/, '')));

/** A summary file: its name ends in -summary.md or -summary<number>.md, in any case (NTFS folds case). */
export const isSummaryName = (name) => /-summary[0-9]*\.md$/i.test(String(name));
