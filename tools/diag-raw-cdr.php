<?php
declare(strict_types=1);

/**
 * Read-only diagnostic: dump the raw cached CDR records for given call ids.
 *
 * Used to inspect the full set of fields a call carries, so we can see
 * whether a call attributed to a service user (queue / auto attendant)
 * also carries a real agent somewhere — e.g. the person who answered a
 * queue call, or the agent leg of a transferred/batched call. If it does,
 * the call can be attributed to a real agent instead of being skipped by
 * agentPerformance().
 *
 * Reads the CDR cache (SQLite via cdrStoreDayLoad(), or the JSON day files)
 * and prints the raw JSON of every matching record. READ-ONLY: it never
 * writes the cache, never fetches from the PBX, never touches the DB.
 *
 *   php tools/diag-raw-cdr.php <id> [id2 id3 ...]
 *
 * Each id is matched against the call ids a CDR can carry (id,
 * call-parent-cdr-id, call-orig-call-id, call-term-call-id). Output is one
 * JSON object per matching record, on STDOUT.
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

$argvList = $_SERVER['argv'] ?? [];
$ids = array_slice($argvList, 1);
if ($ids === []) {
    fwrite(STDERR, "usage: php tools/diag-raw-cdr.php <id> [id2 id3 ...]\n");
    exit(2);
}
$wanted = array_map('strval', $ids);

/** Enumerate cached days and records, driver-agnostic (see diag-agent-gap). */
function diagCachedDays(int $limitDays): array
{
    $days = [];
    if (cdrCacheDriver() === 'sqlite' && cdrStore() !== null) {
        $store = cdrStore();
        try {
            $statement = $store->prepare('SELECT domain, day FROM cdr_days ORDER BY day DESC');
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
                if (is_array($loaded)) {
                    $days[] = ['day' => $day, 'records' => $loaded['records']];
                }
            }
        } catch (Throwable $e) {
            fwrite(STDERR, "warning: could not read SQLite cache: " . $e->getMessage() . "\n");
        }
        return $days;
    }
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
        if (is_array($records)) {
            $days[] = ['day' => basename($file), 'records' => $records];
        }
    }
    return $days;
}

$matched = 0;
$days = diagCachedDays(400);
foreach ($days as $day) {
    foreach ($day['records'] as $row) {
        if (!is_array($row)) {
            continue;
        }
        $callIds = callCallIds($row);
        if (array_intersect($callIds, $wanted) === []) {
            continue;
        }
        $matched++;
        echo json_encode($row, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n---\n";
    }
}

if ($matched === 0) {
    fwrite(STDERR, "no matching records found for the given ids\n");
} else {
    fwrite(STDERR, "matched $matched record(s)\n");
}

fflush(STDOUT);
exit(0);
