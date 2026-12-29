/**
 * The desk's clock, on the client (review finding C7).
 *
 * The app used to carry two clocks: the server resolved every CDR timestamp in
 * DEFAULT_TIMEZONE (one constant for the whole deployment, overridable only in a
 * config file), the browser picked its own zone for "Today", and lib/time.js
 * formatted everything in a hard-coded 'America/New_York'. A desk outside New
 * York therefore opened on the wrong DAY, asked for the wrong 24-hour window,
 * and put its hour chart in the wrong buckets — while every label insisted it was
 * looking at its own local time.
 *
 * Now the zone is a per-domain setting, the server names it in every payload
 * (`timezone`, applied by lib/api.js) and in the page shell (the app-clock
 * island), and these tests pin the client half of that hand-off:
 *
 *   1. the helpers format and parse in the CURRENT zone, not the one the module
 *      happened to load with;
 *   2. `today` — the date the filter bar opens with — follows the zone;
 *   3. the window sent to the PBX for a date range is the desk's day;
 *   4. a zone the runtime cannot resolve is refused, never installed.
 *
 *   node tests/js/timezone.mjs
 */
/*
 * lib/time.js uses React's createElement for the one formatter that returns
 * markup, so the same global the browser supplies (and tests/js/harness.mjs sets
 * for the rendered suites) has to exist before the module is imported.
 */
globalThis.React = (await import('react')).default;
const time = await import('../../assets/js/src/lib/time.js');
/*
 * Through the namespace object: `today` is a function (it derives the desk's
 * date from the clock and the active zone on every call), and `APP_TZ` is a
 * live binding the module reassigns when the desk's zone changes. The function
 * reads APP_TZ at call time, so a destructured `today` would still work — but
 * the namespace access keeps the test honest about reading the current zone.
 */
const { APP_TZ, applyServerTimezone, date, formatCallTime, parseCallInstant, rangeDateTimes } = time;

const failures = [];
const check = (label, condition, extra) => {
  if (condition) console.log('  PASS', label);
  else {
    failures.push(label);
    console.log('  FAIL', label, extra === undefined ? '' : JSON.stringify(extra));
  }
};

/* One instant, two desks: 2026-09-21T22:00Z is 18:00 on Monday the 21st in New
 * York (UTC-4 in September) and 06:00 on Tuesday the 22nd in Manila (UTC+8). */
const INSTANT = new Date('2026-09-21T22:00:00Z');

console.log('== the client clock starts on the deployment default ==');
check('lib/time.js defaults to Eastern, as the server does', APP_TZ === 'America/New_York', APP_TZ);
check('so an evening call is still the 21st', date(INSTANT) === '2026-09-21', date(INSTANT));

console.log('\n== adopting the desk\'s zone moves every derived value ==');
{
  const applied = applyServerTimezone('Asia/Manila');
  check('the setter answers with the zone now in effect', applied === 'Asia/Manila', applied);
  check('the same instant is now the next day', date(INSTANT) === '2026-09-22', date(INSTANT));
  check('and 06:00, not 18:00', formatCallTime('2026-09-22T06:00:00Z[Asia/Manila]') === '6:00 AM',
    formatCallTime('2026-09-22T06:00:00Z[Asia/Manila]'));
  check('a timestamp the PBX labels in the desk zone lands on the desk\'s date',
    date(parseCallInstant('2026-09-22T06:00:00Z[Asia/Manila]')) === '2026-09-22',
    date(parseCallInstant('2026-09-22T06:00:00Z[Asia/Manila]')));
  /*
   * `today` is a function that reads the clock and APP_TZ on every call, so it
   * always reflects the zone the setter installed — no reassignment to reach.
   * This is the whole point of applying the zone in the page shell, before the
   * first render: the filter bar opens on the desk's date, so the default range
   * is the day the server will slice its cache by.
   */
  /*
   * The clock is FROZEN for this one, because "did the default range follow the
   * zone?" is otherwise a question about the hour this suite happens to run at:
   * Eastern and Manila only disagree about the date for part of every day. With
   * the instant pinned, the assertion is a fact rather than a race — and the
   * function has to read the exported APP_TZ, not a zone captured at import.
   */
  {
    const RealDate = globalThis.Date;
    const frozen = new RealDate('2026-09-21T22:00:00Z').getTime();
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [frozen])); }
      static now() { return frozen; }
    };
    try {
      applyServerTimezone('US/Eastern');
      check('a frozen 22:00Z on 21 September is the 21st for an Eastern desk',
        time.today() === '2026-09-21', time.today());
      applyServerTimezone('Asia/Manila');
      check('and the 22nd for a Manila desk, with no re-import in between',
        time.today() === '2026-09-22', time.today());
    } finally {
      globalThis.Date = RealDate;
    }
    /* Back to Manila for the checks below. */
    applyServerTimezone('Asia/Manila');
  }
  check('the report window carries the desk\'s zone into the request',
    JSON.stringify(rangeDateTimes('2026-09-21', '2026-09-22')) === JSON.stringify({
      timezone: 'Asia/Manila',
      datetimeStart: '2026-09-21T00:00:00Z[Asia/Manila]',
      datetimeEnd: '2026-09-22T23:59:59Z[Asia/Manila]'
    }), rangeDateTimes('2026-09-21', '2026-09-22'));
}

