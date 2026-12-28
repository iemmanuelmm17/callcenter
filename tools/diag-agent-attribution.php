<?php
declare(strict_types=1);

/**
 * Read-only diagnostic: why an extension's call count differs between the
 * Agents screen and Call history.
 *
 * A specific extension (e.g. a doorbell extension) can show far fewer calls
 * on the Agents screen than Call history reports for the same extension. The
 * cause is that the two screens resolve the call's agent differently:
 *
 *   - agentPerformance() (the Agents table) attributes a call by
 *     callAgent(), which normalizeCdrs() picks from call-term-user /
 *     call-orig-user / call-through-user with term-user winning.
 *   - call_history.php's agent filter matches callAgent() OR the agent's
 *     name OR call-through-user. So a call whose call-through-user is the
 *     extension matches in Call history even when callAgent() resolves to
 *     a different (often service) extension.
 *
 * For a doorbell call that rings through x500 but whose term-user is a
 * service extension (queue / auto attendant), callAgent() returns the
 * service user, so the call never appears under x500 on the Agents screen —
 * even though Call history (matching call-through-user) counts it.
 *
 * This tool takes one extension and reports, over the cached CDRs:
 *
 *   - the directory entry for the extension (name, service code, dept, site);
 *   - how many calls have the extension as callAgent() (the Agents count);
 *   - how many calls have the extension as call-through-user (the Call
 *     history count, via its agent filter);
 *   - how many have it as call-term-user / call-orig-user;
 *   - for calls where call-through-user is the extension BUT callAgent() is
 *     something else, the agent callAgent() resolves to — broken down by
 *     type, so the misattribution is visible;
 *   - sample raw records of those misattributed calls.
 *
 * It is READ-ONLY: it never writes the cache, never fetches from the PBX and
 * never touches the database.
 *
 *   php tools/diag-agent-attribution.php <extension> [limit-days]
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

$argvList = $_SERVER['argv'] ?? [];
$rawArgs = array_slice($argvList, 1);
if (empty($rawArgs[0])) {
    fwrite(STDERR, "usage: php tools/diag-agent-attribution.php <extension> [limit-days]\n");
    exit(2);
}
$extension = trim((string)$rawArgs[0]);
$limitDays = isset($rawArgs[1]) && is_numeric($rawArgs[1]) ? max(1, (int)$rawArgs[1]) : 400;

/** Build the user directory from the cached user files in CACHE_DIR. */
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
                'name' => trim((string)($person['name-first-name'] ?? '') . ' ' . (string)($person['name-last-name'] ?? '')),
                'serviceCode' => trim((string)($person['service-code'] ?? '')),
                'department' => trim((string)($person['department'] ?? '')),
                'site' => trim((string)($person['site'] ?? '')),
            ];
        }
    }
    return $directory;
}

/** Enumerate cached days and records, driver-agnostic. */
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

$directory = diagDirectory();
$entry = $directory[$extension] ?? null;

fwrite(STDOUT, "Agent attribution diagnostic for extension " . $extension . "\n");
fwrite(STDOUT, "=========================================================\n");
fwrite(STDOUT, sprintf("CDR cache driver        : %s\n", cdrCacheDriver()));
if ($entry !== null) {
    fwrite(STDOUT, sprintf(
        "Directory entry         : %s | service-code=%s | dept=%s | site=%s\n",
        $entry['name'] !== '' ? $entry['name'] : '(no name)',
        $entry['serviceCode'] !== '' ? $entry['serviceCode'] : '(none)',
        $entry['department'] !== '' ? $entry['department'] : '(none)',
        $entry['site'] !== '' ? $entry['site'] : '(none)'
    ));
} else {
    fwrite(STDOUT, "Directory entry         : NOT FOUND in cached user files\n");
}
fwrite(STDOUT, "\n");

$days = diagCachedDays($limitDays);
fwrite(STDOUT, sprintf("Cached days scanned     : %d\n\n", count($days)));

/* Counters. */
$asAgent = 0;          /* callAgent() === extension (the Agents count) */
$asThrough = 0;        /* call-through-user === extension (call_history match) */
$asTerm = 0;           /* call-term-user === extension */
$asOrigin = 0;         /* call-orig-user === extension */
$inAnyField = 0;       /* extension appears in any user field */

/* Calls where through=extension but callAgent() is something else. */
$misattributed = [];   /* type => [agent => count] */
$misSamples = [];

/* Calls where the extension is the ORIGIN: what term does each resolve to,
 * and would crediting the origin recover them or steal them from a real agent? */
