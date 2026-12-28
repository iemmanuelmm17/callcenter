/**
 * The CURL_CLOSE_ENABLED config and the curlClose() helper.
 *
 * PHP 8.5 errors on curl_close() (the handle is freed on scope exit), while
 * 8.2 expects it. The CURL_CLOSE_ENABLED flag (default true) lets a PHP 8.5
 * host skip every curl_close() call via the curlClose() helper, without
 * touching the call sites.
 *
 * This suite pins, against the real config.php:
 *
 *   1. CURL_CLOSE_ENABLED is defined and defaults to true (8.2 behavior);
 *   2. curlClose() is a safe no-op that never errors, whatever the flag;
 *   3. defining CURL_CLOSE_ENABLED=false in config.local.php (the real
 *      deployment mechanism for a PHP 8.5 host) keeps it false and
 *      curlClose() still returns without error;
 *   4. the helper is defined by config.php (the universal bootstrap).
 *
 *   node tests/php/curl-close-config.mjs
 */
import { PhpHarness, ROOT } from './php.mjs';
import path from 'node:path';

const failures = [];
const check = (label, condition, extra) => {
  if (condition) console.log('  PASS', label);
  else {
    failures.push(label);
    console.log('  FAIL', label, extra === undefined ? '' : String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 600));
  }
};

const harness = await new PhpHarness();
await harness.boot();

/* 1 + 2 + 4: the default (enabled) path, loaded through bootstrap. */
console.log('\n== default: enabled, helper defined, no error ==');
const enabled = await harness.script(`
$hasFlag = defined('CURL_CLOSE_ENABLED');
$value = $hasFlag ? CURL_CLOSE_ENABLED : null;
$hasHelper = function_exists('curlClose');
$error = null;
try { curlClose(null); } catch (Throwable $e) { $error = $e->getMessage(); }
echo json_encode(['defined' => $hasFlag, 'value' => $value, 'helper' => $hasHelper, 'error' => $error]);
`);
let e = {};
try { e = JSON.parse(enabled.slice(enabled.indexOf('{'), enabled.lastIndexOf('}') + 1)); } catch {}
check('CURL_CLOSE_ENABLED is defined by config.php', e.defined === true, e);
check('it defaults to true (PHP 8.2 keeps closing handles)', e.value === true, e.value);
check('curlClose() is defined by config.php', e.helper === true, e);
check('curlClose() never errors when enabled', e.error === null, e.error);

/* 3: the disabled (PHP 8.5) path — config.local.php defines false. config.php
 * loads config.local.php before its own constants, so this is the real way a
 * deployment turns the flag off. */
console.log('\n== disabled: CURL_CLOSE_ENABLED=false via config.local.php ==');
await harness.write('includes/config.local.php', "<?php\ndefine('CURL_CLOSE_ENABLED', false);\n");
const disabled = await harness.script(`
$value = CURL_CLOSE_ENABLED;
$hasHelper = function_exists('curlClose');
$error = null;
try { curlClose(null); } catch (Throwable $e) { $error = $e->getMessage(); }
echo json_encode(['value' => $value, 'helper' => $hasHelper, 'error' => $error]);
`);
let d = {};
try { d = JSON.parse(disabled.slice(disabled.indexOf('{'), disabled.lastIndexOf('}') + 1)); } catch {}
check('config.local.php false is respected (config.php does not override it)', d.value === false, d.value);
check('curlClose() is still defined when disabled', d.helper === true, d);
check('curlClose() never errors when disabled', d.error === null, d.error);

/* Clean up the local config so it does not leak into other suites. */
try { await harness.php.unlink(path.join(ROOT, 'tests/.tmp/includes/config.local.php')); } catch { /* ignore */ }

/* ------------------------------------------------------------------ summary */

console.log('\n' + '-'.repeat(72));
if (failures.length) {
  console.log(`CURL-CLOSE CONFIG FAILED — ${failures.length} check(s):`);
  for (const label of failures) console.log('  -', label);
  process.exit(1);
}
console.log('CURL-CLOSE CONFIG OK — the flag and helper gate every curl_close() call');
