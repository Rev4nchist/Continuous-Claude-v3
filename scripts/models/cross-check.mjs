#!/usr/bin/env node
/**
 * A second opinion on the checker: a small breadth-first search of our own on the same model text, with no package.
 * `tla` 0.0.20 is young, so its state counts must not stand alone. Both engines must give the same answer for each case:
 * a real case the same number of states and the same depth, a plant or a gap the same broken rule after the same number of steps.
 *
 * Usage: node cross-check.mjs <summary.json from check-models.mjs --out>
 * It reads only the parts of TypeScript that our two models use: top-level `let` state, actions with one parameter of a string
 * union type or none, rules with no parameter, and `@always` rules. It has no liveness check.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { constants, setPriority } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CASES, modelText } from './check-models.mjs';

const CACHE = fileURLToPath(new URL('./cache/', import.meta.url)); // git ignores a folder with this name

let loads = 0;

/**
 * Loads the model as a module with two more exports: read the state as text, and write it back.
 * The number in the address makes each load a new module. Without it, a second text with the same name gets the first model again.
 */
async function load(c, text) {
  const names = [...text.matchAll(/^let (\w+)/gm)].map((m) => m[1]);
  const seam = `\nexport const readState = () => JSON.stringify({ ${names.join(', ')} });\nexport const writeState = (t) => { ({ ${names.join(', ')} } = JSON.parse(t)); };\n`;
  mkdirSync(CACHE, { recursive: true });
  const file = `${CACHE}${c.name}.mjs`;
  writeFileSync(file, stripTypeScriptTypes(text) + seam);
  loads += 1;
  return import(`${pathToFileURL(file).href}?load=${loads}`);
}

/** The exported functions of the model: [{ name, values (one entry per call), always }]. */
function exportsOf(text) {
  const unions = Object.fromEntries([...text.matchAll(/^type (\w+) = ([^;{]+);/gm)].map((m) => [m[1], [...m[2].matchAll(/"([^"]+)"/g)].map((v) => v[1])]));
  return [...text.matchAll(/(\/\*\* @always \*\/\n)?^export const (\w+) = \((?:(\w+): ([^)]+))?\)/gm)].map((m) => {
    if (!m[1] && m[4] && !unions[m[4]]) throw new Error(`${m[2]}: no value list for the type ${m[4]}`);
    return { name: m[2], always: Boolean(m[1]), values: m[1] || !m[4] ? [[]] : unions[m[4]].map((v) => [v]) };
  });
}

/** Stops at the first broken rule, as the checker does. Depth counts states, so the start state has depth 1. `rules` names the rules that it checked. */
export async function search(c) {
  const text = modelText(c);
  const model = await load(c, text);
  const start = model.readState();
  const all = exportsOf(text);
  const isRule = (e) => !e.always && e.values[0].length === 0 && typeof model[e.name]() === 'boolean';
  const rules = all.filter(isRule);
  const always = all.filter((e) => e.always);
  const actions = all.filter((e) => !rules.includes(e) && !always.includes(e));
  const names = [...rules, ...always].map((e) => e.name);
  const depthOf = new Map([[start, 1]]);
  const queue = [start];
  const broken = (list, arg) => list.find((e) => !model[e.name](arg))?.name;
  for (let i = 0; i < queue.length; i++) {
    const before = queue[i];
    const depth = depthOf.get(before) + 1;
    for (const action of actions) {
      for (const args of action.values) {
        model.writeState(before);
        model[action.name](...args);
        const after = model.readState();
        if (after === before) continue;
        const rule = (depthOf.has(after) ? undefined : broken(rules)) ?? broken(always, JSON.parse(before)); // the checker's order: one step can break both kinds
        if (!depthOf.has(after)) { depthOf.set(after, depth); queue.push(after); }
        if (rule) return { broken: rule, states: depthOf.size, depth, rules: names };
      }
    }
  }
  return { broken: null, states: depthOf.size, depth: Math.max(...depthOf.values()), rules: names };
}

async function main() {
  const file = process.argv[2];
  if (!file || file.startsWith('-')) {
    console.error('usage: node cross-check.mjs <summary.json from check-models.mjs --out>');
    return file === '--help' ? 0 : 2;
  }
  const { rows } = JSON.parse(readFileSync(file, 'utf8'));
  let bad = 0;
  for (const c of CASES) {
    const began = Date.now();
    const mine = await search(c);
    const row = rows.find((r) => r.name === c.name);
    const same = row && (row.broken ?? null) === mine.broken && (mine.broken ? row.traceSteps === mine.depth : row.distinctStates === mine.states && row.depth === mine.depth);
    if (!same) bad += 1;
    const say = (rule, states, depth) => (rule ? `${rule} broken after ${depth} steps` : `all rules hold, ${states} states, depth ${depth}`);
    console.log(`${same ? 'SAME' : 'DIFF'} ${c.name.padEnd(28)} own search: ${say(mine.broken, mine.states, mine.depth)} (${Date.now() - began} ms) | checker: ${row ? say(row.broken, row.distinctStates, row.broken ? row.traceSteps : row.depth) : 'no row'}`);
  }
  console.log(`${CASES.length - bad} of ${CASES.length} cases agree`);
  return bad ? 1 : 0;
}

if (resolve(process.argv[1] ?? '') === resolve(fileURLToPath(import.meta.url))) {
  setPriority(constants.priority.PRIORITY_LOW);
  process.exitCode = await main();
}
