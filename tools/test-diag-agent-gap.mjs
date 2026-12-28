/**
 * Verify tools/diag-agent-gap.php against a seeded cache.
 *
 * Run: node tools/test-diag-agent-gap.mjs
 */
import { PhpHarness } from '../tests/php/php.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const harness = await new PhpHarness();
await harness.boot();

/* Seed the user directory cache so diagDirectory() can classify agents.
 * Write it directly into the harness tree (CACHE_DIR) rather than via a
 * PHP script, so the file is definitely present for the glob. */
const users = [
  { user: '6080', 'name-first-name': 'Ada', 'name-last-name': 'Lovelace', department: 'Sales' },
  { user: '6081', 'name-first-name': 'Alan', 'name-last-name': 'Turing', department: 'Sales' },
  { user: '700', 'name-first-name': 'Sales', 'name-last-name': 'Queue', 'service-code': 'system-queue' },
  { user: '900', 'name-first-name': 'Main', 'name-last-name': 'IVR', 'service-code': 'system-aa' },
];
await harness.write('cache/users-test.json', JSON.stringify(users));

/* Seed a day cache with calls that hit each skip reason and each type. */
const cdrSeed = `
require_once TEST_TMP . '/includes/reporting.php';

$rows = [
    /* inbound to a real agent: counted by both. */
    [ 'id' => 'ib-real', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:00:00Z', 'call-term-user' => '6080' ],
    /* on-net to a real agent: counted by both. */
    [ 'id' => 'onnet-real', 'call-direction' => 3, 'call-start-datetime' => '2026-08-02T10:05:00Z', 'call-orig-user' => '6081', 'call-term-user' => '6080' ],
    /* inbound to a QUEUE (service user): summary counts, agents skips. */
    [ 'id' => 'ib-queue', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:10:00Z', 'call-term-user' => '700' ],
    /* on-net to an AA (service user): summary counts, agents skips. */
    [ 'id' => 'onnet-aa', 'call-direction' => 3, 'call-start-datetime' => '2026-08-02T10:15:00Z', 'call-orig-user' => '6081', 'call-term-user' => '900' ],
    /* inbound to an unknown extension: summary counts, agents skips. */
    [ 'id' => 'ib-unknown', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:20:00Z', 'call-term-user' => '9999' ],
    /* inbound with NO agent: summary counts, agents skips. */
    [ 'id' => 'ib-noagent', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:25:00Z' ],
];

$file = TEST_TMP . '/cache/cdr-day-test.json';
writeCdrDayCache($file, $rows, true, count($rows));
echo "seeded $file\\n";
`;
await harness.script(cdrSeed);

/* Write the tool into the harness tree so its __DIR__-based include resolves. */
const toolPath = path.join(ROOT, 'tools/diag-agent-gap.php');
const tool = readFileSync(toolPath, 'utf8');
await harness.write('tools/diag-agent-gap.php', tool);

/* Run it as a CLI script (embed SAPI) and capture its STDOUT. */
const out = await harness.script(`
require TEST_TMP . '/tools/diag-agent-gap.php';
`);
console.log(out);

const ok =
  out.includes('Summary total (all calls) : 6') &&
  out.includes('Agents total (real agents): 2') &&
  out.includes('GAP (counted by summary, skipped by agents): 4') &&
  out.includes('service user (queue/AA/system-*)') &&
  out.includes('unknown agent (not in directory)') &&
  out.includes('no agent on the call') &&
  out.includes('[onnet]') &&
  out.includes('RESULT: 4 call(s)');

console.log(ok ? '\nDIAGNOSTIC OK' : '\nDIAGNOSTIC UNEXPECTED');
process.exit(ok ? 0 : 1);
