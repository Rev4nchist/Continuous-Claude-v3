// Send the rendered FleetOps file from disk to the Notion upload address.
// Usage: node upload-html.mjs <out folder>
// The folder holds fleetops.html, manifest.json and upload-spec.json ({upload_url, upload_headers}).
// A good upload writes upload.json ({uploadedAt, source}); the byte check takes only a read-back made after that time.
// upload-spec.json holds a one-time key: it is deleted before anything else happens, and no line
// this script prints comes from it or from an error that could quote it.
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HOST = 'api.notion.com';
const FILENAME = 'FleetOps_live_board.html';
const SOURCE = /^file-upload:\/\/[0-9a-f-]{36}$/;

class Refused extends Error {}
const refuse = (why) => { throw new Refused(why); };

/** The spec text, read once; the file is gone when this returns or throws. */
function takeSpec(file) {
  try {
    return readFileSync(file, 'utf8');
  } finally {
    rmSync(file, { force: true });
  }
}

function parseSpec(text) {
  let spec, url;
  try {
    spec = JSON.parse(text);
    url = new URL(spec.upload_url);
  } catch {
    refuse('upload-spec.json is not {upload_url, upload_headers}');
  }
  if (url.protocol !== 'https:' || url.host !== HOST || url.username || url.password) refuse(`the upload address is not https://${HOST}`);
  return { url, headers: spec.upload_headers };
}

/** The rendered file, only when it is the file the renderer wrote. */
function renderedFile(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const bytes = readFileSync(join(dir, 'fleetops.html'));
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== manifest.htmlBytes || sha !== manifest.sha256Html) refuse('fleetops.html does not match manifest.json; nothing was sent');
  return bytes;
}

async function send({ url, headers }, bytes, fetchImpl) {
  const form = new FormData();
  form.set('file', new Blob([bytes], { type: 'text/html' }), FILENAME);
  const res = await fetchImpl(url, { method: 'POST', headers, body: form, redirect: 'error' });
  if (!res.ok) refuse(`Notion refused the upload, HTTP ${Number(res.status)}`);
  const body = await res.json();
  if (body.status !== 'uploaded') refuse('Notion did not mark the file as uploaded');
  if (body.content_length !== bytes.length) refuse('the stored byte count differs from manifest.json; do not place this upload');
  if (!SOURCE.test(body.markdown_source)) refuse('the answer holds no file-upload source');
  return body.markdown_source;
}

/** Exit code 0 or 1. Every printed line is fixed text, a number or a checked source. */
export async function upload(dir, { fetchImpl = fetch, log = console.log } = {}) {
  const record = join(dir, 'upload.json');
  try {
    rmSync(record, { force: true });
    const spec = parseSpec(takeSpec(join(dir, 'upload-spec.json')));
    const bytes = renderedFile(dir);
    const source = await send(spec, bytes, fetchImpl);
    writeFileSync(record, `${JSON.stringify({ uploadedAt: new Date().toISOString(), source })}\n`);
    log(`upload-html: uploaded ${bytes.length} bytes, source ${source}`);
    return 0;
  } catch (err) {
    // Only our own text is printed: a library error can quote the key.
    log(`upload-html: FAILED, ${err instanceof Refused ? err.message : 'a file could not be read or the request did not complete'}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir) {
    console.log('upload-html: usage: node upload-html.mjs <out folder>');
    process.exitCode = 1;
  } else process.exitCode = await upload(dir);
}
