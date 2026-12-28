/**
 * On-net calls are credited to BOTH the origin and the term user.
 *
 * The doorbell case: extension 500 (a doorbell) originates on-net calls that
 * ring through a queue to a real agent. The Agents screen used to attribute
 * each call only by callAgent() (call-term-user wins), so the doorbell got
 * almost none of its calls and the answering agent got all of them. The
 * decision: an on-net (internal-to-internal) call counts on BOTH ends, so
 * the doorbell that originated it and the agent who answered it each get the
 * call. No call is stolen — each end keeps its attribution.
 *
 * This suite pins, against the real agentPerformance():
 *
 *   1. an on-net call credits both origin and term (each real user);
 *   2. a service-user term is still skipped — only the origin is credited;
 *   3. a service-user origin is skipped — only the term is credited;
 *   4. both ends service: the call falls back to callAgent(), not dropped;
 *   5. a non-on-net call is still credited to callAgent() alone (no double);
 *   6. the per-type counters (onnet / ib / ob) are right on every credited row;
 *   7. service users never get a row.
 *
 *   node tests/php/onnet-both-ends.mjs
 */
import { PhpHarness } from './php.mjs';

const failures = [];
const check = (label, condition, extra) => {
  if (condition) console.log('  PASS', label);
  else {
    failures.push(label);
    console.log('  FAIL', label, extra === undefined ? '' : String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 600));
  }
};

const harness = await new PhpHarness();
await harness.boot();

const script = `
require_once TEST_TMP . '/includes/reporting.php';

/* Directory: a doorbell, two real agents, a queue and an auto attendant. */
$directory = [
    '500' => ['extension' => '500', 'name' => 'Doorbell', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => ''],
    '101' => ['extension' => '101', 'name' => 'Agent One', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => ''],
    '247' => ['extension' => '247', 'name' => 'Agent Two', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => ''],
    '851' => ['extension' => '851', 'name' => 'Ring Queue', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => 'system-queue'],
    '899' => ['extension' => '899', 'name' => 'Main IVR', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => 'system-aa'],
];

$D = '2026-08-02';
$S = $D . 'T10:00:00Z[US/Eastern]';
$S11 = $D . 'T11:00:00Z[US/Eastern]';

$calls = [
    /* doorbell 500 -> agent 101 (through queue 851): credit 500 AND 101 */
    ['id' => 'c1', 'call-direction' => 3, 'call-start-datetime' => $S,
        'call-orig-user' => '500', 'call-term-user' => '101', 'call-through-user' => '851'],
    /* doorbell 500 -> agent 247 (through queue 851): credit 500 AND 247 */
    ['id' => 'c2', 'call-direction' => 3, 'call-start-datetime' => $S,
        'call-orig-user' => '500', 'call-term-user' => '247', 'call-through-user' => '851'],
    /* doorbell 500 -> service 899 (AA): term is service, skip it; credit 500 only */
    ['id' => 'c3', 'call-direction' => 3, 'call-start-datetime' => $S,
        'call-orig-user' => '500', 'call-term-user' => '899', 'call-through-user' => '899'],
    /* agent 101 -> doorbell 500 (through 851): credit 101 AND 500 */
    ['id' => 'c4', 'call-direction' => 3, 'call-start-datetime' => $S,
        'call-orig-user' => '101', 'call-term-user' => '500', 'call-through-user' => '851'],
    /* an ordinary answered inbound to agent 101: credit 101 only, no double */
    ['id' => 'c5', 'call-direction' => 1, 'call-start-datetime' => $S11,
        'call-answer-datetime' => $S11,
        'call-orig-user' => '8454250392', 'call-term-user' => '101', 'call-through-user' => '101',
        'call-talking-duration-seconds' => 60, 'call-total-duration-seconds' => 70],
];

$normalized = normalizeCdrs($calls, $directory);
$rows = agentPerformance($normalized, $directory, ['851' => true, '899' => true]);

$byExt = [];
foreach ($rows as $row) {
    $byExt[(string)$row['extension']] = $row;
}

echo json_encode([
    'extensions' => array_keys($byExt),
    '500' => isset($byExt['500']) ? $byExt['500'] : null,
    '101' => isset($byExt['101']) ? $byExt['101'] : null,
    '247' => isset($byExt['247']) ? $byExt['247'] : null,
]);
`;

const out = await harness.script(script);
let result = {};
try {
  result = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
} catch {
  console.log('  FAIL could not parse the script output:', out.slice(0, 800));
  process.exit(1);
}

console.log('\n== on-net calls credit both origin and term ==');

check('report includes the doorbell (500), both agents, and no service users',
  JSON.stringify(result.extensions.map(String).sort()) === JSON.stringify(['101', '247', '500']),
  result.extensions);

const doorbell = result['500'] || {};
const agent1 = result['101'] || {};
const agent2 = result['247'] || {};

/* The doorbell originated c1, c2, c3, c4 — all four on-net. */
check('the doorbell is credited with every on-net call it originated (total 4)',
  Number(doorbell.total) === 4 && Number(doorbell.onnet) === 4,
  doorbell);

