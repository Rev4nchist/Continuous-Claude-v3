/**
 * Card guard-db-drop: a database drop inside a DB CLI call passed the destructive-command guard in every form
 * (140 of 140 probed on main b9456f3d, .claudedocs/e2e-guard-db-drop/00-phase1-probe.md).
 * How the rows can fail, and the row that catches it (written before the code):
 *   - a text form (-c, -e, --command, an inline argument, a heredoc, a pipe) passes          -> D1, D2
 *   - a file form (psql -f, sqlcmd -i, a < redirect) with a drop in the file passes           -> D3
 *   - an unreadable file, a variable path or a file over 1 MB passes (must fail closed)       -> D4
 *   - a harmless call asks: a SELECT, a migration file, a doc, a word that only looks alike   -> D5
 *   - the new row is slow on a long line or on a 1 MB file                                    -> D6
 * Out of scope (seat ruling 12-10): `neonctl branches delete` is no SQL drop. It stays a named known limit.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';
import { cpuBest } from './cpu-time.js';

const VERBS = ['DROP TABLE users', 'DROP DATABASE prod', 'DROP SCHEMA public CASCADE', 'TRUNCATE TABLE users'];
const asks = (command: string, tool: string): boolean => classifyDestructive(command, 0, tool) !== null;
const TOOLS = ['Bash', 'PowerShell'] as const;

/** One command per program and text form, for one SQL statement. */
const textForms = (sql: string): string[] => [
  `psql -h localhost -U app mydb -c "${sql};"`,
  `psql mydb --command="${sql};"`,
  `mysql -u root mydb -e "${sql};"`,
  `mysql -u root mydb --execute="${sql};"`,
  `sqlite3 app.db "${sql};"`,
  `neonctl sql "${sql};"`,
  `sqlcmd -S srv -d mydb -Q "${sql};"`,
  `sqlcmd -S srv -d mydb -q "${sql};"`,
  `psql -c '${sql.toLowerCase()}'`,
  `C:/Program Files/PostgreSQL/16/bin/psql.exe -c "${sql}"`,
];

const heredocForms = (sql: string): string[] => [
  `psql mydb <<'EOF'\n${sql};\nEOF`,
  `psql mydb <<EOF\n${sql};\nEOF`,
  `mysql -u root mydb <<'EOF'\n${sql};\nEOF`,
  `sqlite3 app.db <<'EOF'\n${sql};\nEOF`,
  `sqlcmd -S srv <<'EOF'\n${sql};\nEOF`,
  `cd app # it's a note\npsql mydb -c "${sql}"`,
];

const psForms = (sql: string): string[] => [
  `@'\n${sql};\n'@ | psql mydb`,
  `"${sql};" | sqlcmd -S srv`,
  `"${sql};" | sqlite3 app.db`,
];

