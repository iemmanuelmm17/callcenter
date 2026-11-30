# CallScope reporting

Call-centre reporting dashboard for the Birns PBX: PHP endpoints under `api/`,
a single-page React front end (deployed as `assets/js/app.<hash>.js` +
`assets/css/app.<hash>.css`, built from `assets/*/src`), and a cache of PBX CDRs
under `cache/`.

```
index.php            → redirects into the app shell (portal.php)
portal.php           → the HTML shell that boots assets/js/app.js
api/*.php            → one endpoint per view (session + role gated, JSON in/out)
includes/            → shared code: bootstrap, auth, security, export, PBX client, config
includes/reporting/  → the reporting layer as modules, loaded by includes/reporting.php
                       outcomes.php holds the one definition of missed / abandoned
assets/js/app.<hash>.js → DEPLOYED bundle (generated, minified, content-hashed)
assets/css/app.<hash>.css → DEPLOYED stylesheet (same)
assets/build-manifest.json → which hashed files to load + their sha384 (portal.php reads it)
assets/vendor/       → vendored third-party libraries + fonts (see "Third-party assets")
assets/js/src/       → bundle source (this is what you edit)
assets/css/src/      → stylesheet source (Tailwind entry + hand-written CSS)
assets/js/app.js, assets/css/app.css → dev build, unminified, NOT committed
cache/, logs/        → runtime state, never committed (includes cdrs.sqlite, the
                       CDR day cache; see "CDR cache" below)
tests/, tools/       → development harness (not deployed)
```

## Deploying

The deployed application is plain PHP + static files: copy `*.php`, `api/`,
`includes/` **including `includes/reporting/`**, `assets/`, and `CHANGES.md` to
the web root. There is no build step on the server and no database to migrate —
the front end is the committed prod bundle (`assets/js/app.<hash>.js`,
`assets/css/app.<hash>.css`, named by `assets/build-manifest.json`).

### Interactive Windows installer (existing IIS and PHP)

From a complete copy of the distribution in a folder separate from the destination,
right-click **`install.bat`** and choose **Run as administrator**. Keep `tools/install-windows.ps1` and
`tools/install-check.php` alongside the rest of the distribution. The installer
requires Windows PowerShell 5.1, IIS with Request Filtering, an existing IIS
site/application and PHP handler, plus a local PHP 8.1+ CLI with cURL and JSON.
It does **not** install IIS or PHP, create a site, configure its PHP handler,
create an IIS application, add a binding, or install an HTTPS certificate.

The installer asks for the destination folder (do not choose the site root if it
contains another application), PHP CLI path, the existing IIS application-pool
identity (for example `IIS AppPool\CallScope`), task name and interval. It checks
the PHP CLI, verifies the production and vendor asset hashes before and after
copying, preserves `cache/` and `logs/`, grants the chosen identity read/execute
access to the app folder and modify access to those default directories, and installs the alert task as **Local
System**, with overlapping instances disabled. It asks before replacing a task.
The task starts on its schedule; domain alerts still require a manager to save
phrases and recipients and enable them in the app.

For a new configuration, it prompts for PBX OAuth credentials, the dedicated
monitor key, STARTTLS SMTP settings and an optional SIP-flow token. Secrets are
entered without echo and are not passed as command-line arguments. Administrative
PowerShell transcription, terminal recording, or other privileged monitoring can
still expose entered values. The generated `includes/config.local.php` is UTF-8
**without a BOM**, checked with `php -l`, and restricted to SYSTEM, administrators
and the selected IIS identity. No secret is added to Git. Confirm the PBX's
transcription month basis and set `INTELLIGENCE_MONTH_TIMEZONE` manually when
needed; the installer does not guess it.

If an existing `config.local.php` is found, it is kept unless you explicitly
choose to replace it. Replacement backs it up under a restricted unique folder
in `%ProgramData%\CallScope-Installer-Backups`; only SYSTEM and administrators
are granted access. Replacement **does not merge** custom settings: restore any
needed custom constants from the backup, particularly external `CACHE_DIR`,
`LOG_DIR`, timezone and recording settings. The installer never deletes existing
runtime state, but changing configured paths may make old state unavailable until
those paths are restored. It only grants access to the default app-local cache and
logs; verify permissions yourself for any external locations. Keep backups secure.

The installer merges IIS `requestFiltering` hidden-segment rules into the app's
`web.config` for `includes`, `cache`, `logs`, and `tools`; it does not replace
other existing settings. IIS must have the Request Filtering feature enabled and
allow these settings at the application level. If you enter the app's reachable
base URL, the installer confirms that the URL serves a temporary public test file
and that temporary files in all four protected folders return 403/404. If you skip
the check, or if an IIS rule is locked or the URL is not reachable, verify and fix
protection before exposing the app. Also test authenticated access to these paths,
HTTPS, the correct IIS PHP handler and the application-pool permissions. A
pre-existing config file's ACL is not changed when you choose to preserve it.