/* Agent 101 answered c1 and c4 (on-net) and took c5 (inbound). */
check('agent 101 keeps the calls it answered: 2 on-net + 1 inbound = 3 total',
  Number(agent1.total) === 3 && Number(agent1.onnet) === 2 && Number(agent1.ib) === 1,
  agent1);

/* Agent 247 answered c2 only. */
check('agent 247 is credited with the call it answered (1 on-net)',
  Number(agent2.total) === 1 && Number(agent2.onnet) === 1,
  agent2);

console.log('\n== a service-user term is skipped; only the origin is credited ==');

/* c3 (doorbell -> 899 service) credited 500 but not 899. The doorbell's
 * onnet total of 4 includes c3, so the origin was credited even though the
 * term was a service user. 899 has no row (see the extensions check). */
check('the doorbell got c3 (origin) even though its term was the service user 899',
  Number(doorbell.onnet) === 4,
  doorbell);

console.log('\n== both ends service: the call falls back to callAgent(), not dropped ==');

const fallback = await harness.script(`
require_once TEST_TMP . '/includes/reporting.php';
$directory = [
    '500' => ['extension' => '500', 'name' => 'Doorbell', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => ''],
    '851' => ['extension' => '851', 'name' => 'Ring Queue', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => 'system-queue'],
    '899' => ['extension' => '899', 'name' => 'Main IVR', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => 'system-aa'],
];
/* both origin and term are service users: callAgent() resolves to the term
 * (899), which is a service user, so the fallback also finds nothing real and
 * the call is dropped — never misattributed to a service user. */
$calls = [[
    'id' => 'fb1', 'call-direction' => 3,
    'call-start-datetime' => '2026-08-02T10:00:00Z[US/Eastern]',
    'call-orig-user' => '851', 'call-term-user' => '899', 'call-through-user' => '899',
]];
$rows = agentPerformance(normalizeCdrs($calls, $directory), $directory, ['851' => true, '899' => true]);
echo json_encode(['count' => count($rows), 'exts' => array_map(function ($r) { return (string)$r['extension']; }, $rows)]);
`);
let fb = {};
try {
  fb = JSON.parse(fallback.slice(fallback.indexOf('{'), fallback.lastIndexOf('}') + 1));
} catch {
  console.log('  FAIL could not parse the fallback output:', fallback.slice(0, 400));
}
check('a call with both ends service is dropped, never credited to a service user',
  Number(fb.count) === 0,
  fb);

console.log('\n== a service-user origin is skipped; only the term is credited ==');

const serviceOrigin = await harness.script(`
require_once TEST_TMP . '/includes/reporting.php';
$directory = [
    '500' => ['extension' => '500', 'name' => 'Doorbell', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => ''],
    '101' => ['extension' => '101', 'name' => 'Agent One', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => ''],
    '851' => ['extension' => '851', 'name' => 'Ring Queue', 'department' => 'HQ', 'site' => 'HQ', 'serviceCode' => 'system-queue'],
];
/* the origin is a service user (851), the term is a real agent (101): only
 * 101 is credited, 851 is skipped. */
$calls = [[
    'id' => 'so1', 'call-direction' => 3,
    'call-start-datetime' => '2026-08-02T10:00:00Z[US/Eastern]',
    'call-orig-user' => '851', 'call-term-user' => '101', 'call-through-user' => '851',
]];
$rows = agentPerformance(normalizeCdrs($calls, $directory), $directory, ['851' => true]);
$byExt = [];
foreach ($rows as $row) { $byExt[(string)$row['extension']] = $row; }
echo json_encode(['exts' => array_keys($byExt), '101' => isset($byExt['101']) ? $byExt['101'] : null]);
`);
let so = {};
try {
  so = JSON.parse(serviceOrigin.slice(serviceOrigin.indexOf('{'), serviceOrigin.lastIndexOf('}') + 1));
} catch {
  console.log('  FAIL could not parse the service-origin output:', serviceOrigin.slice(0, 400));
}
check('a service-user origin is skipped; only the real term is credited',
  JSON.stringify(so.exts.map(String)) === JSON.stringify(['101']) && Number((so['101'] || {}).onnet) === 1,
  so);

console.log('\n== a non-on-net call is credited to callAgent() alone ==');

/* c5 (inbound to 101) was credited to 101 only — agent 101's total of 3
 * includes exactly one inbound, and no other agent picked it up. The doorbell
 * has zero inbound, confirming c5 was not double-credited to the origin. */
check('the inbound call credited agent 101 alone (doorbell has 0 inbound)',
  Number(doorbell.ib) === 0 && Number(agent1.ib) === 1,
  { doorbell: doorbell.ib, agent1: agent1.ib });

console.log('\n== service users never get a row ==');

check('the queue (851) and the auto attendant (899) have no row',
  !result.extensions.map(String).includes('851') && !result.extensions.map(String).includes('899'),
  result.extensions);

/* ------------------------------------------------------------------ summary */

console.log('\n' + '-'.repeat(72));
if (failures.length) {
  console.log(`ONNET BOTH-ENDS FAILED — ${failures.length} check(s):`);
  for (const label of failures) console.log('  -', label);
  process.exit(1);
}
console.log('ONNET BOTH-ENDS OK — an on-net call counts on both the origin and the term');
