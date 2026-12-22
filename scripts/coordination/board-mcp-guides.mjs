/** P1 serves one SKILL.md per guide. The SDK's disk catalog validates the manifest.
 * Only the verified, scanned snapshot below is published to either protocol.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import { countDeep } from './board-mask.mjs';

const refused = () => ({ ok: false, kind: 'refused', rule: 'guide-unavailable' });
const strict = { strict: true, onWarning: () => {} };

async function verifiedText({ dir, resource }) {
  const file = join(dir, 'SKILL.md');
  if (!(await lstat(dir)).isDirectory() || !(await lstat(file)).isFile()) throw new Error();
  const bytes = await readFile(file);
  if (bytes.length !== resource.size || 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== resource.digest) throw new Error();
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

async function snapshot(root, ids) {
  const { entries } = await loadSkills(root, strict);
  const byUri = new Map();
  for (const skill of entries) {
    const { name } = skill.frontmatter;
    const [resource] = skill.resources;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || skill.uri !== 'skill://' + name + '/SKILL.md'
        || skill.resources.length !== 1 || resource.uri !== skill.uri) throw new Error();
    const dir = join(root, name);
    const text = await verifiedText({ dir, resource });
    if (countDeep({ skill, text }, ids) !== 0) throw new Error();
    byUri.set(skill.uri, { skill, resource, dir, text });
  }
  if (!entries.length || countDeep(entries, ids) !== 0) throw new Error();
  return { entries, byUri };
}

export async function loadGuides({ guidesDir, ids, log = (line) => process.stderr.write(line + '\n') }) {
  let loaded;
  try {
    countDeep(null, ids);
    loaded = await snapshot(guidesDir, ids);
  } catch (error) {
    if (error?.code === 'LISTED_IDS') {
      const denied = () => ({ ok: false, kind: 'denied', rule: 'listed-id-list' });
      return { extensions: [], guide_list: denied, guide_read: denied };
    }
    log('board MCP: guides unavailable');
    return { extensions: [], guide_list: refused, guide_read: refused };
  }
  const { entries, byUri } = loaded;
  // No readDirectory method. The extension advertises no directory capability.
  const source = {
    async list() { return { skills: entries }; },
    async get(uri) { return byUri.get(uri)?.skill; },
    async listResources() {
      return entries.map(({ uri, frontmatter }) => ({ uri, name: frontmatter.name, mimeType: 'text/markdown' }));
    },
    async read(uri) {
      const entry = byUri.get(uri);
      if (entry) return { text: entry.text, mimeType: 'text/markdown' };
    },
  };
  return {
    extensions: [new SkillsExtension({ ...strict, source })],
    guide_list() {
      const guides = entries.map(({ frontmatter, uri, resources }) => ({
        name: frontmatter.name, description: frontmatter.description, uri, files: resources,
      }));
      return { ok: true, data: { guides } };
    },
    async guide_read({ uri }) {
      const entry = byUri.get(uri);
      if (!entry) return refused();
      try {
        await verifiedText(entry);
        return { ok: true, data: { uri, text: entry.text, digest: entry.resource.digest } };
      } catch {
        return refused();
      }
    },
  };
}
