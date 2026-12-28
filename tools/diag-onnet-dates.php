<?php
declare(strict_types=1);

/**
 * Read-only diagnostic: why on-net calls may be missing from the Agents
 * overview (and the Dashboard summary) while Call history counts them.
 *
 * The Agents overview reads api/report.php, which is the only reporting
 * endpoint that applies filterCallsByLocalDate(). A call whose
 * callLocalDate() is '' — or falls outside the requested range — is dropped
 * there but kept by api/call_history.php. callLocalDate() resolves the day
 * from a start-timestamp field; if a row's start field is absent or in a
 * shape the fallback chain does not read, the day is '' and the call vanishes
 * from the report payload.
 *
 * This tool scans every day-cache file in CACHE_DIR, finds the rows the
 * classifier calls 'onnet', and reports — for each one — which timestamp
 * fields are actually present and what callLocalDate() resolves it to. It
 * then summarises how many on-net rows would survive filterCallsByLocalDate()
 * and how many would be dropped, and prints the distinct sets of timestamp
 * fields seen on the dropped rows so the missing field can be named.
 *
 * It is READ-ONLY: it never writes the cache, never fetches from the PBX and
 * never touches the database.
 *
 *   php tools/diag-onnet-dates.php [limit-days]
 *
 * limit-days is optional (default 400): the most recent N day files to scan.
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

$files = glob(CACHE_DIR . '/cdr-day-*.json');
if (!is_array($files)) {
    $files = [];
}

/* Newest first (by mtime), then keep the most recent $limitDays. */
$files = array_map('realpath', $files);
usort($files, static fn(string $a, string $b): int => filemtime($b) <=> filemtime($a));
$files = array_slice($files, 0, $limitDays);

$totalFiles = count($files);
$onnetTotal = 0;
$onnetResolved = 0;
$onnetDropped = 0;
/* Distinct field-sets seen on dropped on-net rows, with a count and a sample. */
$droppedFieldSets = [];
/* Distinct field-sets seen on resolved on-net rows, for contrast. */
$resolvedFieldSets = [];
$droppedSamples = [];

foreach ($files as $file) {
    $cached = readCdrDayCache($file);
    if (!is_array($cached)) {
        continue;
    }
    $records = $cached['records'] ?? [];
    if (!is_array($records)) {
        continue;
    }
    foreach ($records as $row) {
        if (!is_array($row)) {
            continue;
        }
        /* classifyCdrType() needs a directory only for the direction-less
         * fallback; direction 3 (on-net) resolves without one. */
        $type = callType($row);
        if ($type !== 'onnet') {
            continue;
        }

        $localDate = callLocalDate($row);
        $fields = diagTimestampFields($row);
        $fieldSet = $fields === [] ? '(no timestamp fields at all)' : implode(', ', $fields);

        $onnetTotal++;
        if ($localDate !== '') {
            $onnetResolved++;
            if (!isset($resolvedFieldSets[$fieldSet])) {
                $resolvedFieldSets[$fieldSet] = 0;
            }
            $resolvedFieldSets[$fieldSet]++;
        } else {
            $onnetDropped++;
            if (!isset($droppedFieldSets[$fieldSet])) {
                $droppedFieldSets[$fieldSet] = 0;
                if (count($droppedSamples) < 5) {
                    $droppedSamples[] = [
                        'id' => (string)($row['id'] ?? $row['call-parent-cdr-id'] ?? ''),
                        'fields' => $fields,
                        'row_keys_with_time' => array_values(array_filter(
                            array_keys($row),
                            static fn(string $k): bool => stripos($k, 'datetime') !== false || stripos($k, 'start') !== false || stripos($k, 'batch') !== false
                        )),
                    ];
                }
            }
            $droppedFieldSets[$fieldSet]++;
        }
    }
}

fwrite(STDOUT, "On-net call date diagnostic\n");
fwrite(STDOUT, "===========================\n");
fwrite(STDOUT, sprintf("Day-cache files scanned : %d\n", $totalFiles));
fwrite(STDOUT, sprintf("On-net rows total       : %d\n", $onnetTotal));
fwrite(STDOUT, sprintf("  resolve a localDate   : %d  (survive filterCallsByLocalDate)\n", $onnetResolved));
fwrite(STDOUT, sprintf("  localDate is ''       : %d  (DROPPED by api/report.php)\n", $onnetDropped));
fwrite(STDOUT, "\n");

fwrite(STDOUT, "Distinct timestamp-field sets on RESOLVED on-net rows:\n");
if ($resolvedFieldSets === []) {
    fwrite(STDOUT, "  (none)\n");
} else {
    ksort($resolvedFieldSets);
    foreach ($resolvedFieldSets as $set => $count) {
        fwrite(STDOUT, sprintf("  %5d  %s\n", $count, $set));
    }
}
fwrite(STDOUT, "\n");

fwrite(STDOUT, "Distinct timestamp-field sets on DROPPED on-net rows:\n");
if ($droppedFieldSets === []) {
    fwrite(STDOUT, "  (none — every on-net row resolves a date)\n");
} else {
    ksort($droppedFieldSets);
    foreach ($droppedFieldSets as $set => $count) {
        fwrite(STDOUT, sprintf("  %5d  %s\n", $count, $set));
    }
}

if ($droppedSamples !== []) {
    fwrite(STDOUT, "\nSamples of dropped on-net rows (id, present timestamp fields, all\n");
    fwrite(STDOUT, "time/start/batch-ish keys on the row):\n");
    foreach ($droppedSamples as $sample) {
        fwrite(STDOUT, sprintf("  id=%s\n    fields: %s\n    keys: %s\n",
            $sample['id'],
            $sample['fields'] === [] ? '(none)' : implode(', ', $sample['fields']),
            $sample['row_keys_with_time'] === [] ? '(none)' : implode(', ', $sample['row_keys_with_time'])
        ));
    }
}

fwrite(STDOUT, "\n");
if ($onnetDropped === 0) {
    fwrite(STDOUT, "RESULT: every on-net row resolves a localDate. The report path should\n");
    fwrite(STDOUT, "count them all — if the Agents overview is still short, the cause is\n");
    fwrite(STDOUT, "something else (check OPcache is serving the new code, and that the\n");
    fwrite(STDOUT, "browser is not replaying a cached response).\n");
} else {
    fwrite(STDOUT, "RESULT: " . $onnetDropped . " on-net row(s) resolve NO localDate and are dropped by\n");
    fwrite(STDOUT, "api/report.php. Note the field set(s) above — the missing start field\n");
    fwrite(STDOUT, "is the one absent from the dropped rows but present on the resolved ones\n");
    fwrite(STDOUT, "(or entirely absent from the dropped rows). Add that field to the\n");
    fwrite(STDOUT, "callLocalDate() fallback chain in includes/reporting/support.php.\n");
}
fwrite(STDOUT, "\n");

fflush(STDOUT);
exit(0);
