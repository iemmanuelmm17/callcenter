/**
 * Verify tools/diag-raw-cdr.php against a seeded day cache.
 *
 * Run: node tools/test-diag-raw-cdr.mjs
 */
import { PhpHarness } from '../tests/php/php.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const harness = await new PhpHarness();
await harness.boot();

const cdrSeed = `
require_once TEST_TMP . '/includes/reporting.php';
$rows = [
    [ 'id' => 'abc123', 'call-direction' => 3, 'call-start-datetime' => '2026-08-02T10:00:00Z', 'call-orig-user' => '6081', 'call-term-user' => '831', 'call-through-user' => '831' ],
    [ 'id' => 'def456', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:05:00Z', 'call-term-user' => '6080' ],
];
$file = TEST_TMP . '/cache/cdr-day-test.json';
writeCdrDayCache($file, $rows, true, count($rows));
echo "seeded $file\\n";
`;
await harness.script(cdrSeed);

const toolPath = path.join(ROOT, 'tools/diag-raw-cdr.php');
const tool = readFileSync(toolPath, 'utf8');
await harness.write('tools/diag-raw-cdr.php', tool);

const out = await harness.script(`
require TEST_TMP . '/tools/diag-raw-cdr.php';
`);

/* The tool reads argv; in the harness there is none, so pass via a wrapper. */
const out2 = await harness.script(`
$_SERVER['argv'] = ['diag-raw-cdr.php', 'abc123', 'def456'];
require TEST_TMP . '/tools/diag-raw-cdr.php';
`);
console.log(out2);

const ok =
  out2.includes('"id": "abc123"') &&
  out2.includes('"id": "def456"') &&
  out2.includes('call-through-user');

console.log(ok ? '\nDIAGNOSTIC OK' : '\nDIAGNOSTIC UNEXPECTED');
process.exit(ok ? 0 : 1);
