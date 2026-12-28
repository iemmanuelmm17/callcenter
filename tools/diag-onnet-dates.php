<?php
declare(strict_types=1);

/**
 * Read-only diagnostic: why the Agents overview (api/report.php) can show a
 * lower call count than Call history (api/call_history.php).
 *
 * The Agents overview reads api/report.php, which is the only reporting
 * endpoint that applies filterCallsByLocalDate(). A call whose
 * callLocalDate() is '' — or falls outside the requested range — is dropped
 * there but kept by api/call_history.php. callLocalDate() resolves the day
 * from a start-timestamp field; if a row's start field is absent or in a
 * shape the fallback chain does not read, the day is '' and the call vanishes
 * from the report payload (the summary and the agent table), while Call
 * history still counts it.
 *
 * This tool reads the CDR cache — whichever driver is configured (SQLite
 * via cdrStoreDayLoad(), or the JSON day files) — and reports, for EACH
 * call type, how many rows resolve a localDate and how many would be DROPPED
 * by filterCallsByLocalDate(). For the dropped rows it prints the distinct
 * sets of timestamp fields seen, so the missing start field can be named and
 * added to the callLocalDate() fallback chain in includes/reporting/support.php.
 *
 * It is READ-ONLY: it never writes the cache, never fetches from the PBX and
 * never touches the database.
 *
 *   php tools/diag-onnet-dates.php [limit-days]
 *
 * limit-days is optional (default 400): the most recent N cached days to scan.
 * Output goes to STDOUT.
 */

if (!defined('STDOUT')) {
    define('STDOUT', fopen('php://stdout', 'wb'));
}
if (!defined('STDERR')) {
    define('STDERR', fopen('php://stderr', 'wb'));
}

if (!in_array(PHP_SAPI, ['cli', 'embed', 'phpdbg'], true)) {
    fwrite(STDERR, "This tool only runs from the command line (SAPI: " . PHP_SAPI . ").\n");
    exit(2);
}

require_once __DIR__ . '/../includes/reporting.php';

$limitDays = 400;
$argvList = $_SERVER['argv'] ?? [];
$rawArgs = array_slice($argvList, 1);
if (isset($rawArgs[0]) && is_numeric($rawArgs[0])) {
    $limitDays = max(1, (int)$rawArgs[0]);
}

/** The timestamp fields a call could carry, in the order callLocalDate() and
 *  its siblings try them. Reported so the reader can see which one is absent. */
function diagTimestampFields(array $row): array
{
    $fields = [
        'call-start-datetime',
        'call-batch-start-datetime',
        'call-ringing-datetime',
        'call-answer-datetime',
        'call-batch-answer-datetime',
        'call-disconnect-datetime',
        'startedAt',
    ];
    $present = [];
    foreach ($fields as $field) {
        if (trim((string)($row[$field] ?? '')) !== '') {
            $present[] = $field;
        }
    }
    return $present;
}

/**
 * Enumerate the cached days and their records, driver-agnostic.
 *
 * Returns a list of ['day' => 'YYYY-MM-DD', 'records' => array] for every
 * cached day, newest first, capped at $limitDays. Reads SQLite through
 * cdrStoreDayLoad() when the store is available, otherwise falls back to the
 * JSON day files in CACHE_DIR.
 */
function diagCachedDays(int $limitDays): array
{
    $days = [];

    if (cdrCacheDriver() === 'sqlite' && cdrStore() !== null) {
        $store = cdrStore();
        try {
            $statement = $store->prepare(
                'SELECT domain, day FROM cdr_days ORDER BY day DESC'
            );
            $statement->execute();
            while (($row = $statement->fetch()) !== false) {
                if (!is_array($row)) {
                    continue;
                }
                $domain = (string)($row['domain'] ?? '');
                $day = (string)($row['day'] ?? '');
                if ($domain === '' || $day === '' || count($days) >= $limitDays) {
                    continue;
                }
                $loaded = cdrStoreDayLoad($domain, $day);
                if (!is_array($loaded)) {
                    continue;
                }
                $days[] = [
                    'day' => $day,
                    'records' => $loaded['records'],
                ];
            }
        } catch (Throwable $e) {
            fwrite(STDERR, "warning: could not read SQLite cache: " . $e->getMessage() . "\n");
        }
        return $days;
    }

    /* JSON day files: newest by mtime, capped. */
    $files = glob(CACHE_DIR . '/cdr-day-*.json');
    if (!is_array($files)) {
        $files = [];
    }
    $files = array_map('realpath', $files);
    usort($files, static fn(string $a, string $b): int => filemtime($b) <=> filemtime($a));
    $files = array_slice($files, 0, $limitDays);

    foreach ($files as $file) {
        $cached = readCdrDayCache($file);
        if (!is_array($cached)) {
            continue;
        }
        $records = $cached['records'] ?? [];
        if (!is_array($records)) {
            continue;
        }
        $days[] = ['day' => basename($file), 'records' => $records];
    }

    return $days;
}

$days = diagCachedDays($limitDays);

/* Per type: total / resolved / dropped, plus field-set tallies for dropped. */
$byType = [];
$droppedFieldSets = [];   /* type => fieldSet => count */
$droppedSamples = [];     /* capped samples for the report */

