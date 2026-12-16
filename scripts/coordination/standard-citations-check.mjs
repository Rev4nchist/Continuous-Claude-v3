#!/usr/bin/env node
// Check that every `lane-board*.md:N` citation in docs/coordination/standard.md
// points at an existing line, and that a quoted text after the citation sits on
// that line. It reads files only. Exit 0: all resolve. Exit 1: a problem. Exit 2: bad input.
//
// A citation is a backtick span `name.md:N` or `name.md:N-M`, optionally followed by a
// quoted text ("..."). A table cell writes a pipe inside the quote as `\|`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CITE = /`((?:[\w.\/-]*\/)?lane-board[\w-]*\.md):(\d+)(?:-(\d+))?`(?:[ \t]*"([^"\n]*)")?/g;

// Where a bare file name lives. A name with a folder in it is used as written.
const HOMES = {
  'lane-board.md': '.claude/rules-ondemand/lane-board.md',
  'lane-board-reference.md': '.claude/rules-ondemand/lane-board-reference.md',
  'lane-board-claude-md-pointer.md': 'docs/harness/lane-board-claude-md-pointer.md',
};

export function findCitations(standardText) {
  const out = [];
  const lines = standardText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    CITE.lastIndex = 0;
    let m;
    while ((m = CITE.exec(lines[i]))) {
      out.push({
        at: i + 1,
        file: m[1],
        from: Number(m[2]),
        to: m[3] ? Number(m[3]) : Number(m[2]),
        quote: m[4] === undefined ? null : m[4].replace(/\\\|/g, '|'),
      });
    }
  }
  return out;
}

// readText(relPath) returns the file text, or null when the file is missing.
export function checkCitations(standardText, readText) {
  const cites = findCitations(standardText);
  const problems = [];
  for (const c of cites) {
    const base = c.file.split('/').pop();
    const rel = c.file.includes('/') ? c.file : HOMES[base];
    if (!rel) {
      problems.push(`standard.md:${c.at} ${c.file}:${c.from} - no known folder for this file name`);
      continue;
    }
    const text = readText(rel);
    if (text === null) {
      problems.push(`standard.md:${c.at} ${rel}:${c.from} - the file does not exist`);
      continue;
    }
    const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
    if (c.from < 1 || c.to < c.from || c.to > lines.length) {
      problems.push(`standard.md:${c.at} ${rel}:${c.from}${c.to !== c.from ? '-' + c.to : ''} - past the end (the file has ${lines.length} lines)`);
      continue;
    }
    if (c.quote !== null) {
      const hit = lines.slice(c.from - 1, c.to).some((l) => l.includes(c.quote));
      if (!hit) {
        problems.push(`standard.md:${c.at} ${rel}:${c.from} - the line does not hold the quoted text "${c.quote.slice(0, 60)}"`);
      }
    }
  }
  return { citations: cites.length, problems };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const stdPath = path.join(root, 'docs', 'coordination', 'standard.md');
  if (!fs.existsSync(stdPath)) {
    console.error(`standard-citations: ${stdPath} does not exist`);
    process.exit(2);
  }
  const readText = (rel) => {
    const p = path.join(root, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  };
  const { citations, problems } = checkCitations(fs.readFileSync(stdPath, 'utf8'), readText);
  if (citations === 0) {
    console.error('standard-citations: found 0 citations; the check would pass on nothing');
    process.exit(2);
  }
  for (const p of problems) console.log(`FAIL ${p}`);
  console.log(`standard-citations: ${citations} citation(s), ${problems.length} problem(s)`);
  process.exit(problems.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