An optional pure-function smoke test can be run on a Windows machine before
installation; it creates temporary files but does not modify IIS or Task Scheduler:

```text
powershell -NoProfile -ExecutionPolicy Bypass -File tests\windows\install-smoke.ps1 -Php C:\php\php.exe
```

Finally run the task manually in Task Scheduler, inspect its result and server
logs, and test a real PBX call, SMTP delivery and recording link. The installer
checks configuration syntax, **not** live PBX access, SMTP delivery, CDR window
semantics, transcription-month semantics or scheduler execution. If a step fails,
rerun after correcting it; copies already made are not automatically rolled back.

Cache the two hashed files hard (`Cache-Control: public, max-age=31536000,
immutable`): their names change whenever their bytes do, so a deploy cannot be
half-served. `npm run build:prod` before committing any source change — `npm
test` fails if the committed pair is stale.

**Upload in binary mode, and verify it.** Every vendored file and both build
artifacts are loaded with a Subresource Integrity hash, so the bytes that arrive
at the browser must be the bytes in `VENDOR.json` / `build-manifest.json`. An
ASCII-mode FTP transfer rewrites LF as CRLF, the browser then blocks the file
("failed to find a valid digest in the integrity attribute") and the dashboard
renders blank. Two things are here to make that visible rather than mysterious:

* the repository pins line endings in `.gitattributes` (`* text=auto eol=lf`,
  and `-text` for everything whose bytes are hashed), so a Windows checkout
  cannot rewrite them either;
* `node tools/deploy-check.mjs <base-url>` fetches what the server is actually
  serving and compares it byte for byte with this repository, naming any file
  that differs and saying whether the cause was a line-ending rewrite:

  ```
  node tools/deploy-check.mjs http://example.com/callscope/
  npm run deploy:check -- http://example.com/callscope/
  ```

  It also checks that the manifests on the server are this revision's, so a
  deploy of the wrong tree is reported as such. Exit code is 1 on any mismatch,
  so it can gate a deploy script.

If a mangled upload does get through, the page says so itself: portal.php stats
every file the manifests name and renders a `#deploy-warning` block listing the
files whose size does not match, above the (blocked) app.

## Third-party assets

The page loads React, ReactDOM, Chart.js, Font Awesome and IBM Plex Mono from
`assets/vendor/`, and Tabulator lazily from the same place. Nothing is fetched
from a CDN and every tag carries an SRI hash, so the app works on a network that
blocks the public internet — and a compromised CDN cannot run code in an
authenticated session.

```
npm run build:prod   # also regenerates nothing here; vendor files change only when a version does
node tools/vendor.mjs          # re-copy the vendored files from node_modules
node tools/vendor.mjs --check  # verify their hashes (part of npm test)
```

Versions are pinned in `package.json` (devDependencies only), the files come out
of those npm packages — never a CDN — and `assets/vendor/VENDOR.json` records
each file's sha256/sha384 plus the upstream licenses in
`assets/vendor/licenses/`. Bumping a version is: change the pin, `npm install`,
`node tools/vendor.mjs`, `npm run build:prod`, commit. `tools/no-cdn.mjs` (in
`npm test`) fails if a template or source starts referencing a CDN again.

Configuration comes from the environment (`PBX_SERVERS`, `PBX_CLIENT_ID`,
`PBX_CLIENT_SECRET`, `PBX_SIP_TOKEN`, …) or from `includes/config.local.php`,
which stays on the server (it is git-ignored).

## Missed and abandoned

Every report derives missed and abandoned calls from
`includes/reporting/outcomes.php` — one place, so the same call cannot be
abandoned on one screen and missed on another:

| outcome | rule |
| --- | --- |
| `answered` | answer timestamp on either leg (`call-answer-datetime` **or** `call-batch-answer-datetime`) or any talking seconds |
| `abandoned` | not answered, and the call reached a queue or auto attendant (queue / AA / IVR signals in the CDR, or a queue batch leg) |
| `voicemail` | not answered, and it ended in a mailbox (voicemail fields, or `call-direction` 2) |
| `noanswer` | not answered, and it never reached a queue, an IVR or a mailbox |