$originBreakdown = []; /* type => [termLabel => count] */
$originSamples = [];
$originServiceSkipped = 0;  /* origin=ext, term is a service user (currently skipped) */
$originRealAgent = 0;       /* origin=ext, term is a real agent (currently credited to term) */
$originExternal = 0;        /* origin=ext, term is external (currently credited to origin via fallback) */

foreach ($days as $day) {
    foreach ($day['records'] as $row) {
        if (!is_array($row)) {
            continue;
        }
        $row = normalizeCdrs([$row], $directory)[0];

        $term = trim((string)($row['call-term-user'] ?? ''));
        $origin = trim((string)($row['call-orig-user'] ?? ''));
        $through = trim((string)($row['call-through-user'] ?? ''));
        $agent = trim(callAgent($row));
        $type = callType($row);

        $hits = 0;
        if ($term === $extension) { $hits++; $asTerm++; }
        if ($origin === $extension) { $hits++; $asOrigin++; }
        if ($through === $extension) { $hits++; $asThrough++; }
        if ($agent === $extension) { $hits++; $asAgent++; }
        if ($hits > 0) { $inAnyField++; }

        /* through = extension but agent is a different extension. */
        if ($through === $extension && $agent !== $extension && $agent !== '') {
            if (!isset($misattributed[$type][$agent])) {
                $misattributed[$type][$agent] = 0;
            }
            $misattributed[$type][$agent]++;
            if (count($misSamples) < 8) {
                $misSamples[] = [
                    'type' => $type,
                    'agent' => $agent,
                    'id' => (string)($row['id'] ?? $row['call-parent-cdr-id'] ?? ''),
                    'term' => $term,
                    'origin' => $origin,
                    'through' => $through,
                ];
            }
        }

        /* origin = extension: classify by what the term resolves to, so we can
         * see whether crediting the origin recovers skipped calls (service
         * term) or would steal them from a real agent (real term). */
        if ($origin === $extension) {
            $termLabel = $term !== ''
                ? (($directory[$term]['serviceCode'] ?? '') !== '' ? "service:$term" : "real:$term")
                : '(empty)';
            if (!isset($originBreakdown[$type][$termLabel])) {
                $originBreakdown[$type][$termLabel] = 0;
            }
            $originBreakdown[$type][$termLabel]++;
            if (($directory[$term]['serviceCode'] ?? '') !== '') {
                $originServiceSkipped++;
            } elseif ($term !== '' && isset($directory[$term])) {
                $originRealAgent++;
            } else {
                $originExternal++;
            }
            if (count($originSamples) < 8) {
                $originSamples[] = [
                    'type' => $type,
                    'id' => (string)($row['id'] ?? $row['call-parent-cdr-id'] ?? ''),
                    'origin' => $origin,
                    'term' => $term,
                    'through' => $through,
                    'agent' => $agent,
                ];
            }
        }
    }
}

fwrite(STDOUT, "How the extension appears across cached calls:\n");
fwrite(STDOUT, sprintf("  as callAgent() (call-term/orig/through, term wins) : %d  <-- AGENTS COUNT\n", $asAgent));
fwrite(STDOUT, sprintf("  as call-through-user                               : %d  <-- CALL HISTORY MATCH\n", $asThrough));
fwrite(STDOUT, sprintf("  as call-term-user                                  : %d\n", $asTerm));
fwrite(STDOUT, sprintf("  as call-orig-user                                  : %d\n", $asOrigin));
fwrite(STDOUT, sprintf("  in any user field                                  : %d\n", $inAnyField));
fwrite(STDOUT, "\n");

fwrite(STDOUT, "Calls where call-through-user IS " . $extension . " but callAgent() is a\n");
fwrite(STDOUT, "DIFFERENT extension (the calls Call history counts but Agents does not):\n");
if ($misattributed === []) {
    fwrite(STDOUT, "  (none)\n");
} else {
    $misTotal = 0;
    ksort($misattributed);
    foreach ($misattributed as $type => $agents) {
        $typeTotal = array_sum($agents);
        $misTotal += $typeTotal;
        fwrite(STDOUT, sprintf("  [%s] total %d\n", $type, $typeTotal));
        arsort($agents);
        foreach ($agents as $agent => $count) {
            $agentLabel = $directory[$agent]['name'] ?? '';
            $svc = ($directory[$agent]['serviceCode'] ?? '') !== '' ? ' [service user]' : '';
            fwrite(STDOUT, sprintf("      -> agent %s %s : %d\n", $agent, $agentLabel !== '' ? "($agentLabel)" : '', $count, $svc));
        }
    }
    fwrite(STDOUT, sprintf("\n  Total misattributed (through=%s, agent≠%s): %d\n", $extension, $extension, $misTotal));
}
fwrite(STDOUT, "\n");