foreach ($days as $day) {
    foreach ($day['records'] as $row) {
        if (!is_array($row)) {
            continue;
        }
        /* classifyCdrType() needs a directory only for the direction-less
         * fallback; direction-coded rows resolve without one. */
        $type = callType($row);
        if (!isset($byType[$type])) {
            $byType[$type] = ['total' => 0, 'resolved' => 0, 'dropped' => 0];
        }
        $byType[$type]['total']++;

        $localDate = callLocalDate($row);
        if ($localDate !== '') {
            $byType[$type]['resolved']++;
        } else {
            $byType[$type]['dropped']++;
            $fields = diagTimestampFields($row);
            $fieldSet = $fields === [] ? '(no timestamp fields at all)' : implode(', ', $fields);
            if (!isset($droppedFieldSets[$type][$fieldSet])) {
                $droppedFieldSets[$type][$fieldSet] = 0;
                if (count($droppedSamples) < 8) {
                    $droppedSamples[] = [
                        'type' => $type,
                        'id' => (string)($row['id'] ?? $row['call-parent-cdr-id'] ?? ''),
                        'fields' => $fields,
                        'keys' => array_values(array_filter(
                            array_keys($row),
                            static fn(string $k): bool => stripos($k, 'datetime') !== false
                                || stripos($k, 'start') !== false
                                || stripos($k, 'batch') !== false
                        )),
                    ];
                }
            }
            $droppedFieldSets[$type][$fieldSet]++;
        }
    }
}

fwrite(STDOUT, "Report vs call-history count diagnostic\n");
fwrite(STDOUT, "=====================================\n");
fwrite(STDOUT, sprintf("CDR cache driver        : %s\n", cdrCacheDriver()));
fwrite(STDOUT, sprintf("Cached days scanned     : %d\n", count($days)));
fwrite(STDOUT, "\n");

/* Totals across all types. */
$grandTotal = 0;
$grandResolved = 0;
$grandDropped = 0;
foreach ($byType as $stats) {
    $grandTotal += $stats['total'];
    $grandResolved += $stats['resolved'];
    $grandDropped += $stats['dropped'];
}
fwrite(STDOUT, sprintf(
    "All rows: total %d | resolve a localDate %d | DROPPED by api/report.php %d\n",
    $grandTotal,
    $grandResolved,
    $grandDropped
));
fwrite(STDOUT, "\n");

fwrite(STDOUT, "Per call type (dropped = kept by call history but dropped by the report):\n");
ksort($byType);
foreach ($byType as $type => $stats) {
    $flag = $stats['dropped'] > 0 ? '  <-- has drops' : '';
    fwrite(STDOUT, sprintf(
        "  %-9s total %6d | resolved %6d | dropped %6d%s\n",
        $type,
        $stats['total'],
        $stats['resolved'],
        $stats['dropped'],
        $flag
    ));
}
fwrite(STDOUT, "\n");

fwrite(STDOUT, "Distinct timestamp-field sets on DROPPED rows, by type:\n");
$anyDropped = false;
ksort($droppedFieldSets);
foreach ($droppedFieldSets as $type => $sets) {
    $anyDropped = true;
    fwrite(STDOUT, sprintf("  [%s]\n", $type));
    ksort($sets);
    foreach ($sets as $set => $count) {
        fwrite(STDOUT, sprintf("    %6d  %s\n", $count, $set));
    }
}
if (!$anyDropped) {
    fwrite(STDOUT, "  (none — every row resolves a localDate)\n");
}

if ($droppedSamples !== []) {
    fwrite(STDOUT, "\nSamples of dropped rows (type, id, present timestamp fields, all\n");
    fwrite(STDOUT, "time/start/batch-ish keys on the row):\n");
    foreach ($droppedSamples as $sample) {
        fwrite(STDOUT, sprintf(
            "  [%s] id=%s\n    fields: %s\n    keys: %s\n",
            $sample['type'],
            $sample['id'],
            $sample['fields'] === [] ? '(none)' : implode(', ', $sample['fields']),
            $sample['keys'] === [] ? '(none)' : implode(', ', $sample['keys'])
        ));
    }
}

fwrite(STDOUT, "\n");
if ($grandDropped === 0) {
    fwrite(STDOUT, "RESULT: every row resolves a localDate. The report path should count\n");
    fwrite(STDOUT, "them all — if the Agents overview is still short, the cause is\n");
    fwrite(STDOUT, "something else (OPcache still serving the old code, or the browser\n");
    fwrite(STDOUT, "replaying a cached response).\n");
} else {
    fwrite(STDOUT, "RESULT: " . $grandDropped . " row(s) resolve NO localDate and are dropped by\n");
    fwrite(STDOUT, "api/report.php while Call history keeps them. For each type above,\n");
    fwrite(STDOUT, "the missing start field is the one absent from the dropped rows but\n");
    fwrite(STDOUT, "present on the resolved ones (or entirely absent from the dropped\n");
    fwrite(STDOUT, "rows). Add that field to the callLocalDate() fallback chain in\n");
    fwrite(STDOUT, "includes/reporting/support.php.\n");
}
fwrite(STDOUT, "\n");

fflush(STDOUT);
exit(0);