`missed` in the reports means "not answered" (all four except `answered`), and
`abandoned` is a subset of it. The Dashboard's offered volume is
`inbound + missed`; the Queues screen's offered is `answered + abandoned` for
the queued calls only, which is a scope difference and is stated in its column
tooltips. `tests/php/outcomes.mjs` asserts that all seven report navs agree on
these numbers for the same CDRs.

## Drill-downs

Every figure that opens a call list sends the filters that figure was computed
with, so the list adds up to the number that was clicked: the agent (or the whole
table), the queue scope, the date range of the screen the number came from, the
part of an hour a Simultaneous interval covers (`timeFrom`/`timeTo`), and — for a
row that *is* one call — its `callId`. The same filters drive the CSV export.

What the global bar holds comes along too — outcome, sentiment, wait, callback
state — because the list behind a card is that card's population, not the whole
day. A filter the bar owns and no card names is therefore shown in the modal as
a chip (`Outcome`, `Sentiment`, …), so the rows can be read against the scope
that produced them; an unknown filter value is no filter on either endpoint
rather than a silent empty list. Two figures deliberately do **not** narrow with
the bar: the missed-returned / missed-not-returned worklist and the Transfer
reasons pairs. They classify interactions over the scoped period — a miss stays
returned even when the outbound leg is outside the subset you happen to be
viewing — and the chip above them names the subset the rows are drawn from.

The call-details modal also carries a **Rec** column (plays the recording in a
tray under the table; resolved on click, never cached in the row) and a **SIP
flow** column (the cradle-to-grave dialog, shared with Call history). Both are
booleans on the row — `hasRecordingHint` / `hasFlowHint` — because resolving
either one is a PBX walk.

## Dates, days and the time zone

A report day is a wall-clock fact, so it belongs to the desk, not to the server
it happens to run on. **Settings → Service desk → Timezone** stores `timezone`
per domain, in the same file as the SLA targets and the opening-hours calendar
(`cache/settings-<sha256>.json`), defaulting to `DEFAULT_TIMEZONE`
(`includes/config.php`, `US/Eastern`) for a tenant that has never chosen one.

That one value decides:

* which date a call belongs to — `callLocalDate()` and therefore every
  `filterCallsByLocalDate()`, card and chart;
