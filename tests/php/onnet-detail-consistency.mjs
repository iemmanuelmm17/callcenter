/**
 * The Agents detail view shows every call it counts.
 *
 * The Agents table now credits an on-net call to BOTH the origin and the
 * term (see tests/php/onnet-both-ends.mjs). But the detail view — the
 * per-agent Overview and the call list behind it — fetches its calls from
 * api/calls.php and api/call_history.php with an agent filter, and the
 * report's count with an agents array filter. Those paths used to match on
 * callAgent() (the term) only, so a doorbell's originated on-net calls were
 * counted on the Agents table but missing from its own detail list — the
 * figure and the drill-down disagreed.
 *
 * This suite pins that the three paths agree with the both-end attribution,
 * using the real endpoints:
 *
 *   1. report.php with agents=[500] keeps the doorbell's origin-attributed
 *      on-net calls in its agentPerformance count;
 *   2. calls.php with agent=500 returns those calls in the detail list;
 *   3. call_history.php with agent=500 returns them too;
 *   4. a non-attributed call (inbound to another agent) is excluded from all
 *      three, so the list is not widened to unrelated calls.
 *
 *   node tests/php/onnet-detail-consistency.mjs
 */
import { PhpHarness, USERS } from './php.mjs';

const failures = [];
const check = (label, condition, extra) => {
  if (condition) console.log('  PASS', label);
  else {
    failures.push(label);
    console.log('  FAIL', label, extra === undefined ? '' : String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 600));
  }
};

const D = '2026-08-02';
const at = hhmm => `${D}T${hhmm}:00Z[US/Eastern]`;

/* ------------------------------------------------------------------ fixtures */

const DIRECTORY = [
  { user: '500', 'name-first-name': 'Door', 'name-last-name': 'Bell', department: 'HQ', site: 'HQ' },
  { user: '101', 'name-first-name': 'Agent', 'name-last-name': 'One', department: 'HQ', site: 'HQ' },
  { user: '247', 'name-first-name': 'Agent', 'name-last-name': 'Two', department: 'HQ', site: 'HQ' },
  { user: '851', 'name-first-name': 'Ring', 'name-last-name': 'Queue', 'service-code': 'system-queue' },
  { user: '899', 'name-first-name': 'Main', 'name-last-name': 'IVR', 'service-code': 'system-aa' },
];

const CDRS = [
  /* doorbell 500 originates an on-net call answered by agent 101 */
  { id: 'c1', 'call-direction': 3, 'call-start-datetime': at('10:00'),
    'call-orig-user': '500', 'call-term-user': '101', 'call-through-user': '851' },
  /* doorbell 500 originates an on-net call answered by agent 247 */
  { id: 'c2', 'call-direction': 3, 'call-start-datetime': at('10:05'),
    'call-orig-user': '500', 'call-term-user': '247', 'call-through-user': '851' },
  /* doorbell 500 originates an on-net call to the AA (service term): credited to 500 only */
  { id: 'c3', 'call-direction': 3, 'call-start-datetime': at('10:10'),
    'call-orig-user': '500', 'call-term-user': '899', 'call-through-user': '899' },
  /* an ordinary inbound call to agent 101 — not attributed to the doorbell */
  { id: 'c4', 'call-direction': 1, 'call-start-datetime': at('11:00'),
    'call-answer-datetime': at('11:00:05'),
    'call-orig-user': '8454250392', 'call-term-user': '101', 'call-through-user': '101',
    'call-talking-duration-seconds': 60, 'call-total-duration-seconds': 70 },
];

const harness = await new PhpHarness();
await harness.boot();
await harness.seedPbx('users', DIRECTORY);
await harness.seedPbx('callqueues', [{ callqueue: '851', description: 'Ring queue', site: 'HQ' }]);
await harness.seedPbx('callqueueAgents', []);
await harness.seedPbx('phonenumbers', []);
await harness.seedPbx('archiveCdrs', []);
await harness.seedPbx('fetchCdrs', CDRS);

const manager = USERS.office_manager;
const body = extra => ({ start: D, end: D, skipPrevious: 1, ...extra });

console.log('\n== the report count with agents=[500] includes the origin-attributed calls ==');

const report = await harness.request('report.php', { body: body({ agents: ['500'] }), user: manager });
const rows = Array.isArray(report.body?.agentPerformance) ? report.body.agentPerformance : [];
const doorbell = rows.find(r => String(r.extension) === '500') || {};
check('report status 200', report.status === 200, report.body);
check('the doorbell count is 3 (c1, c2, c3 on-net; c4 not attributed to it)',
  Number(doorbell.total) === 3 && Number(doorbell.onnet) === 3,
  doorbell);

console.log("\n== calls.php with agent=500 returns the doorbell's calls ==");

const calls = await harness.request('calls.php', { body: body({ agent: '500', metric: 'total' }), user: manager });
const callList = Array.isArray(calls.body?.data) ? calls.body.data : [];
const callIds = callList.map(c => String(c.id ?? c.call_id ?? '')).sort();
check('calls.php status 200', calls.status === 200, calls.body);
check('calls.php returns exactly c1, c2, c3 (the doorbell-attributed calls)',
  JSON.stringify(callIds) === JSON.stringify(['c1', 'c2', 'c3']),
  callIds);
check('the inbound call to agent 101 (c4) is not in the doorbell list',
  !callIds.includes('c4'),
  callIds);

console.log("\n== call_history.php with agent=500 returns the doorbell's calls ==");

const history = await harness.request('call_history.php', { body: body({ agent: '500' }), user: manager });
const histList = Array.isArray(history.body?.data) ? history.body.data : [];
const histIds = histList.map(c => String(c.id ?? c.call_id ?? '')).sort();
check('call_history.php status 200', history.status === 200, history.body);
check('call_history.php returns exactly c1, c2, c3',
  JSON.stringify(histIds) === JSON.stringify(['c1', 'c2', 'c3']),
  histIds);
check('call_history.php total matches the three calls',
  Number(history.body?.total) === 3,
  history.body?.total);

console.log('\n== the answering agent keeps their own calls too (no steal) ==');

const calls101 = await harness.request('calls.php', { body: body({ agent: '101', metric: 'total' }), user: manager });
const list101 = Array.isArray(calls101.body?.data) ? calls101.body.data : [];
const ids101 = list101.map(c => String(c.id ?? c.call_id ?? '')).sort();
check('agent 101 sees c1 (on-net, as term) and c4 (inbound) — the doorbell calls are shared, not moved',
  JSON.stringify(ids101) === JSON.stringify(['c1', 'c4']),
  ids101);

/* ------------------------------------------------------------------ summary */

console.log('\n' + '-'.repeat(72));
if (failures.length) {
  console.log(`ONNET DETAIL CONSISTENCY FAILED — ${failures.length} check(s):`);
  for (const label of failures) console.log('  -', label);
  process.exit(1);
}
console.log('ONNET DETAIL CONSISTENCY OK — the detail view shows every call the count includes');
