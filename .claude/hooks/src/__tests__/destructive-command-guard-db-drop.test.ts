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
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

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
    ];
    expect(allowed.filter(([t, c]) => asks(c, t))).toEqual([]);
  });
  it('D6: a 20000-character line and a 1 MB file stay under 100 ms', () => {
    const pad = 'x'.repeat(20000);
    const long = `psql mydb -c "SELECT '${pad}';" # DROP TABLE users`;
    const t0 = performance.now();
    const verdict = classifyDestructive(long, 0, 'Bash');
    const t1 = performance.now();
    classifyDestructive(`psql mydb -f ${bigFile}`, 0, 'Bash');
    const t2 = performance.now();
    expect(verdict).not.toBeNull();
    expect(t1 - t0).toBeLessThan(100);
    expect(t2 - t1).toBeLessThan(100);
  });
});
