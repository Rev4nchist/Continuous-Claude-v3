/**
 * Read the reviewed P1 guide once. Only the URI map knows the local paths.
 * The only supported layout today is <name>/SKILL.md with plain name and description lines.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { countDeep } from './board-mask.mjs';

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const digestOf = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const refused = () => ({ ok: false, kind: 'refused', rule: 'guide-unavailable' });

function frontmatterOf(text, folder) {
  const lines = text.split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end !== 3 || !lines.slice(end + 1).join('\n').trim()) throw new Error();
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const match = /^(name|description): +(.+)$/.exec(line);
    if (!match || Object.hasOwn(fields, match[1])) throw new Error();
    fields[match[1]] = match[2].trim();
  }
  if (fields.name !== folder || !fields.description || fields.description.length > 1024 || /[<>]/.test(fields.description)) throw new Error();
  return fields;
}

function bytesOf(dir, file) {
  if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) throw new Error();
  return readFileSync(file);
}

// Replace this loader with loadSkills({strict: true}) at SDK integration. Both paths must
// use the same scanned entries and byte snapshots before publishing the skills extension.
function loadEntries(root) {
  const entries = [];
  for (const child of readdirSync(root, { withFileTypes: true })) {
    if (!child.isDirectory() || child.name.length > 64 || !NAME.test(child.name)) throw new Error();
    const dir = join(root, child.name);
    const files = readdirSync(dir);
    if (files.length !== 1 || files[0] !== 'SKILL.md') throw new Error();
    const path = join(dir, 'SKILL.md');
    const bytes = bytesOf(dir, path);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const frontmatter = frontmatterOf(text, child.name);
    const uri = 'skill://' + child.name + '/SKILL.md';
    const resource = { uri, digest: digestOf(bytes), size: bytes.length };
    entries.push({ dir, path, text, skill: { uri, frontmatter, resources: [resource] } });
  }
  return entries;
}

export function loadGuides({ guidesDir, ids, log = (line) => process.stderr.write(line + '\n') }) {
  let entries = [];
  try {
    countDeep(null, ids);
    const loaded = loadEntries(guidesDir);
    if (countDeep(loaded.map(({ skill, text }) => ({ skill, text })), ids) !== 0) throw new Error();
    entries = loaded;
  } catch (error) {
    if (error?.code === 'LISTED_IDS') {
      const denied = () => ({ ok: false, kind: 'denied', rule: 'listed-id-list' });
      return { skills: [], guide_list: denied, guide_read: denied };
    }
    log('board MCP: guides unavailable');
  }
  const byUri = new Map(entries.map((entry) => [entry.skill.uri, entry]));
  return {
    skills: structuredClone(entries.map(({ skill }) => skill)),
    guide_list() {
      if (!entries.length) return refused();
      const guides = entries.map(({ skill }) => ({ ...skill.frontmatter, uri: skill.uri, files: structuredClone(skill.resources) }));
      return { ok: true, data: { guides } };
    },
    guide_read({ uri } = {}) {
      const entry = byUri.get(uri);
      if (!entry) return refused();
      const { size, digest } = entry.skill.resources[0];
      try {
        const current = bytesOf(entry.dir, entry.path);
        if (current.length !== size || digestOf(current) !== digest) return refused();
        return { ok: true, data: { uri, text: entry.text, digest } };
      } catch {
        return refused();
      }
    },
  };
}
