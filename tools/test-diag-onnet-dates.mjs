/**
 * Verify tools/diag-onnet-dates.php against a seeded day cache.
 *
 * Run: node tools/test-diag-onnet-dates.mjs
 */
import { PhpHarness } from '../tests/php/php.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const harness = await new PhpHarness();
await harness.boot();

/* Build a day cache file by calling the cache writer directly, so the
 * diagnostic reads a realistic cdr-day-*.json. */
const seed = `
require_once TEST_TMP . '/includes/reporting.php';

$rows = [
    /* On-net WITH call-start-datetime: should resolve. */
    [
        'id' => 'onnet-ok',
        'call-direction' => 3,
        'call-orig-user' => '6081',
        'call-term-user' => '6080',
        'call-start-datetime' => '2026-08-02T10:00:00Z',
    ],
    /* On-net with ONLY call-batch-start-datetime: resolves via the fix. */
    [
        'id' => 'onnet-batch',
        'call-direction' => 3,
        'call-orig-user' => '6081',
        'call-term-user' => '6080',
        'call-batch-start-datetime' => '2026-08-02T11:00:00Z',
    ],
    /* On-net with NEITHER start field but a ringing timestamp: should be
     * DROPPED (callLocalDate reads neither). */
    [
        'id' => 'onnet-ring-only',
        'call-direction' => 3,
        'call-orig-user' => '6081',
        'call-term-user' => '6080',
        'call-ringing-datetime' => '2026-08-02T12:00:00Z',
    ],
    /* A non-onnet call, included in the per-type breakdown. */
    [
        'id' => 'inbound1',
        'call-direction' => 1,
        'call-start-datetime' => '2026-08-02T10:00:00Z',
        'call-term-user' => '6080',
    ],
];

$file = TEST_TMP . '/cache/cdr-day-test.json';
writeCdrDayCache($file, $rows, true, count($rows));
echo "seeded $file\\n";
`;
await harness.script(seed);

/* Write the tool into the harness tree so its __DIR__-based include resolves. */
const toolPath = path.join(ROOT, 'tools/diag-onnet-dates.php');
const tool = readFileSync(toolPath, 'utf8');
await harness.write('tools/diag-onnet-dates.php', tool);

/* Run it as a CLI script (embed SAPI) and capture its STDOUT. */
const out = await harness.script(`
require TEST_TMP . '/tools/diag-onnet-dates.php';
`);
console.log(out);

const ok =
  out.includes('All rows: total 4') &&
  out.includes('DROPPED by api/report.php 1') &&
  out.includes('[onnet]') &&
  out.includes('call-ringing-datetime') &&
  out.includes('RESULT: 1 row(s)');

console.log(ok ? '\nDIAGNOSTIC OK' : '\nDIAGNOSTIC UNEXPECTED');
process.exit(ok ? 0 : 1);
