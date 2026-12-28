/**
 * Verify tools/diag-agent-attribution.php against a seeded cache.
 *
 * Covers both attribution paths:
 *   - through-user mismatch (term=service, through=extension)
 *   - origin-attribution gap (extension originates; term is service/real)
 *
 * Run: node tools/test-diag-agent-attribution.mjs
 */
import { PhpHarness } from '../tests/php/php.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const harness = await new PhpHarness();
await harness.boot();

const users = [
  { user: '500', 'name-first-name': 'Door', 'name-last-name': 'Bell', department: 'HQ' },
  { user: '831', 'name-first-name': 'Case', 'name-last-name': 'Queue', 'service-code': 'system-queue' },
  { user: '6080', 'name-first-name': 'Ada', 'name-last-name': 'Lovelace', department: 'Sales' },
];
await harness.write('cache/users-test.json', JSON.stringify(users));

const cdrSeed = `
require_once TEST_TMP . '/includes/reporting.php';
$rows = [
    /* through=500, term=831 (service): callAgent picks 831, not 500. */
    [ 'id' => 'door1', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:00:00Z', 'call-term-user' => '831', 'call-through-user' => '500', 'call-orig-user' => null ],
    [ 'id' => 'door2', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:05:00Z', 'call-term-user' => '831', 'call-through-user' => '500', 'call-orig-user' => null ],
    /* through=500, term=500: callAgent picks 500. Counted by both. */
    [ 'id' => 'door3', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:10:00Z', 'call-term-user' => '500', 'call-through-user' => '500', 'call-orig-user' => null ],
    /* origin=500, term=831 (service): doorbell originates; callAgent picks 831. */
    [ 'id' => 'doorbell-svc', 'call-direction' => 3, 'call-start-datetime' => '2026-08-02T11:00:00Z', 'call-term-user' => '831', 'call-through-user' => '831', 'call-orig-user' => '500' ],
    /* origin=500, term=6080 (real agent): doorbell originates; callAgent picks 6080. */
    [ 'id' => 'doorbell-real', 'call-direction' => 3, 'call-start-datetime' => '2026-08-02T11:05:00Z', 'call-term-user' => '6080', 'call-through-user' => '6080', 'call-orig-user' => '500' ],
    /* unrelated call, no 500. */
    [ 'id' => 'other', 'call-direction' => 1, 'call-start-datetime' => '2026-08-02T10:15:00Z', 'call-term-user' => '6080', 'call-through-user' => '6080' ],
];
$file = TEST_TMP . '/cache/cdr-day-test.json';
writeCdrDayCache($file, $rows, true, count($rows));
echo "seeded $file\\n";
`;
await harness.script(cdrSeed);

const toolPath = path.join(ROOT, 'tools/diag-agent-attribution.php');
const tool = readFileSync(toolPath, 'utf8');
await harness.write('tools/diag-agent-attribution.php', tool);

const out = await harness.script(`
$_SERVER['argv'] = ['diag-agent-attribution.php', '500'];
require TEST_TMP . '/tools/diag-agent-attribution.php';
`);
console.log(out);

const ok =
  out.includes('as callAgent()') &&
  out.includes('as call-through-user') &&
  out.includes('as call-orig-user') &&
  out.includes('DIFFERENT extension') &&
  out.includes('Total misattributed') &&
  out.includes('IS the ORIGIN') &&
  out.includes('service term') &&
  out.includes('real agent term') &&
  out.includes('RESULT: 2 calls have 500 as call-orig-user') &&
  out.includes('callAgent() prefers call-term-user');

console.log(ok ? '\nDIAGNOSTIC OK' : '\nDIAGNOSTIC UNEXPECTED');
process.exit(ok ? 0 : 1);
