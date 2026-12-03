import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { exportSite } from '../app/export.mjs';
import { handoff, hostile, stocks, targets } from './fixture.mjs';

const scratch = new URL('../../test/scratch/roster-audit/', import.meta.url);

async function files(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const result = await Promise.all(entries.map(e => e.isDirectory()
    ? files(join(dir, e.name), prefix + e.name + '/') : prefix + e.name));
  return result.flat().sort();
}

test('the byte-for-byte contract source matches the release review', async () => {
  const source = await readFile(new URL('../../src/SeasonRoster.sol', import.meta.url));
  assert.equal(createHash('sha256').update(source).digest('hex'),
    'ceb6395516601b42fbb01735fd54ab9f58ba35782596e2058114f46f435fd84b');
});

test('the production export is static and excludes the acceptance handoff and activity', async t => {
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(new URL('clean-', scratch).pathname);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'site');
  const result = await exportSite(out);
  assert.equal(result.release, null);
  const shipped = await files(out);
  assert.deepEqual(shipped, result.files);
  assert.ok(shipped.includes('index.html'));
  assert.ok(shipped.includes('app/main.js'));
  const html = await readFile(join(out, 'index.html'), 'utf8');
  for (const phrase of [/Unofficial/, /Sybil risk/, /pause transfers or seize/, /Eligibility unverified/]) {
    assert.match(html, phrase);
  }
  for (const file of shipped) {
    assert.match(file, /\.(html|css|js|md|txt)$/);
    assert.doesNotMatch(file, /fixture|acceptance|handoff|test|server/);
    const source = await readFile(join(out, file), 'utf8');
    for (const marker of [handoff.contracts[0].address, handoff.launchId, hostile, ...stocks, ...targets]) {
      assert.ok(!source.includes(marker), file + ': fixture marker excluded');
    }
    if (file.endsWith('.js') && !file.includes('/vendor/')) {
      assert.doesNotMatch(source, /['"](?:approve|transferFrom|swap[A-Z]\w*|eth_sign|personal_sign)['"]/);
    }
  }
});
