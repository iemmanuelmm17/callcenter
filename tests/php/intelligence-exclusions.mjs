import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PhpHarness, ROOT, USERS } from './php.mjs';
const h = await new PhpHarness(); await h.boot();
await h.write('includes/config.local.php', `<?php
 define('PBX_SERVERS',['nms1'=>'https://pbx.example']); define('INTELLIGENCE_MONITOR_API_KEY','key');
 define('INTELLIGENCE_SMTP_HOST','smtp.example'); define('INTELLIGENCE_SMTP_PORT',587);
 define('INTELLIGENCE_SMTP_USERNAME','user'); define('INTELLIGENCE_SMTP_PASSWORD','password'); define('INTELLIGENCE_SMTP_FROM','sender@example.com');
`);
const bootstrap=await h.readInterpreterFile('includes/bootstrap.php');
await h.write('includes/bootstrap.php', bootstrap + `
foreach (['CURLOPT_USERNAME','CURLOPT_PASSWORD','CURLOPT_USE_SSL','CURLOPT_SSL_VERIFYPEER','CURLOPT_SSL_VERIFYHOST','CURLOPT_MAIL_FROM','CURLOPT_MAIL_RCPT','CURLOPT_UPLOAD','CURLOPT_INFILE','CURLOPT_INFILESIZE','CURLOPT_TIMEOUT','CURLOPT_CONNECTTIMEOUT','CURLUSESSL_ALL'] as $i => $n) if (!defined($n)) define($n, $i+100);
function curl_init($url) { return new stdClass(); } function curl_setopt_array($c,$o) { return true; }
function curl_exec($c) { file_put_contents(TEST_TMP.'/smtp-count','1',FILE_APPEND); return true; }
function curl_errno($c) { return 0; } function curl_close($c) {}
`);
await h.write('tools/intelligence-monitor.php',readFileSync(path.join(ROOT,'tools/intelligence-monitor.php'),'utf8'));
const req=(action,data={},user=USERS.office_manager)=>h.request('intelligence.php',{user,body:{action,...data}});
const requires=`require_once TEST_TMP . '/includes/reporting.php'; require_once TEST_TMP . '/includes/intelligence.php'; require_once TEST_TMP . '/includes/intelligence-monitor.php'; require_once TEST_TMP . '/includes/intelligence-queue.php';`;
const script=s=>h.script(`${requires} ${s}`); const run=()=>h.script(`require TEST_TMP . '/tools/intelligence-monitor.php';`);
for (const role of ['supervisor','agent','basic_user']) assert.equal((await req('monitor_exclusions',{extensions:'101'},USERS[role])).status,403);
assert.equal((await h.request('intelligence.php',{body:{action:'monitor_exclusions',extensions:'101'}})).status,401);
assert.deepEqual((await req('monitor_status')).body.excludedExtensions,[]);
let r=await req('monitor_exclusions',{extensions:'101; ab_1\n007, AB_1'});
assert.equal(r.status,200); assert.deepEqual(r.body.excludedExtensions,['101','AB_1','007']);
for (const invalid of ['one@domain','101 102','x/y','x<script>',42,'a'.repeat(65), Array.from({length:1001},(_,i)=>String(i)).join(';')]) assert.equal((await req('monitor_exclusions',{extensions:invalid})).status,422);
assert.deepEqual((await req('monitor_status')).body.excludedExtensions,['101','AB_1','007']);
assert.deepEqual((await req('monitor_status',{}, {...USERS.office_manager,domain:'other.example'})).body.excludedExtensions,[]);
const matching=JSON.parse(await script(`$s=monitorState('test.example'); $calls=[
 ['call-orig-user'=>'101'], ['call-term-user'=>'101'], ['call-orig-to-user'=>'101'], ['call-orig-from-user'=>'101'], ['call-orig-request-user'=>'101'],
 ['call-orig-caller-id'=>'101'], ['call-term-caller-id'=>'101'], ['call-orig-user'=>'sip:AB_1@test.example'], ['call-term-user'=>'007'],
 ['call-term-user'=>'100'], ['call-term-user'=>'0007'], ['call-orig-user'=>'sip:101@external.example'], ['call-term-user'=>'1012'] ];
echo json_encode(array_map(fn($c)=>monitorCallExcluded('test.example',$c,$s),$calls));`));
assert.deepEqual(matching,[true,true,true,true,true,true,true,true,true,false,false,false,false]);
await h.seedPbx('filterCdrWindows',true);
await h.seedPbx('transcription',{'call-intelligence-job-id':'123','call-intelligence-processing-status':'finished','call-intelligence-summary-status':'success','call-intelligence-summary':'urgent help','call-intelligence-topics-top':['urgent'],'call-intelligence-segments':[]});
await script(`intelligenceSaveWatches('test.example',['urgent']); monitorSaveRecipients('test.example','a@example.com'); monitorSetEnabled('test.example',true); monitorUpdate('test.example',function($s){$s['since']=time()-10000; $s['discoveryCursor']=time()-86400; return $s;});`);
const now=Math.floor(Date.now()/1000), start=now-1200, stamp=x=>new Date(x*1000).toISOString();
const call=(id,t,fields)=>({id,domain:'test.example',_server:'nms1','call-start-datetime':stamp(t),'call-disconnect-datetime':stamp(t+60),'call-intelligence-job-id':'123','prefilled-transcription-api':`/ns-api/v2/domains/test.example/transcriptions?id=123&date=202611&callid=${id}`,...fields});
const inbound=call('inbound',start,{'call-direction':1,'call-orig-from-user':'18005550100','call-orig-to-user':'18005550200','call-term-user':'101'});
const outbound=call('outbound',start+5,{'call-direction':0,'call-orig-user':'101','call-orig-to-user':'18005550100'});
const original=call('original',start+10,{'call-direction':1,'call-orig-from-user':'18005550100','call-orig-to-user':'101','call-term-user':'999'});
const internal=call('internal',start+12,{'call-orig-user':'999','call-term-user':'101'});
// Missing originating identifiers are allowed when the available fields do not match.
const allowed=call('allowed',start+15,{'call-direction':1,'call-term-user':'999'});
await h.seedPbx('fetchCdrs',[inbound,outbound,original,internal,allowed]); await h.seedPbx('users',[]);
await run();
assert.equal((await h.readInterpreterFile('smtp-count')).length,1,'only the nonexcluded call is emailed');
let states=JSON.parse(await script(`echo json_encode(array_map(fn($id)=>monitorReadFile(monitorQueueDoneFile('test.example',$id)),['inbound','outbound','original','internal','allowed']));`));
assert.deepEqual(states.map(x=>x.status),['excluded','excluded','excluded','excluded','done']);
assert((await req('monitor_status')).body.lastRun.counts.excluded>0);
// A later exclusion observation does not rewrite an already processed call.
await req('monitor_exclusions',{extensions:'999'});
await run();
assert.equal(JSON.parse(await script(`echo json_encode(monitorReadFile(monitorQueueDoneFile('test.example','allowed')));`)).status,'done');
// Removing the list does not replay skipped calls. New calls can send.
await req('monitor_exclusions',{extensions:''}); await run(); assert.equal((await h.readInterpreterFile('smtp-count')).length,1);
const newCall=call('new-after-remove',start+30,{'call-direction':0,'call-orig-user':'101','call-orig-to-user':'18005550100'});
await h.seedPbx('fetchCdrs',[inbound,outbound,original,internal,allowed,newCall]); await run(); assert.equal((await h.readInterpreterFile('smtp-count')).length,2);
// Previously recorded skips cannot be requeued through a separate review after removal.
const oldReview=JSON.parse(await script(`$c=json_decode(${JSON.stringify(JSON.stringify(inbound))},true); monitorReviewCdr('test.example',$c,'earlier review'); $r=monitorReviews('test.example'); echo json_encode(array_values(array_filter($r['items'],fn($x)=>$x['cdrId']==='inbound'))[0]['id']);`));
r=await req('monitor_reviewed',{id:oldReview}); assert.equal(r.status,422); assert.match(r.body.error,/skipped for an excluded extension/);
// A reviewed retry that becomes excluded is stopped and remains skipped after removal.
const retry=call('retry-excluded',start+45,{'call-direction':0,'call-orig-user':'101','call-orig-to-user':'18005550100'});
const retryId=JSON.parse(await script(`$c=json_decode(${JSON.stringify(JSON.stringify(retry))},true); monitorReviewCdr('test.example',$c,'retry'); $r=monitorReviews('test.example'); echo json_encode(array_values(array_filter($r['items'],fn($x)=>$x['cdrId']==='retry-excluded'))[0]['id']);`));
assert.equal((await req('monitor_reviewed',{id:retryId})).status,200); await req('monitor_exclusions',{extensions:'101'}); await h.seedPbx('fetchCdrs',[retry]); await run();
let retryState=JSON.parse(await script(`echo json_encode(monitorReadFile(monitorDirectory().'/${retryId}.json'));`)); assert.equal(retryState.status,'excluded');
assert.equal((await h.readInterpreterFile('smtp-count')).length,2);
await req('monitor_exclusions',{extensions:''}); await run(); assert.equal((await h.readInterpreterFile('smtp-count')).length,2);
// Domain setting changes while PBX lookup is in progress are rechecked before SMTP.
const switchCall=call('switch',start+50,{'call-direction':0,'call-orig-user':'101','call-orig-to-user':'18005550100'});
const pbxStub=await h.readInterpreterFile('includes/PbxClient.php');
await h.write('includes/PbxClient.php', pbxStub.replace("return (array)$this->canned('transcription', []);", "if (is_file(TEST_TMP.'/switch-exclusions')) { monitorSaveExcludedExtensions($domain,'101'); unlink(TEST_TMP.'/switch-exclusions'); } return (array)$this->canned('transcription', []);"));
await h.write('switch-exclusions','1');
const switchResult=JSON.parse(await script(`$c=json_decode(${JSON.stringify(JSON.stringify(switchCall))},true); $s=monitorState('test.example'); $counts=['pending'=>0,'review'=>0,'checked'=>0,'sent'=>0]; monitorProcessCall(new PbxClient('key'),'test.example',$c,$s,$counts); echo json_encode($counts);`));
assert.equal(switchResult.excluded,1); assert.equal((await h.readInterpreterFile('smtp-count')).length,2);
// Manual report email remains permitted with an exclusion configured.
const emailToken=JSON.parse(await h.script(`session_id('test-session-123'); ${requires} $call=json_decode(${JSON.stringify(JSON.stringify(inbound))},true); $reason=null; $ref=intelligenceReference($call,'test.example','',$reason); $party=intelligencePartyDetails($call); $party['cdrId']=$call['id']; echo json_encode(intelligenceEmailReference($ref,$ref['callid'],$ref['displayField'],$call['call-start-datetime'],[],'','test.example',$party));`));
const manual=await req('send',{references:[emailToken],recipients:['a@example.com']});
assert.equal(manual.status,200,JSON.stringify(manual)); assert.equal((await h.readInterpreterFile('smtp-count')).length,3,'manual send is not blocked');
// Invalid persisted settings fail closed rather than allowing an automatic email.
await script(`monitorUpdate('test.example',function($s){$s['excludedExtensions']=null; return $s;});`);
assert.equal((await req('monitor_status')).body.exclusionsValid,false,'null persisted lists fail closed');
await script(`monitorUpdate('test.example',function($s){$s['excludedExtensions']=['bad@domain']; return $s;});`);
assert.equal((await req('monitor_status')).body.exclusionsValid,false);
const invalid=await script(`$c=json_decode(${JSON.stringify(JSON.stringify(call('invalid',start+55,{'call-orig-user':'101'})))},true); $s=monitorState('test.example'); $counts=['pending'=>0,'review'=>0,'checked'=>0,'sent'=>0]; try { monitorProcessCall(new PbxClient('key'),'test.example',$c,$s,$counts); echo 'unexpected'; } catch (RuntimeException $e) { echo $e->getMessage(); }`);
assert.match(invalid,/Invalid automatic alert extension exclusions/); assert.equal((await h.readInterpreterFile('smtp-count')).length,3);
console.log('AUTOMATIC ALERT EXCLUSIONS OK — tenant, matching, durable skip, retries, races, manual mail and invalid settings');
process.exit(0);