* the hour-of-day buckets the hour chart and the drill-down's `hour` filter use;
* the `[00:00, 23:59:59]` window a day is fetched from the PBX with
  (`easternDayWindow()` — the name is historical, the window is the desk's);
* whether a call was inside the opening hours, and so what `hours=business`
  counts;
* the day-cache key. `cdrDayCacheFile()` hashes the zone into the filename and
  the SQLite store keys days on `(domain, tz, day)`, on purpose: **changing the
  timezone re-fetches the days in the requested range** rather than serving a
  day cut by the old boundaries. That is the cost, and it is the whole point.

The plumbing is one rule: *whoever resolves a date resolves the zone first.*
`includes/timezone.php` holds the resolver (`reportingTimezoneName()`,
`reportingTimezone()`, `setReportingTimezone()`, `normalizeTimezoneName()`);
`authorizedFilters()` applies the signed-in user's domain setting at the top of
every reporting endpoint, so no aggregation helper may read `DEFAULT_TIMEZONE`
directly. `portal.php` writes the same value into a `#app-clock` JSON island
before the bundle runs and `lib/api.js` re-applies the `timezone` field every
payload carries, so the browser's "Today", the range the date picker opens with
and the `datetimeStart`/`datetimeEnd` window sent to the PBX are the desk's — a
tenant in Manila no longer opens on yesterday. `api/session.php` and
`api/login.php` answer the zone too, because neither runs through
`authorizedFilters()`.

Two deliberate edges. A bare UTC offset (`+08:00`) is **refused**: it has no DST
rules, so a desk stored that way drifts by an hour twice a year — which is the
bug this setting exists to fix. And `US/Eastern` is kept as the stored default
rather than renamed to `America/New_York`: the two are the same zone but
different cache keys, so a rename would have invalidated every day cache on
every box for a spelling.

## CDR cache

The raw PBX CDRs are cached per day (domain + timezone + date — the timezone is
the tenant's own setting, see *Dates, days and the time zone* above) so a report
does not refetch history. Two backends, chosen by `CDR_CACHE_DRIVER`:

| value | storage | when |
| --- | --- | --- |
| `auto` (default) | SQLite when `pdo_sqlite` is available, else JSON | start here |
| `sqlite` | `cache/cdrs.sqlite` (`cdr_days` + `cdr_records`) | after checking `status` |
| `json` | `cache/cdr-day-<sha256>.json`, one file per day | previous behaviour |

Move an existing deployment over with `php tools/cdr-cache.php` (status, import,
verify, days, prune) — see `CHANGES.md` for what each command guarantees. Until a
day has been imported, the JSON file for it is still read, so the switch can be
flipped without a cold cache.

A node client's `cdr-out/cdr-<date>.jsonl` files are imported into the day cache
the first time a day is read and served from the cache after that, so a
deployment with those files does not re-parse them on every request.

### When a range is slow

Two read-only meters, run from the command line on the server:

```
php tools/cdr-timing.php <domain> [start] [end] [--runs=2]   # where the time goes
php tools/pbx-bench.php <domain> [server] --token=<bearer>   # what the PBX allows
```

`cdr-timing` times the whole report path stage by stage (twice, so the cold and
warm requests are side by side) and prints peak memory; it refuses a range that
is not fully cached and names the days to warm. `pbx-bench` proves whether the
PBX honours a page larger than 250 and how many requests per second it sustains,
then prints the `CDR_PAGE_SIZE` / `PBX_REQUESTS_PER_SECOND` lines for
`includes/config.local.php`.

## Development

`package.json` exists **only** for the development toolchain; it is not needed in
production.

```
npm install          # esbuild, Tailwind CLI, jsdom, acorn, php-parser, php-wasm
npm test             # everything: lint, coverage, audits, build, js smoke, api matrix, cdr cache
npm run build        # dev build: assets/js/app.js + assets/css/app.css (git-ignored)
npm run build:prod   # deploy build: minified, content-hashed, writes assets/build-manifest.json
npm run build:js     # JS only
npm run build:css    # CSS only
npm run lint:php     # syntax + banned-construct scan over every .php file
```

* **Edit the sources under `assets/js/src/` and `assets/css/src/`, never the
  built files.** `npm run build` rewrites the dev bundles; `npm run build:prod`
  rewrites the deployed pair and the manifest, and `npm test` fails if the
  committed pair is stale (`tools/prod-build.mjs` rebuilds and compares). The
  build is deterministic (identical sources → byte-identical output), so a rebuild that
  produces no diff means the committed bundle really does match the source.
  `assets/js/src/app.js` is the entry point (React root + `App`); everything
  else lives in `lib/` (api, time, format, sla, recording, react helpers,
  theme) and `components/` (one file per screen or dialog). The table of
  contents is `tools/app-modules.json` and `tools/module-budget.mjs` fails the
  build if a module grows past 2,000 lines or is imported by nobody.
* `tools/css-coverage.mjs` fails the build if any Tailwind utility or custom
  class used in the sources is missing from the built stylesheet — the check
  that keeps a Tailwind class from silently disappearing.
* `tools/ui-audit.mjs` (`npm test` runs it with `--strict`) checks the UI
  consistency rules that a compiler cannot: every clickable element must say
  how it behaves (`cursor-pointer` / `cursor-default`), keyboard-reachable,
  and explained by a `title`; colours in JS must use the theme tokens; loading
  states must render the shared `skel()` placeholder; heavy third-party code
  must be loaded on demand. Run it on its own for the full report.
* `tests/js/` runs the real bundle in jsdom with React and Chart stubs;
  `tests/php/` executes every `api/*.php` under real PHP 8.4 (php-wasm) and
  asserts the session/method/role gates and the response contract. The CDR
  store's SQL is executed against real SQLite through `node:sqlite` (the PHP
  runtime here has no `pdo_sqlite`), and the PHP cache is exercised against both
  backends with a recording connection double. `tests/php/outcomes.mjs` pushes
  one synthetic day of CDRs through every report endpoint and asserts that the
  missed and abandoned totals reconcile across the Dashboard, Agents, Queues,
  Telephone Numbers, Auto Attendants, Call history and Alerts.

## Topics, summaries and keyword watch

Office managers can open **Topics & summaries**, review topic counts and call
summaries, manage domain-wide watched phrases, and manually email selected tagged
calls. `api/intelligence.php` enforces the manager role on every operation.
The report defaults to the current desk-calendar month through today and has its
own month selector for past months. Department, site, agent and hours scopes
still apply; hours default to all on this report. The call table shows only
calls with topics, offers 30/50/100 rows per page and highlights keyword matches
red. The topic browser shows the ten most common topics by default; search all
topics or expand the list and sort by call count or name. CDR topics are used
while lookups are pending or unavailable, with those rows marked incomplete.
Separate watched phrases with commas or line breaks. To retain a comma within
one phrase, enclose it in double quotes; double a quote within a quoted phrase.
Existing comma-containing phrases are quoted automatically in the editor.
Phrase matching is case-insensitive substring matching across topics, summaries
and transcript segments. Tags are recalculated against the current watch list;
removing a phrase removes its tag on the next scan. Topic counts include CDR topics and retrieved jobs; they are provisional
while loading and may be incomplete (partial jobs are flagged). Filter calls by
match status and optionally a saved keyword. A known match on a partially checked
call can appear in both Matched and Incomplete; No match includes only fully
checked calls. The scrollable table retains pagination and a sticky header.
Export filtered calls to Excel creates an XLSX in the browser containing all
filtered pages, summaries and matching excerpts, plus report scope and coverage
metadata. Exports are available during checking when filtered rows are available;
the file name and report information identify partial results. Unavailable checks
and incomplete cache coverage are also flagged. Treat
these files as sensitive. Call rows, Excel exports, and both manual and scheduled
emails show the call-start date and time in the domain reporting timezone, plus
caller number, originally dialed number, and destination. These use the existing
Calls report's From, Dialed and To mappings; the destination is the value on
that CDR leg and may not represent the last hop of a transferred call. Missing
fields are shown as Unknown. Some older trimmed caches or imported data may lack
these fields and need a refresh or re-import to show them. Optional scheduled
keyword email alerts are described below.

The report retrieves one transcription per job using the authenticated PBX
session. It takes the call ID and month from a valid CDR
`prefilled-transcription-api` when present (including its `orig_callid`,
`term_callid` and `by_callid` when supplied; the URL's host is never fetched),
or uses `call-id` and the configured `INTELLIGENCE_MONTH_TIMEZONE`. A different
CDR call-ID field can be selected using `INTELLIGENCE_CALL_ID_FIELD`. For CDRs
without a recorded PBX source, `INTELLIGENCE_PBX_SERVER` can explicitly select
a key from `PBX_SERVERS`. A manual
YYYYMM override takes precedence. The PBX's exact month basis has not been
confirmed: verify it against real records before configuring the timezone.
Offset-less CDR timestamps are interpreted in the desk timezone before conversion.
Missing IDs, lookup errors, unfinished jobs and incomplete intelligence responses
are identified rather than counted as successful searches.

#### Checking SMTP and timeout errors

Office managers can open **Topics & summaries → Keyword Watch → Automatic keyword
email alerts → Check email configuration**. **Check SMTP connection** performs a
non-delivery SMTP `NOOP` using the configured host, credentials, required
STARTTLS and certificate verification; it sends no message or call data. It runs
in the web application's PHP process, not the Local System scheduled task. A
successful check does not prove authentication was performed (a server may not
advertise AUTH) or that mail can be sent. Servers that reject `NOOP` may fail this
check even if they accept mail. **Send test email** sends a separately labeled
message without call details to the single address entered; it does not change
saved recipients, alert state, or review status. SMTP acceptance is not proof of
delivery; check the inbox/spam folder. If a test send times out or the browser
loses the response, check the inbox and server logs before retrying.

cURL error 28 means an SMTP operation exceeded its time limit; the error alone
does not show whether it happened during connection, TLS, authentication or
message upload. The overall timeout defaults to 30 seconds and applies to manual
mail, automatic alerts, test emails and the connection check. To change it, add
this line to `includes/config.local.php` (outside any comment):

```php
define('INTELLIGENCE_SMTP_TIMEOUT', 60); // seconds; integer from 1 to 300
```

An invalid setting makes SMTP unavailable until corrected; removing the line
restores the 30-second default. The cURL connection-phase limit (including DNS and protocol handshakes) remains
10 seconds, or the overall timeout if shorter. A longer total timeout does not
lengthen that connection limit. It can tie up an IIS worker or prolong a scheduled scan; make
sure IIS/FastCGI, reverse proxies and the scheduled task permit the chosen wait.
PHP execution limits are extended for these web operations, but external limits
can still interrupt them. If web and scheduled CLI deployments use different
configuration files or PHP caches, verify each uses the updated setting and
refresh/restart the relevant PHP process if necessary. A timeout may still be
ambiguous: check the recipient or Microsoft message trace before retrying.

On the affected server, confirm the SMTP host and port with your mail
provider, DNS, firewall/outbound rules, any SMTP proxy, and that the provider
supports **STARTTLS** on the configured port (often 587; implicit-TLS port 465 is
not supported by this configuration). In PowerShell, `Test-NetConnection
<SMTP-host> -Port <SMTP-port>` checks TCP reachability only; it does not check
TLS, login, or delivery. Check SMTP server logs for the actual failure and whether
the original alert was accepted. Compare the IIS PHP configuration, trust store,
network and account permissions with the PHP CLI and Local System task; a web
check succeeding cannot guarantee the scheduled task will work. Do not disable
certificate verification or post credentials when troubleshooting.

Set the `INTELLIGENCE_SMTP_*` constants in `includes/config.local.php` as shown
in `includes/config.local.example.php` to enable authenticated STARTTLS mail.
Certificate verification is mandatory. Automatic alerts and manual emails add
`call-orig-from-name` after the caller number when the CDR provides it. If the
name is missing, they show only the number. The originally dialed and destination
lines remain number-only because their CDR name fields are not confirmed. Older
cached records or previously opened report snapshots may lack the caller name;
refresh the report after updating and verify the PBX's returned fields.

The manager enters recipients and selects calls, including unmatched and
incomplete calls. Select/unselect filtered calls applies across all currently
loaded filtered pages; selections outside the filter remain selected until
cleared. The application sends batches of up to ten calls per email, re-fetching
available transcription jobs and labeling incomplete or unavailable ones. CDR-only
calls include their available signed CDR topics, without a transcription summary;
the server rechecks matches against the current watch list. Successful batches are
removed from the selection; on failure the rest remain selected. Verify the failed
batch before retrying because its delivery may be uncertain. An accepted email means the SMTP server accepted it, not that it
was delivered. Excerpts may contain sensitive data: verify recipients and use a
mail server appropriate for that data. The application stores domain watch lists
and a server-only call-reference signing key under `CACHE_DIR` (not transcript
text); keep this directory persistent and shared between application workers, and
configure the web server to deny HTTP
access to cache and logs, or place them outside the web root.

#### Excluding extensions from automatic alerts

In **Topics & summaries → Keyword Watch → Automatic keyword email alerts**, office
managers can save **Exclude extensions from automatic alerts** for their domain.
Separate exact extension IDs with semicolons, commas or new lines; matching ignores
case but preserves leading zeroes. Clear the list to remove all exclusions.
Letters, numbers, `_`, `.`, `*`, `#`, `+` and `-` are accepted; `*` is a literal
character, not a wildcard. The option affects automatic alert emails only: calls
remain in reports and can still be selected for manual email.

For each PBX CDR leg, matching checks the caller and destination identifiers in
`call-orig-user`, `call-term-user`, `call-orig-from-user`, `call-orig-to-user`,
`call-orig-request-user`, `call-orig-caller-id` and `call-term-caller-id`. This
covers both inbound and outbound calls and the originally dialed party when the
PBX supplies those fields. A `user@domain` or `sip:user@domain` is matched only
when the domain is the same as the current tenant. Values are matched exactly,
not as number prefixes. The CDR represents one leg, not necessarily the entire
forwarding chain; missing fields or other legs can prevent a match. When an
identifier is missing and no available field matches, automatic alerts are
allowed, not held for review. Verify with
real inbound, outbound and forwarded CDRs before relying on this as a privacy
control. Older cached report data does not affect the worker's live CDR checks.

An identifiable call observed and skipped as excluded is recorded as skipped,
including a pending or reviewed retry; removing the extension later allows new eligible calls but does
not replay skipped ones. Calls that were never discovered while the exclusion was
active cannot be retroactively identified as skipped. An email already being sent
may still arrive when an exclusion is saved. Invalid saved exclusion data blocks
automatic processing rather than silently allowing email; correct and save the list.

### Scheduled keyword alerts (Windows)

Automatic alerts poll the PBX CDR API for enabled domains; they do **not** use
webhooks. Configure `INTELLIGENCE_SMTP_*` and `INTELLIGENCE_MONITOR_API_KEY` in
server-only `includes/config.local.php` (see `includes/config.local.example.php`).
The dedicated PBX API key needs permission to read CDRs, transcriptions and recordings for
each enabled domain. Every configured PBX server used by the worker must use
HTTPS. SMTP uses authenticated STARTTLS and verifies certificates. Do not put
credentials in Git.

Each run scans the **last 24 hours** of CDR start times, per enabled domain,
to catch long calls and delayed CDRs. The first, most recent window defaults to
10 minutes; change it with a whole number from 1 to 1440 in the server config:

```php
define('INTELLIGENCE_CDR_LOOKBACK_MINUTES', 30);
```

The remaining overlap is scanned in one-hour windows. A durable per-domain
checkpoint tracks missed discovery windows; at most four additional one-hour
windows are caught up per run, starting with the oldest. The report shows remaining
catch-up time and discovery errors. A partial or failed window is not checkpointed;
returned partial CDRs are retained. Pending retries run before discovery and are
also attempted when discovery fails. A failed retry window does not prevent other
retry windows from being processed. Both failure types cause a nonzero task exit.

This substantially increases PBX traffic compared with the former 10-minute poll;
measure task duration and PBX load before selecting a scheduler interval. The
checkpoint starts at enablement minus 24 hours (existing enabled domains without a
checkpoint start at their stored enablement time minus 24 hours), while the call
completion cutoff still prevents alerts for calls completed before enablement.
A long outage or an upgrade of a long-enabled domain can therefore take many runs
to catch up. Calls older than the existing 24-hour retry deadline go to review,
not automatic email. Recovery is limited by PBX retention and availability, and
cannot guarantee discovery of calls that start more than 24 hours before completion
or visibility when the PBX filters on start time. Confirm PBX window semantics.
Identifiable incomplete CDRs are surfaced for review; potentially ongoing calls
with no end time are tracked and reviewed after 24 hours rather than immediately.
A stable CDR ID with unknown dates can be shown as a limited review even when
its eligibility after enablement cannot be confirmed; it is never auto-emailed.
Records without a sufficiently safe reference are counted in the last-run warning
instead of being guessed into a call record.

An office manager saves watched phrases and the domain's **Automatic alert
recipients** (1–10 addresses separated by semicolons) in the report's Keyword
Watch drawer, then enables **Automatic keyword email alerts**. Only that domain's
saved addresses receive its automatic alerts. The old server-level
`INTELLIGENCE_ALERT_RECIPIENTS` setting is ignored. Clearing the recipient list
pauses checking and sending, but the worker continues to discover and queue calls
while it runs. A message already in flight may still be delivered. Existing
enabled domains, saved recipients, pending jobs and notification history are
preserved on upgrade.

Enabling starts with calls completed after that point, not historical calls.
Report checks made after enabling suppress the automatic email for that call even
if no email was sent; earlier report checks cannot reliably suppress alerts.
Already checked calls are not automatically rechecked when watched phrases change.
The worker uses current watched phrases and does not apply report site or department
filters. Disabling stops further work, though an in-flight email may still arrive.
Re-enabling starts a new cutoff. Checks search summary, topics and transcript
segments; an automatic message contains the summary, topics and matching excerpts.

Automatic emails highlight matching watched phrases and, when available, the
**Listen to recording** button links directly to the PBX's HTTPS
`file-access-url`. The worker retrieves this URL using the dedicated service key;
it does not download, proxy or store the audio, and does not put the service key
in the email. The PBX key needs permission to read recordings for every enabled
domain. The recording server decides whether the browser plays or downloads the
file, its format, and whether the URL remains valid. The app cannot guarantee a
30-day lifetime or revoke a direct URL; anyone with it may access the recording
and forward it. Treat emails and recording URLs as sensitive. Mail scanners and
email infrastructure may see and access the link. The app cannot record clicks
on direct links; check recording-server logs if needed.

If the recording identifiers or a valid HTTPS `file-access-url` cannot be obtained,
the automatic alert is still sent and says the recording link is unavailable.
Manual selected-call emails are unchanged. `INTELLIGENCE_RECORDING_URL` is no
longer needed for new emails; leaving it in local configuration has no effect.
Existing emailed app links still validate their original 30-day tokens and then
redirect to the current PBX URL without transferring audio. Once redirected,
the destination's own access and expiration rules apply. Retain the shared
monitor storage and keep the previous endpoint reachable for old links that
have not expired; scheduled runs continue to clean up expired link records.

Discovered completed CDRs are stored by domain and CDR ID and first checked about
five minutes after completion. If the job ID or intelligence is not ready, the
worker revisits the relevant CDR start-time windows, including windows older than
the discovery window, until the existing 24-hour deadline. After 24 hours a call that has not been checked is
flagged for review instead of automatically emailed, including calls that aged
out while recipients were paused. Stored completed states prevent overlapping scans
from resending. SMTP errors or a process crash during sending may be ambiguous;
without a manager's action the worker does **not** automatically resend. Mail
acceptance by SMTP does not guarantee delivery.

The report's **Automatic alert review** column shows outstanding review reasons
and a **Mark reviewed** action. Set **Review status → For review** to show only
outstanding reviews in the same paginated call table, including calls without
topics. This filter uses the selected report month and also includes older review
records whose call date is unknown. Records that cannot be safely matched to a
CDR appear as limited-detail rows with unknown fields; they cannot be selected
for manual email. If site, department, agent or hours filters are active,
limited records whose scope cannot be verified are excluded and a warning says
how many were hidden. Clear those scope filters to see them. The Excel export
includes the currently filtered review rows and is marked partial when details
are missing. **Mark reviewed** queues that review for a new 24-hour retry window;
it does not send immediately. The scheduled worker re-fetches the original CDR,
checks the current watch phrases and uses the current saved domain recipients.
SMTP failures during the renewed window are retried with backoff. **If an earlier
attempt actually delivered, these retries can send duplicates**; check the inbox
or Microsoft message trace before marking reviewed if duplicates matter.

A retry needs a reliable CDR ID and call start time. Reviews lacking either remain
visible with an explanation instead of guessing which call to email. The PBX must
still retain the matching record. Retries run only while automatic alerts are
enabled and recipients and watched phrases are configured; the 24-hour window
continues to elapse while paused or disabled. The number waiting appears in the
Keyword Watch automatic-alert section. If the retry window expires, the item
returns to review; if the CDR is now before the most recent enablement or another
job has already been checked or sent, it also returns to review rather than
bypassing existing suppression. After rechecking, calls without a current keyword
match are not emailed. A process interruption while sending is uncertain and
returns to review rather than silently resending; mark it reviewed again to retry.

For SMTP uncertainty, verify delivery before sending manually. New pending retries
retain a non-sensitive last-known cause (for example missing job ID, unfinished
transcription, no topics, failed lookup or unavailable CDR); older records may
not contain enough information to explain the exact cause. A cURL error code, when
available, is not proof of whether a message was delivered. The Excel export includes
review reasons for its filtered calls.

Create a Windows Task Scheduler task with a repeating trigger at your preferred
interval, **Run whether user is logged on or not**, and **Do not start a new
instance**. Set the action to the full path of the same PHP CLI installation
used by the application and pass the full path to `tools/intelligence-monitor.php`
as its argument. For example (adjust both paths to your server):

```text
Program/script: C:\php\php.exe
Add arguments:  C:\inetpub\wwwroot\callscope\tools\intelligence-monitor.php
Start in:       C:\inetpub\wwwroot\callscope
```

Install PHP cURL and give the task account read access to the app and server
configuration, and read/write access to the **same persistent** `CACHE_DIR` and
`LOG_DIR` as the web server. Deny HTTP access to those directories and `includes`,
or place them outside the web root. Allow enough execution time; a file lock
prevents overlap. PBX limits, retry behavior, permissions, actual CDR fields and
capacity affect coverage. The PBX lookup month must be resolvable via its
prefilled link or `INTELLIGENCE_MONTH_TIMEZONE`; the browser-only month override
is not used. Monitor task results, application logs, and the report drawer's last
run and reviews. Enabling alerts does not install the task.

The report's Email status column shows the latest recorded SMTP acceptance for a
CDR, including manual and automatic sends and recipients. "No email recorded" is
not proof no email was sent, especially for old emails or if recording failed.
Refresh to see sends from other sessions. Pending calls, recipient history and
deduplication records are sensitive and retained under `CACHE_DIR/intelligence-monitor`;
protect and back up this directory, share it between web and CLI processes, and
monitor disk space. Deleting it can cause missed or repeated alerts.

**Upgrade from webhook monitoring:** the app no longer creates or uses PBX
subscriptions. Existing subscriptions are **not deleted**; remove them manually
in the PBX. The old `/api/intelligence-webhook.php` endpoint returns HTTP 410,
so the PBX may report delivery errors until those subscriptions are removed.
Webhook URL, IP allowlist and subscription-server config values are no longer used.
The previous queue and existing subscription identifiers remain in protected state;
keep identifiers confidential. Live PBX time-window behavior, the scheduled task
and SMTP delivery must be verified in the actual deployment.

CDR caches created before this version may not contain the job ID or the
prefilled transcription URL, because older versions trimmed these fields. They
can therefore appear as missing even if the PBX has intelligence data. Refresh
or expire those CDR cache days (and any imported node JSONL source) before relying
on historical coverage; the default closed-day cache lifetime is one year. The
report also flags an incomplete date cache. A large range may require many PBX
requests. The selected month is warmed in batches and lookups use the domain's **Settings → Topics & summaries → Transcription lookup
workers** value (1–32 simultaneous requests per browser; default 8). Only office
managers can change it. Save, then reload the report to start a new check with
the updated value (the report reload button is enabled after checking finishes);
other open browsers also need to reload. The number is per
browser, not a domain-wide total, so multiple users can multiply the server load.
The shared per-PBX-server rate limit and retry rules still apply to all PBX
traffic: it defaults to five requests per second and is configured by the server
administrator with `PBX_REQUESTS_PER_SECOND` in `includes/config.local.php`
(see the PBX benchmark above). Raising either setting can overload the server or
trigger throttling; throughput also depends on latency and PHP worker capacity. Progress and
partial results are displayed; counts
and pages may change until checking finishes.
