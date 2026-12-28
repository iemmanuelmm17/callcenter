<?php
declare(strict_types=1);

/**
 * Read-only diagnostic: why the Agents total differs from the Summary total.
 *
 * The Agents screen (api/report.php -> agentPerformance) and the Summary
 * (api/report.php -> summary) are computed over the SAME call set in one
 * request, yet the Agents total can be lower than the Summary total. The
 * cause is agentPerformance()'s grouping: it counts a call only when the
 * call's agent resolves to a real (non-service) directory user. Calls
 * attributed to a service user (queue, auto attendant, other system-*
 * extensions) or to an unknown/absent agent are counted by summary() but
 * skipped by agentPerformance(), so they appear in the Summary but in no
 * Agents row.
 *
 * This tool reads the CDR cache (whichever driver is configured — SQLite via
 * cdrStoreDayLoad(), or the JSON day files), builds the user directory from
 * the cached user files, and reports:
 *
 *   - the Summary total (every call), per call type;
 *   - the Agents total (calls attributed to a real agent), per call type;
 *   - the GAP between them, broken down by WHY each call was skipped:
 *        service user   the agent is a queue / auto attendant / system-* user
 *        unknown agent  the agent extension is not in the directory at all
 *        no agent       the call carries no agent extension
 *   - the gap broken down by call type, so on-net calls can be seen in it.
 *
 * It is READ-ONLY: it never writes the cache, never fetches from the PBX and
 * never touches the database.
 *
 *   php tools/diag-agent-gap.php [limit-days]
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

/**
 * Build the user directory from the cached user files in CACHE_DIR.
 *
 * Reads every users-*.json (the same cache cachedUsers() writes) and merges
 * them into one directory keyed by extension, so the diagnostic can decide
 * whether an agent is a service user without a PBX call or a session.
 */
