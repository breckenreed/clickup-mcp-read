#!/usr/bin/env node
// CI gate over `npm audit` for the runtime dependency tree. Fails on any high
// or critical advisory unless it is listed in .audit-allowlist.json with a
// reason and an expiry date; an expired entry fails too, so an exception gets
// looked at again instead of living forever.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const allow = JSON.parse(readFileSync(new URL('../.audit-allowlist.json', import.meta.url), 'utf8'));
let report;
try {
  report = execFileSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8' });
} catch (err) {
  report = err.stdout; // npm audit exits non-zero when it finds anything
}
const { vulnerabilities = {} } = JSON.parse(report);

const today = new Date().toISOString().slice(0, 10);
const failures = [];
const seen = new Set();
for (const [pkg, vuln] of Object.entries(vulnerabilities)) {
  for (const via of vuln.via) {
    if (typeof via !== 'object') continue; // a transitive pointer, reported at its source
    if (!['high', 'critical'].includes(via.severity)) continue;
    const id = String(via.url || '').split('/').pop();
    if (seen.has(`${pkg}:${id}`)) continue;
    seen.add(`${pkg}:${id}`);
    const entry = allow.find((a) => a.id === id);
    if (!entry) {
      failures.push(`${via.severity} ${pkg}: ${via.title} (${via.url})`);
    } else if (entry.expires < today) {
      failures.push(`${pkg}: allowlist entry for ${id} expired on ${entry.expires}`);
    } else {
      console.log(`allowed until ${entry.expires}: ${pkg} ${id} — ${entry.reason}`);
    }
  }
}
if (failures.length) {
  console.error(`npm audit gate failed:\n${failures.map((f) => `  ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('npm audit gate passed: no unreviewed high or critical advisories.');