console.log('\n== a zone the runtime cannot resolve is never installed ==');
{
  /* Every one of these would throw inside Intl.DateTimeFormat downstream, which
   * is not a label problem but a blank screen: the guard has to be here. */
  for (const bad of ['', null, undefined, 'Mars/Olympus_Mons', 'not a zone', '+08:00', 42,
                    'Asia/Manil; drop', 'x'.repeat(80)]) {
    check('refused: ' + JSON.stringify(bad), applyServerTimezone(bad) === 'Asia/Manila',
      applyServerTimezone(bad));
  }
  check('the clock never moved while they were tried', date(INSTANT) === '2026-09-22', date(INSTANT));
}

console.log('\n== and back again: the setting is a choice, not a one-way door ==');
{
  check('the server\'s spelling (US/Eastern) is accepted verbatim',
    applyServerTimezone('US/Eastern') === 'US/Eastern');
  check('the evening call is on the 21st again', date(INSTANT) === '2026-09-21', date(INSTANT));
  check('the window says so too',
    rangeDateTimes('2026-09-21', '2026-09-21').datetimeEnd === '2026-09-21T23:59:59Z[US/Eastern]',
    rangeDateTimes('2026-09-21', '2026-09-21'));
  /* Two spellings of one zone (US/Eastern and America/New_York) must agree, but
   * they are NOT interchangeable in a cache key — the name is hashed verbatim, so
   * the Settings list offers one id per desk and the server stores what it gets. */
  applyServerTimezone('America/New_York');
  check('the canonical id reads the same instant as the alias',
    date(INSTANT) === '2026-09-21' && rangeDateTimes('2026-09-21', '2026-09-21')
      .datetimeStart === '2026-09-21T00:00:00Z[America/New_York]', rangeDateTimes('2026-09-21', '2026-09-21'));
  check('a zone with no DST of its own is a legitimate choice',
    applyServerTimezone('Asia/Kolkata') === 'Asia/Kolkata'
      && date(new Date('2026-09-21T22:00:00Z')) === '2026-09-22', date(new Date('2026-09-21T22:00:00Z')));
}

console.log('\n== `today` is a function, never a stale snapshot ==');
{
  /*
   * The bug this pins: `today` used to be a value frozen at module load
   * (`let today = date(new Date())`) and refreshed only inside
   * applyServerTimezone() — which early-returns when the zone is unchanged. A
   * page opened before the desk's midnight therefore kept `today` on yesterday
   * and the date-range picker refused to select the new day, with no zone
   * change to trigger a refresh and no reload required to see it.
   *
   * `today` is now a function that reads the clock and APP_TZ on every call.
   * Walk the clock across the Eastern midnight with the zone held fixed and
   * assert the answer follows — a cached snapshot would return 12/28 both
   * times and fail the second check.
   */
  check('today is a function, not a value', typeof time.today === 'function', typeof time.today);
  applyServerTimezone('America/New_York');
  const RealDate = globalThis.Date;
  const t0 = new RealDate('2026-12-28T23:59:59Z').getTime(); /* 18:59 EST, still the 28th */
  const t1 = new RealDate('2026-12-29T05:00:01Z').getTime(); /* 00:00:01 EST, now the 29th */
  let frozenAt = t0;
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [frozenAt])); }
    static now() { return frozenAt; }
  };
  try {
    frozenAt = t0;
    check('just before Eastern midnight, today is the 28th',
      time.today() === '2026-12-28', time.today());
    frozenAt = t1;
    check('just after Eastern midnight, with the zone unchanged, today is the 29th',
      time.today() === '2026-12-29', time.today());
  } finally {
    globalThis.Date = RealDate;
  }
}

console.log('\n' + '-'.repeat(72));
if (failures.length) {
  console.log(`DESK CLOCK FAILED — ${failures.length} check(s):`);
  for (const f of failures) console.log('  -', f);
  process.exit(1);
}
console.log('DESK CLOCK OK — one zone, from the setting to the filter bar');
