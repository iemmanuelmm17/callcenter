/**
 * On-net calls whose start lives on the batch leg count on the Agents
 * overview, exactly like they count in call history.
 *
 * The complaint this suite answers: the Agents overview's Calls KPI (and the
 * Dashboard summary behind it) read low by exactly the on-net calls of the
 * range, while the Call history screen showed the correct number.
 *
 * The cause was one asymmetry in callLocalDate(): every other timestamp
 * consumer falls back to `call-batch-start-datetime` when a row carries no
 * `call-start-datetime` - which is the shape the PBX emits for on-net calls -
 * but callLocalDate() read only `startedAt` / `call-start-datetime`. Such a
 * row therefore normalised to `_localDate = ''`, and api/report.php's
 * filterCallsByLocalDate() - applied nowhere else - silently dropped it from
 * the payload behind the Agents overview. api/call_history.php applies no
 * such filter, so the same call counted there and nowhere else.
 *
 * The suite pins, end to end through the real endpoints:
 *
 *   1. report.php counts an on-net call that carries only a batch start;
 *   2. the Agents overview's agent row (agentPerformance) carries it in
 *      `total` and in the `onnet` column;
 *   3. call_history.php and report.php agree on the number for the range;
 *   4. the fallback does not widen the range: a row whose only start
 *      timestamp is outside the range is still dropped by the range filter.
 *
 *   node tests/php/onnet-local-date.mjs
 */
import { PhpHarness, USERS } from './php.mjs';

const failures = [];
const check = (label, condition, extra) => {
  if (condition) console.log('  PASS', label);
  else {
    failures.push(label);
    console.log('  FAIL', label, extra === undefined ? '' : String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 500));
  }
};

const D = '2026-08-02';
const at = hhmm => `${D}T${hhmm}:00Z[US/Eastern]`;

/* ------------------------------------------------------------------ fixtures */

/*
 * Two ordinary agents. The on-net call is 6081 -> 6080; callAgent() puts it
 * on the terminating extension, 6080.
 */
const DIRECTORY = [
  { user: '6080', 'name-first-name': 'Ada', 'name-last-name': 'Lovelace', department: 'Sales', site: 'HQ' },
  { user: '6081', 'name-first-name': 'Alan', 'name-last-name': 'Turing', department: 'Sales', site: 'HQ' },
  { user: '700', 'name-first-name': 'Sales', 'name-last-name': 'Queue', 'service-code': 'system-queue' },
];

const CDRS = [
  /*
   * The on-net call: direction 3, and - the shape this suite is about - no
   * call-start-datetime at all. The only start signal is the batch leg's.
   */
  {
    id: 'onnet1',
    'call-direction': 3,
    'call-orig-user': '6081',
    'call-term-user': '6080',
    'call-batch-start-datetime': at('10:00'),
    'call-batch-answer-datetime': at('10:00:05'),
    'call-talking-duration-seconds': 30,
    'call-total-duration-seconds': 40,
  },
  /* A plain answered inbound call, for contrast: it always counted. */
  {
    id: 'inb1',
    'call-direction': 1,
    'call-start-datetime': at('10:30'),
    'call-answer-datetime': at('10:30:05'),
    'call-term-user': '6080',
    'call-talking-duration-seconds': 20,
    'call-total-duration-seconds': 30,
  },
];

const harness = await new PhpHarness();
await harness.boot();
await harness.seedPbx('users', DIRECTORY);
await harness.seedPbx('callqueues', [{ callqueue: '700', description: 'Sales queue', site: 'HQ' }]);
await harness.seedPbx('callqueueAgents', []);
await harness.seedPbx('phonenumbers', []);
await harness.seedPbx('archiveCdrs', []);
await harness.seedPbx('fetchCdrs', CDRS);

const BODY = { start: D, end: D, skipPrevious: 1 };
const manager = USERS.office_manager;

/* ----------------------------------------------- 1+2. report.php counts it */

console.log('\n== api/report.php: the payload behind the Agents overview ==');
const report = await harness.request('report.php', { body: BODY, user: manager });
check('report status 200', report.status === 200, report.body);
const counts = report.body?.summary?.counts ?? {};
check('summary total counts the on-net call (2, not 1)',
  Number(counts.total) === 2 && Number(counts.onnet) === 1 && Number(counts.inbound) === 1,
  counts);

const rows = Array.isArray(report.body?.agentPerformance) ? report.body.agentPerformance : [];
const row6080 = rows.find(r => String(r.extension) === '6080') || {};
check('the agent row carries the on-net call in total and in onnet',
  Number(row6080.total) === 2 && Number(row6080.onnet) === 1 && Number(row6080.ib) === 1,
  row6080);

/* ----------------------------------------- 3. call history and report agree */

console.log('\n== api/call_history.php: the screen that always showed the truth ==');
const history = await harness.request('call_history.php', { body: { start: D, end: D }, user: manager });
check('call history status 200', history.status === 200, history.body);
check('call history and the Agents overview agree on the count',
  Number(history.body?.total) === Number(counts.total),
  { history: history.body?.total, report: counts.total });
const types = (history.body?.data ?? []).map(r => r.type).sort();
check('the on-net call is listed as onnet in call history',
  types.includes('onnet') && types.includes('inbound'),
  types);

/* -------------------------- 4. the fallback does not widen the date range */

console.log('\n== the fallback still obeys the range: a row outside it stays out ==');
const rangeProbe = await harness.script(`
require_once TEST_TMP . '/includes/reporting.php';

$dir = ['6080' => ['extension' => '6080'], '6081' => ['extension' => '6081']];

/* Same on-net shape, but the batch start is the day BEFORE the range. */
$row = [
    'id' => 'onnet-out',
    'call-direction' => 3,
    'call-orig-user' => '6081',
    'call-term-user' => '6080',
    'call-batch-start-datetime' => '2026-08-01T10:00:00Z[US/Eastern]',
];

$normalized = normalizeCdrs([$row], $dir);
$kept = filterCallsByLocalDate($normalized, '${D}', '${D}');

echo json_encode([
    'localDate' => callLocalDate($normalized[0]),
    'startStamp' => callStartStamp($normalized[0]),
    'kept' => array_column($kept, 'id'),
], JSON_UNESCAPED_SLASHES), PHP_EOL;
`);
const probe = JSON.parse(rangeProbe.trim());
check('the fallback resolves the batch day (2026-08-01)',
  probe.localDate === '2026-08-01' && probe.startStamp !== '',
  probe);
check('a row whose only start is outside the range is still dropped',
  probe.kept.length === 0,
  probe);

if (failures.length) {
  console.log(`\n${failures.length} check(s) FAILED`);
  process.exit(1);
}
console.log('\nAll checks passed.');
