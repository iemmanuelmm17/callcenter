<?php
declare(strict_types=1);

/**
 * Template for includes/config.local.php — copy it to config.local.php on the
 * server (that filename is git-ignored, this one is committed).
 *
 * Everything here is optional: config.php defines a safe default for every
 * constant and only skips a definition when this file already made it, so you
 * can set one value without restating the others. Some constants also read
 * environment variables; the SMTP and monitor constants below do not.
 */

/* --- PBX endpoints ------------------------------------------------------- */
// define('PBX_SERVERS', [
//     'nms1' => 'https://nms1.example.com',
//     'nms2' => 'https://nms2.example.com',
// ]);

/* --- NS API credentials (used to refresh the OAuth token) ---------------- */
// define('PBX_CLIENT_ID', 'your-client-id');
// define('PBX_CLIENT_SECRET', 'your-client-secret');

/* --- SIP flow / cradle-to-grave API ------------------------------------- */
// Only needed if that PBX endpoint expects its own token; leave unset to keep
// sending the request without one.
// define('PBX_SIP_TOKEN', 'your-sip-token');

/* --- Recording playback hosts ------------------------------------------ */
/**
 * Recording URLs are only fetched from the hosts in PBX_SERVERS (and, unless
 * this list is set, any sub-domain of a PBX host such as nms1.example.com).
 * If the PBX hands out recording links on a CDN or object-storage host, list
 * those hosts here — exactly, comma separated. Setting this also disables the
 * sub-domain wildcard, so the list is then the complete set of allowed hosts.
 *
 * Downloads from these hosts never carry the PBX bearer token.
 */
// define('PBX_RECORDING_HOSTS', 'recordings.example-cdn.net,storage.example-cdn.net');

/* --- CDR cache backend -------------------------------------------------- */
/**
 * Day cache storage: 'auto' (SQLite when pdo_sqlite is available, else JSON
 * files), 'sqlite' or 'json'. See tools/cdr-cache.php for the migration.
 */
// define('CDR_CACHE_DRIVER', 'sqlite');
// define('CDR_STORE_FILE', '/var/lib/callscope/cdrs.sqlite');

/* --- Other tunables (defaults shown) ------------------------------------ */
/* DEFAULT_TIMEZONE is the FALLBACK only: each tenant's reporting clock is the
 * `timezone` row in Settings -> Service desk, which is what decides day
 * boundaries, hour buckets, the business-hours match and the day-cache key.
 * See includes/timezone.php and README, "Dates, days and the time zone". */
// define('DEFAULT_TIMEZONE', 'US/Eastern');
// define('SESSION_IDLE_SECONDS', 1800);
// define('HISTORICAL_CDR_START_DATE', '2021-01-01');

/* --- cURL handle cleanup (PHP 8.5) ------------------------------------- */
/**
 * Close cURL handles explicitly after use. Default true (PHP 8.2 and earlier
 * expect it). PHP 8.5 frees the handle on scope exit and errors if you call
 * curl_close(), so set this false on a PHP 8.5 host. May also be set with the
 * CURL_CLOSE_ENABLED=0 environment variable.
 */
// define('CURL_CLOSE_ENABLED', false);

/* --- Topics and summaries ----------------------------------------------- */
/* The PBX's prefilled-transcription-api, when present and valid, supplies its
 * own month. Otherwise convert the CDR start instant to this IANA timezone.
 * Leave unset until the PBX month basis has been confirmed; the manager can
 * enter a YYYYMM override on the report instead. Offset-less CDR timestamps
 * are interpreted in the desk timezone before conversion. */
// define('INTELLIGENCE_MONTH_TIMEZONE', 'America/New_York');
/* Optional CDR field for the transcription call ID if no validated prefilled
 * link or call-id field is present. Confirm the field with your PBX vendor. */
// define('INTELLIGENCE_CALL_ID_FIELD', 'call-orig-call-id');
/* Only needed when CDRs have no recorded source server (for example, old
 * imported JSONL). Set to a key in PBX_SERVERS after confirming the source. */
// define('INTELLIGENCE_PBX_SERVER', 'nms1');

/* Authenticated SMTP with mandatory STARTTLS and certificate verification.
 * Store these only on the server, never in the repository. */
// define('INTELLIGENCE_SMTP_HOST', 'smtp.example.com');
// define('INTELLIGENCE_SMTP_PORT', 587);
// define('INTELLIGENCE_SMTP_USERNAME', 'user@example.com');
// define('INTELLIGENCE_SMTP_PASSWORD', 'set-on-server');
// define('INTELLIGENCE_SMTP_FROM', 'callscope@example.com');
/* Optional overall SMTP timeout in seconds (integer 1–300, default 30).
 * cURL connection phase is limited to 10 seconds or this value, whichever is less. */
// define('INTELLIGENCE_SMTP_TIMEOUT', 60);

/* Scheduled automatic alerts (global configuration, server-only).
 * The key needs permission to read CDRs, transcriptions and recordings for every enabled
 * domain. Never commit credentials. Office managers enable each domain in the
 * Keyword Watch panel, where each domain also saves its alert recipients.
 * Install the task described in README.md. */
// define('INTELLIGENCE_MONITOR_API_KEY', 'set-on-server');

/* First (most recent) CDR discovery window, shared by enabled domains.
 * Whole minutes from 1 to 1440; default 10. The worker also scans a 24-hour
 * overlap and catches up older missed windows in bounded batches. */
// define('INTELLIGENCE_CDR_LOOKBACK_MINUTES', 10);