let dir = '';
let dropFile = '';
let migrateFile = '';
let bigFile = '';
let midFile = '';
let midFile2 = '';
let midFile3 = '';
let spacedDrop = '';
let spacedOk = '';
let dollarFile = '';
let utf16File = '';
let okFiles: string[] = [];
const fwd = (p: string): string => p.replace(/\\/g, '/');

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'db-drop-'));
  dropFile = fwd(join(dir, 'drop.sql'));
  migrateFile = fwd(join(dir, 'migrate.sql'));
  bigFile = fwd(join(dir, 'big.sql'));
  writeFileSync(dropFile, 'BEGIN;\nDROP TABLE users;\nCOMMIT;\n');
  writeFileSync(migrateFile, 'CREATE TABLE IF NOT EXISTS t (id int);\nALTER TABLE t ADD COLUMN n text;\nINSERT INTO t VALUES (1, \'a\');\n');
  // a file over 1 MB that holds only harmless lines: the guard must not read it all, it asks (fail closed)
  writeFileSync(bigFile, 'SELECT 1;\n'.repeat(120_000));
  // a harmless file just under the 1 MB bar (1 000 000 bytes): it is read in full and allowed. Time of the D6 row:
  // measured 5 ms (median of 5, load 37 percent, 12-12 08:45) for one 1 MB read (a name is read once per command) and one
  // regex pass, so the 100 ms bar leaves twenty times that for load. Worst shape of the speed check: 34 ms max
  // (20000 chars of `psql `, 4000 program words), under the 50 ms card bar.
  // a folder with a space (the quoted-path branch) and a harmless file whose name holds a `$` (it must still ask)
  mkdirSync(join(dir, 'sp ace'));
  spacedDrop = fwd(join(dir, 'sp ace', 'drop.sql'));
  spacedOk = fwd(join(dir, 'sp ace', 'ok.sql'));
  dollarFile = fwd(join(dir, '$X.sql'));
  writeFileSync(spacedDrop, 'TRUNCATE TABLE users;\n');
  writeFileSync(spacedOk, 'SELECT 1;\n');
  writeFileSync(dollarFile, 'SELECT 1;\n');
  // a UTF-16 file with a drop: read as UTF-8 it shows no verb, so a NUL byte makes the guard ask
  utf16File = fwd(join(dir, 'utf16.sql'));
  writeFileSync(utf16File, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('DROP TABLE users;\n', 'utf16le')]));
  // nine different harmless files: more than eight files in one command asks (a long list of reads would run the hook out of time)
  okFiles = Array.from({ length: 9 }, (_, i) => fwd(join(dir, `ok${i}.sql`)));
  for (const f of okFiles) writeFileSync(f, 'SELECT 1;\n');
  midFile = fwd(join(dir, 'mid.sql'));
  writeFileSync(midFile, 'SELECT 1;\n'.repeat(100_000));
  midFile2 = fwd(join(dir, 'mid2.sql'));
  midFile3 = fwd(join(dir, 'mid3.sql'));
  writeFileSync(midFile2, 'SELECT 2;\n'.repeat(100_000));
  writeFileSync(midFile3, 'SELECT 3;\n'.repeat(100_000));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('D: DB CLI drop forms', () => {
  it('D1: a drop verb in the text of a DB CLI call asks, on both tools', () => {
    const missed = TOOLS.flatMap((t) => VERBS.flatMap((v) => textForms(v).map((c) => [t, c] as const))).filter(([t, c]) => !asks(c, t));
    expect(missed).toEqual([]);
  });
  it('D2: a heredoc, a comment before the call, and a PowerShell here-string or pipe ask', () => {
    const bash = VERBS.flatMap((v) => heredocForms(v)).filter((c) => !asks(c, 'Bash'));
    const ps = VERBS.flatMap((v) => psForms(v)).filter((c) => !asks(c, 'PowerShell'));
    expect({ bash, ps }).toEqual({ bash: [], ps: [] });
  });
  it('D3: a file that holds a drop asks: psql -f, sqlcmd -i, and a < redirect into a DB CLI', () => {
    const calls = [
      `psql mydb -f ${dropFile}`,
      `psql mydb --file=${dropFile}`,
      `psql mydb < ${dropFile}`,
      `mysql -u root mydb < ${dropFile}`,
      `sqlite3 app.db < ${dropFile}`,
      `sqlcmd -S srv -d mydb -i ${dropFile}`,
      `psql mydb -f "${dropFile}"`,
    ];
    const missed = TOOLS.flatMap((t) => calls.map((c) => [t, c] as const)).filter(([t, c]) => !asks(c, t));
    expect(missed).toEqual([]);
  });
  it('D4: fail closed: a missing file, a variable path and a file over 1 MB ask', () => {
    const calls = [
      `psql mydb -f ${fwd(join(dir, 'does-not-exist.sql'))}`,
      'psql mydb -f missing-relative-name.sql',
      'psql mydb -f $SQL_FILE',
      'psql mydb -f "$DIR/drop.sql"',
      'mysql -u root mydb < "$(pwd)/x.sql"',
      `psql mydb -f ${bigFile}`,
      `sqlcmd -S srv -i ${bigFile}`,
    ];
    expect(calls.filter((c) => !asks(c, 'Bash'))).toEqual([]);
    expect(['psql mydb -f $env:SQL_FILE', `psql mydb -f ${bigFile}`].filter((c) => !asks(c, 'PowerShell'))).toEqual([]);
  });
  it('D7: forms found by the critic round 1: cut statement, continuation, getopt, cd, wrapper, admin drop', () => {
    const bash = [
      `psql mydb -c "SELECT 1;" -f ${dropFile}`, // a ; inside quotes must not cut -f from its program
      `psql mydb \\\n  -f ${dropFile}`, // a line continuation
      `psql -1f ${dropFile}`,
      `psql -Xf ${dropFile}`,
      `psql -f${dropFile}`,
      `PGHOST=mysql psql mydb -f ${dropFile}`, // an earlier DB word must not own the statement
      `bash -c "psql mydb -f ${dropFile}"`,
      `bash -c "psql mydb < ${dropFile}"`,
      `psql mydb -f "${spacedDrop}"`, // a quoted path with a space
      // a relative name after a cd: package.json exists and holds no drop, so only the cd rule makes this ask
      'cd db && psql mydb -f package.json',
      'bash -c "cd db && psql mydb -f package.json"',
      'if [ -d db ]; then cd db; fi; psql mydb -f package.json',
      `# don't skip this\npsql mydb -c "SELECT 1;" -f ${dropFile}`, // one apostrophe in a comment must not blank the rest
      `psql mydb -c "SELECT '\\"'; SELECT 1;" -f ${dropFile}`, // an escaped quote inside a string
      `sqlcmd -S srv -i "${migrateFile}","${dropFile}"`, // a quoted list: the second name holds the drop
      `sqlcmd -S srv -i ${migrateFile},${dropFile}`, // an unquoted comma list
      `psql app2<${dropFile}`, // a digit at the end of a word is no descriptor number
      `psql ${[midFile, midFile2, midFile3].map((f) => `-f ${f}`).join(' ')}`, // three 1 MB files: over 2 MB in one command
      `psql mydb -f ${dollarFile}`, // a name with a $ asks, the file is harmless
      'mariadb -e "DROP DATABASE prod"',
      'dropdb -h localhost prod',
      'mysqladmin -u root drop prod',
      // round 3: comment and continuation forms, flag letters, nested and conditional SQL comments, more cd words
      `# note \\\npsql mydb -c "SELECT 1;" -f ${dropFile}`, // a backslash at the end of a comment does not continue it
      `echo x\\ #; psql mydb -c "SELECT 1;" -f ${dropFile}`, // an escaped blank does not start a comment
      `true;# don't\npsql mydb -c "SELECT 1;" -f ${dropFile}`, // a comment after a ;
      `psql a <<'EOF'\n-- don't\nEOF\npsql mydb -c "SELECT 1;" -f ${dropFile}`, // an apostrophe in a heredoc body
      `echo $'it\\'s'\npsql mydb -c "SELECT 1;" -f ${dropFile}`, // an escaped quote inside $'...'
      `psql mydb -Hf ${dropFile}`,
      `psql mydb -zf ${dropFile}`,
      `psql mydb -0f ${dropFile}`,
      `bash -c "(psql mydb <${dropFile})"`, // a ) glued to the redirect target
      'psql -c "DROP /* /* */ */ TABLE t"', // nested block comments
      'mysql -e "DROP /*!TABLE*/ t"', // MySQL runs the text of a /*! comment
      'cd;psql mydb -f package.json',
      'env -i -C db psql mydb -f package.json',
      'mysqladmin -u root \\\n  drop prod', // a continuation before the verb
    ];
    expect(bash.filter((c) => !asks(c, 'Bash'))).toEqual([]);
    const psCalls = [
      `psql mydb \`\n  -f ${dropFile}`,
      `mariadb -e "DROP DATABASE prod"`,
      `<# don't #>\nInvoke-Sqlcmd -Query "SELECT 1;" -InputFile ${dropFile}`, // a block comment with an apostrophe
      `cd..; psql mydb -f package.json`,
    ];
    expect(psCalls.filter((c) => !asks(c, 'PowerShell'))).toEqual([]);
  });
  it('D8: forms found by aegis round 1: flag spellings, redirect first, comment in the verb, UTF-16, UNC, file count', () => {
    const calls = [
      `psql mydb --fil=${dropFile}`, // a long-option prefix
      `psql mydb "-f" ${dropFile}`, // a quoted flag
      `sqlcmd -S srv -i${dropFile}`, // a value glued to the flag
      `sqlite3 app.db -init ${dropFile}`,
      `<${dropFile} psql mydb`, // the redirect before the program word
      `psql mydb 0<${dropFile}`,
      'psql -c "DROP/**/TABLE t"', // a SQL block comment between the words
      `psql -c 'TRUNCATE"t"'`,
      `psql mydb -f ${utf16File}`, // UTF-16: the drop is not readable as UTF-8
      `psql -h mysql -f ${dropFile}`, // another DB word in the arguments must not cut the tail
      `sqlcmd -S mysql -i ${dropFile}`,
      `psql mydb -f ''${dropFile}`, // an empty quote pair: the name cannot be read
      `psql mydb <>${dropFile}`,
      'env -C db psql mydb -f package.json',
      'mariadb-admin -u root drop prod',
      'mysql -e "DROP TABLES users"',
      `psql ${okFiles.map((f) => `-f ${f}`).join(' ')}`, // nine files
    ];
    expect(calls.filter((c) => !asks(c, 'Bash'))).toEqual([]);
    const ps = [
      'Invoke-Sqlcmd -Query "DROP TABLE t"',
      `Invoke-Sqlcmd -InputFile ${dropFile}`,
      `Invoke-Sqlcmd -INPUTFILE ${dropFile}`, // PowerShell parameters ignore case
      `Invoke-Sqlcmd -Inp ${dropFile}`, // and take a unique prefix
      `sqlcmd -S srv -InputFile ${dropFile}`,
    ];
    expect(ps.filter((c) => !asks(c, 'PowerShell'))).toEqual([]);
    // a file with a drop and then 33000 unclosed `/*`: the comment strip is linear (a regex took 12 s here and the hook limit is 5 s)
    const comments = fwd(join(dir, 'comments.sql'));
    writeFileSync(comments, `DROP/**/TABLE t;\n${'/* '.repeat(33000)}`);
    // The bar counts CPU time per call (cpu-time.ts): a busy machine stretches wall time, not CPU time. A 12 s regex still fails it.
    expect(classifyDestructive(`psql mydb -f ${comments}`, 0, 'Bash')).not.toBeNull();
    const strip = cpuBest(() => void classifyDestructive(`psql mydb -f ${comments}`, 0, 'Bash'), { limit: 500 });
    expect(strip.best).toBeLessThan(strip.limit);
    // the same 1 MB file named 200 times is read once: the cap counts names and bytes once, so a harmless repeat stays allowed
    // and fast. Without the dedupe it reads 200 MB and the 2 MB total makes it ask.
    const repeat = `psql ${Array.from({ length: 200 }, () => `-f ${midFile}`).join(' ')}`;
    expect(classifyDestructive(repeat, 0, 'Bash')).toBeNull();
    const dedupe = cpuBest(() => void classifyDestructive(repeat, 0, 'Bash'), { limit: 100 });
    expect(dedupe.best).toBeLessThan(dedupe.limit);
    // a UNC path asks before any stat: statSync on an unreachable host blocks for seconds and no timer stops it
    const t1 = performance.now();
    expect(classifyDestructive('psql mydb -f \\\\10.255.255.1\\share\\x.sql', 0, 'Bash')).not.toBeNull();
    expect(classifyDestructive('psql mydb -f //10.255.255.1/share/x.sql', 0, 'Bash')).not.toBeNull();
    expect(performance.now() - t1).toBeLessThan(1000);
  });
  it('D5: harmless calls stay allowed', () => {
    const allowed: Array<[string, string]> = [
      ['Bash', 'psql mydb -c "SELECT 1;"'],
      ['Bash', 'psql mydb -c "SELECT count(*) FROM users WHERE name = \'drop\';"'],
      ['Bash', `psql mydb -f ${migrateFile}`],
      ['Bash', `mysql -u root mydb < ${migrateFile}`],
      ['Bash', `sqlcmd -S srv -i ${migrateFile}`],
      ['Bash', 'echo "never DROP TABLE in prod"'],
      ['Bash', 'git commit -m "docs: explain TRUNCATE TABLE and DROP DATABASE rules"'],
      ['Bash', 'grep -rn "DROP TABLE" migrations/'],
      ['Bash', 'cat > notes.md <<\'EOF\'\nrun psql and DROP TABLE users by hand\nEOF'],
      ['Bash', 'ls -la'],
      ['PowerShell', 'psql mydb -c "SELECT 1;"'],
      ['PowerShell', `psql mydb -f ${migrateFile}`],
      ['PowerShell', 'Write-Output "DROP TABLE is blocked"'],
      // a file flag stands before its program word: PowerShell -f format operator, docker exec -i, compose -f, mysql -f
      ['PowerShell', '"{0}" -f $x; psql mydb -c "SELECT 1;"'],
      ['PowerShell', 'psql mydb -c "SELECT 1;"; "{0}" -f $x'],
      ['Bash', 'docker exec -i c psql -c "SELECT 1"'],
      ['Bash', 'docker compose -f x.yml exec db psql -c "SELECT 1"'],
      ['Bash', 'mysql -f -e "SELECT 1"'],
      ['Bash', `psql mydb -f ${midFile}`],
      // a SQL comparison is no redirect; a ; inside quotes cuts nothing; an absolute file after a cd is read as named
      ['Bash', 'psql mydb -c "SELECT * FROM jobs WHERE attempts < 3"'],
      ['Bash', 'psql mydb -c "SELECT * FROM a JOIN b ON a.id = b.id WHERE a.ts < b.ts"'],
      ['Bash', 'psql mydb -c "SELECT * FROM scores WHERE score < 0.5"'],
      ['Bash', 'psql -Ufrank mydb -c "SELECT 1"'], // -U takes the user name: the f is part of it
      ['Bash', `sqlcmd -S srv -i ${okFiles[0]},${okFiles[1]}`], // a harmless comma list: the split must not read the joined name
      ['Bash', `psql mydb -c "SELECT * FROM t WHERE p <> '/tmp/a'"`], // SQL not-equal is no redirect
      ['Bash', `psql a <<'EOF'\n-- don't\nEOF\npsql mydb -f ${migrateFile}`], // an apostrophe in a heredoc: the lines reading finds only a harmless file
      ['Bash', `cd /tmp && psql mydb -f ${migrateFile}`],
      ['Bash', `psql mydb -f "${spacedOk}"`],
    ];
    expect(allowed.filter(([t, c]) => asks(c, t))).toEqual([]);
  });
  it('D6: a 20000-character line and a 1 MB file stay under 100 ms', () => {
    const pad = 'x'.repeat(20000);
    const long = `psql mydb -c "SELECT '${pad}';" # DROP TABLE users`;
    const verdict = classifyDestructive(long, 0, 'Bash');
    const mid = classifyDestructive(`psql mydb -f ${midFile}`, 0, 'Bash');
    expect(verdict).not.toBeNull();
    expect(mid).toBeNull();
    // The bars count CPU time per call (cpu-time.ts): a busy machine stretches wall time, not CPU time.
    const bars = [
      cpuBest(() => void classifyDestructive(long, 0, 'Bash'), { limit: 100 }),
      cpuBest(() => void classifyDestructive(`psql mydb -f ${bigFile}`, 0, 'Bash'), { limit: 100 }),
      cpuBest(() => void classifyDestructive(`psql mydb -f ${midFile}`, 0, 'Bash'), { limit: 100 }),
    ];
    expect(Math.max(...bars.map((b) => b.best))).toBeLessThan(100);
  });
});