if ($misSamples !== []) {
    fwrite(STDOUT, "Samples of misattributed calls:\n");
    foreach ($misSamples as $sample) {
        fwrite(STDOUT, sprintf(
            "  [%s] agent=%s | id=%s | term=%s orig=%s through=%s\n",
            $sample['type'],
            $sample['agent'],
            $sample['id'],
            $sample['term'] !== '' ? $sample['term'] : '(none)',
            $sample['origin'] !== '' ? $sample['origin'] : '(none)',
            $sample['through']
        ));
    }
}

fwrite(STDOUT, "\n");
fwrite(STDOUT, "Calls where the extension IS the ORIGIN (call-orig-user=" . $extension . "),\n");
fwrite(STDOUT, "grouped by what the TERMINATION resolves to:\n");
if ($originBreakdown === []) {
    fwrite(STDOUT, "  (none)\n");
} else {
    fwrite(STDOUT, sprintf(
        "  service term (call skipped by agentPerformance): %d\n",
        $originServiceSkipped
    ));
    fwrite(STDOUT, sprintf(
        "  real agent term (credited to the term, not to %s): %d\n",
        $extension,
        $originRealAgent
    ));
    fwrite(STDOUT, sprintf("  external/empty term (credited to origin via fallback): %d\n", $originExternal));
    fwrite(STDOUT, "\n  by call type / term:\n");
    ksort($originBreakdown);
    foreach ($originBreakdown as $type => $terms) {
        fwrite(STDOUT, sprintf("    [%s]\n", $type));
        arsort($terms);
        foreach ($terms as $termLabel => $count) {
            fwrite(STDOUT, sprintf("      %s : %d\n", $termLabel, $count));
        }
    }
}
fwrite(STDOUT, "\n");

if ($originSamples !== []) {
    fwrite(STDOUT, sprintf("Samples of origin=%s calls:\n", $extension));
    foreach ($originSamples as $sample) {
        fwrite(STDOUT, sprintf(
            "  [%s] orig=%s term=%s through=%s agent=%s | id=%s\n",
            $sample['type'],
            $sample['origin'],
            $sample['term'] !== '' ? $sample['term'] : '(none)',
            $sample['through'] !== '' ? $sample['through'] : '(none)',
            $sample['agent'] !== '' ? $sample['agent'] : '(none)',
            $sample['id']
        ));
    }
}

fwrite(STDOUT, "\n");
if ($asOrigin > $asAgent) {
    fwrite(STDOUT, "RESULT: " . $asOrigin . " calls have " . $extension . " as call-orig-user (the\n");
    fwrite(STDOUT, "doorbell originates the call), but only " . $asAgent . " are attributed to it by\n");
    fwrite(STDOUT, "callAgent(). callAgent() prefers call-term-user (the destination), so\n");
    fwrite(STDOUT, "origin-initiated calls get credited to the TERMINATION, not to " . $extension . ".\n");
    fwrite(STDOUT, sprintf("The %d-call gap is origin=%s calls whose term is a\n", $asOrigin - $asAgent, $extension));
    if ($originServiceSkipped > 0) {
        fwrite(STDOUT, "service/system user (" . $originServiceSkipped . " of them, currently SKIPPED)\n");
    }
    if ($originRealAgent > 0) {
        fwrite(STDOUT, "real agent (" . $originRealAgent . " of them, currently credited to the term)\n");
    }
    fwrite(STDOUT, "Crediting the ORIGIN for onnet/outbound calls would align the Agents\n");
    fwrite(STDOUT, "count with Call history for this extension.\n");
} elseif ($asThrough > $asAgent) {
    fwrite(STDOUT, "RESULT: " . $asThrough . " calls have " . $extension . " as call-through-user but only\n");
    fwrite(STDOUT, $asAgent . " are attributed to it by callAgent(). Call history matches on\n");
    fwrite(STDOUT, "call-through-user, so it counts all " . $asThrough . "; the Agents screen uses\n");
    fwrite(STDOUT, "callAgent() only, so it counts " . $asAgent . ". The " . ($asThrough - $asAgent) . "-call gap is calls whose\n");
    fwrite(STDOUT, "term-user is a service/other extension while through-user is " . $extension . ".\n");
} else {
    fwrite(STDOUT, "RESULT: the Agents count (" . $asAgent . ") is not lower than the call-through-user\n");
    fwrite(STDOUT, "count (" . $asThrough . ") or the origin count (" . $asOrigin . "). The discrepancy\n");
    fwrite(STDOUT, "has another cause — check the date filter, the department/site scope, or\n");
    fwrite(STDOUT, "whether the extension is a service user being excluded from agentPerformance().\n");
}
fwrite(STDOUT, "\n");

fflush(STDOUT);
exit(0);