function diagDirectory(): array
{
    $directory = [];
    $files = glob(CACHE_DIR . '/users-*.json');
    if (!is_array($files)) {
        $files = [];
    }
    foreach ($files as $file) {
        $data = json_decode((string)file_get_contents($file), true);
        if (!is_array($data)) {
            continue;
        }
        foreach ($data as $person) {
            if (!is_array($person)) {
                continue;
            }
            $ext = trim((string)($person['user'] ?? ''));
            if ($ext === '') {
                continue;
            }
            $directory[$ext] = [
                'extension' => $ext,
                'serviceCode' => trim((string)($person['service-code'] ?? '')),
            ];
        }
    }
    return $directory;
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
                $days[] = ['day' => $day, 'records' => $loaded['records']];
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

$directory = diagDirectory();
$serviceExts = [];
foreach ($directory as $ext => $entry) {
    if (trim((string)($entry['serviceCode'] ?? '')) !== '') {
        $serviceExts[$ext] = trim((string)$entry['serviceCode']);
    }
}

fwrite(STDOUT, "Agents vs Summary total diagnostic\n");
fwrite(STDOUT, "================================\n");
fwrite(STDOUT, sprintf("CDR cache driver        : %s\n", cdrCacheDriver()));
fwrite(STDOUT, sprintf("Directory users loaded  : %d (%d service users)\n", count($directory), count($serviceExts)));
fwrite(STDOUT, "\n");

$days = diagCachedDays($limitDays);
fwrite(STDOUT, sprintf("Cached days scanned     : %d\n", count($days)));
fwrite(STDOUT, "\n");

/* Counters. */
$summary = [];        /* type => count (every call, like summary()) */
$agents = [];         /* type => count (calls attributed to a real agent) */
$gapReason = [];      /* reason => count */
$gapByType = [];      /* type => [service, unknown, noagent] */
$gapSamples = [];     /* capped samples */

foreach ($days as $day) {
    foreach ($day['records'] as $row) {
        if (!is_array($row)) {
            continue;
        }
        /* normalizeCdrs derives _agent/_type from the directory; replicate
         * the agent resolution agentPerformance() uses. */
        $row = normalizeCdrs([$row], $directory)[0];
        $type = callType($row);
        if (!isset($summary[$type])) {
            $summary[$type] = 0;
            $agents[$type] = 0;
            $gapByType[$type] = ['service' => 0, 'unknown' => 0, 'noagent' => 0];
        }
        $summary[$type]++;

        $agent = trim(callAgent($row));
        $skipReason = null;
        if ($agent === '') {
            $skipReason = 'noagent';
        } elseif (isset($serviceExts[$agent])) {
            $skipReason = 'service';
        } elseif (!isset($directory[$agent])) {
            $skipReason = 'unknown';
        }

        if ($skipReason === null) {
            /* Real agent: counted by agentPerformance(). */
            $agents[$type]++;
        } else {
            $gapReason[$skipReason] = ($gapReason[$skipReason] ?? 0) + 1;
            $gapByType[$type][$skipReason]++;
            if (count($gapSamples) < 8) {
                $gapSamples[] = [
                    'type' => $type,
                    'reason' => $skipReason,
                    'agent' => $agent === '' ? '(none)' : $agent,
                    'id' => (string)($row['id'] ?? $row['call-parent-cdr-id'] ?? ''),
                ];
            }
        }
    }
}

$summaryTotal = array_sum($summary);
$agentsTotal = array_sum($agents);
$gapTotal = $summaryTotal - $agentsTotal;

fwrite(STDOUT, sprintf("Summary total (all calls) : %d\n", $summaryTotal));
fwrite(STDOUT, sprintf("Agents total (real agents): %d\n", $agentsTotal));
fwrite(STDOUT, sprintf("GAP (counted by summary, skipped by agents): %d\n", $gapTotal));
fwrite(STDOUT, "\n");

fwrite(STDOUT, "Per call type (summary | agents | gap):\n");
ksort($summary);
foreach ($summary as $type => $sum) {
    $ag = $agents[$type] ?? 0;
    $gp = $sum - $ag;
    $flag = $gp > 0 ? '  <-- has gap' : '';
    fwrite(STDOUT, sprintf(
        "  %-9s summary %6d | agents %6d | gap %6d%s\n",
        $type, $sum, $ag, $gp, $flag
    ));
}
fwrite(STDOUT, "\n");

fwrite(STDOUT, "GAP broken down by why each call was skipped:\n");
if ($gapReason === []) {
    fwrite(STDOUT, "  (none — every call is attributed to a real agent)\n");
} else {
    $labels = [
        'service' => 'service user (queue/AA/system-*)',
        'unknown' => 'unknown agent (not in directory)',
        'noagent' => 'no agent on the call',
    ];
    ksort($gapReason);
    foreach ($gapReason as $reason => $count) {
        fwrite(STDOUT, sprintf("  %6d  %s\n", $count, $labels[$reason] ?? $reason));
    }
}
fwrite(STDOUT, "\n");

fwrite(STDOUT, "GAP broken down by call type and reason:\n");
if ($gapByType === []) {
    fwrite(STDOUT, "  (none)\n");
} else {
    ksort($gapByType);
    foreach ($gapByType as $type => $reasons) {
        $total = array_sum($reasons);
        if ($total === 0) {
            continue;
        }
        fwrite(STDOUT, sprintf("  [%s] total %d\n", $type, $total));
        if ($reasons['service'] > 0) {
            fwrite(STDOUT, sprintf("      service user : %d\n", $reasons['service']));
        }
        if ($reasons['unknown'] > 0) {
            fwrite(STDOUT, sprintf("      unknown agent: %d\n", $reasons['unknown']));
        }
        if ($reasons['noagent'] > 0) {
            fwrite(STDOUT, sprintf("      no agent     : %d\n", $reasons['noagent']));
        }
    }
}

if ($gapSamples !== []) {
    fwrite(STDOUT, "\nSamples of gap calls (type, reason, agent, id):\n");
    foreach ($gapSamples as $sample) {
        fwrite(STDOUT, sprintf(
            "  [%s] %s | agent=%s | id=%s\n",
            $sample['type'],
            $sample['reason'],
            $sample['agent'],
            $sample['id']
        ));
    }
}

fwrite(STDOUT, "\n");
if ($gapTotal === 0) {
    fwrite(STDOUT, "RESULT: the Agents total matches the Summary total. Every call is\n");
    fwrite(STDOUT, "attributed to a real agent, so the two should agree.\n");
} else {
    fwrite(STDOUT, "RESULT: " . $gapTotal . " call(s) are counted by the Summary but skipped by the\n");
    fwrite(STDOUT, "Agents table, because their agent is a service user, an unknown\n");
    fwrite(STDOUT, "extension, or absent. This is by design — the Agents table lists\n");
    fwrite(STDOUT, "real agents only. If you believe a type (e.g. onnet) should be\n");
    fwrite(STDOUT, "attributed to a real agent instead, the agent resolution in\n");
    fwrite(STDOUT, "includes/reporting/cdr_fields.php (normalizeCdrs / callAgent)\n");
    fwrite(STDOUT, "needs adjusting for that call shape.\n");
}
fwrite(STDOUT, "\n");

fflush(STDOUT);
exit(0);
