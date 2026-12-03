#!/usr/bin/env node
// Offline static export: node site/app/export.mjs <outDir> [--handoff <imd-deployment.json>]
// Copies index.html, the stylesheet and exactly the ES modules reachable from
// app/main.js (plus the licence/notice files of any vendored bundle used), so
// the output works from any relative path (e.g. /ipfs/<cid>/). Tests, fixtures,
// READMEs and package files are not runtime assets and are not copied.
// The release handoff (imd-deployment.json and the ABI file it names) is copied
// only when given with --handoff or present as site/imd-deployment.json.
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IMPORT = /(?:^|[;\s}])(?:import|export)\s*(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]/g;
const DYNAMIC = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Return the sorted list of site-relative runtime files. */
export async function runtimeFiles({ site = SITE } = {}) {
  const files = new Set(['index.html', 'app/style.css']);
  const queue = ['app/main.js'];
  while (queue.length) {
    const file = queue.pop();
    if (files.has(file)) continue;
    files.add(file);
    const source = await readFile(join(site, file), 'utf8');
    for (const re of [IMPORT, DYNAMIC]) {
      for (const m of source.matchAll(re)) {
        const spec = m[1];
        if (!spec.startsWith('./') && !spec.startsWith('../')) throw new Error(`${file}: non-local import ${spec}`);
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        if (target.startsWith('../')) throw new Error(`${file}: import escapes site/: ${spec}`);
        queue.push(target);
      }
    }
  }
  // Licence and notice files travel with each vendored bundle that is shipped.
  const vendorDirs = new Set([...files].filter(f => f.split('/').includes('vendor')).map(f => posix.dirname(f)));
  for (const dir of vendorDirs) {
    for (const name of await readdir(join(site, dir))) {
      if (/^(LICENSE|NOTICE)/i.test(name) || name === 'README.md') files.add(`${dir}/${name}`);
    }
  }
  return [...files].sort();
}

function validateHandoff(handoff) {
  const path = handoff?.contracts?.[0]?.abiPath;
  if (typeof path !== 'string' || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(path) || path.split('/').includes('..')) {
    throw new Error('Handoff contracts[0].abiPath must be a plain relative path');
  }
  return path;
}

export async function exportSite(outDir, { site = SITE, handoff } = {}) {
  const out = resolve(outDir);
  if (out === site || out.startsWith(site + sep)) throw new Error('Choose an output directory outside site/');
  const existing = await readdir(out).catch(() => []);
  if (existing.length) throw new Error(`Output directory is not empty: ${out}`);
  const files = await runtimeFiles({ site });
  for (const file of files) {
    await mkdir(dirname(join(out, file)), { recursive: true });
    await writeFile(join(out, file), await readFile(join(site, file)));
  }
  const handoffPath = handoff ?? join(site, 'imd-deployment.json');
  const hasHandoff = await stat(handoffPath).then(s => s.isFile(), () => false);
  if (handoff && !hasHandoff) throw new Error(`Handoff not found: ${handoff}`);
  let release = null;
  if (hasHandoff) {
    const text = await readFile(handoffPath, 'utf8');
    const abiPath = validateHandoff(JSON.parse(text));
    await writeFile(join(out, 'imd-deployment.json'), text);
    await mkdir(dirname(join(out, abiPath)), { recursive: true });
    await writeFile(join(out, abiPath), await readFile(join(dirname(handoffPath), abiPath)));
    release = ['imd-deployment.json', abiPath];
  }
  return { out, files, release };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--handoff');
  const handoff = at >= 0 ? resolve(args.splice(at, 2)[1]) : undefined;
  if (args.length !== 1) {
    console.error('Usage: node site/app/export.mjs <outDir> [--handoff path/to/imd-deployment.json]');
    process.exit(2);
  }
  try {
    const { out, files, release } = await exportSite(args[0], { handoff });
    console.log(`Exported ${files.length} runtime files to ${out}`);
    console.log(release ? `Release handoff included: ${release.join(', ')}` : 'No release handoff: the page will show “Awaiting deployment” until imd-deployment.json and its ABI are added at the export root.');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
