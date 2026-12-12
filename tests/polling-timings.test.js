import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {dailyStart,savePollingTimings} from '../scripts/polling-timings.mjs';

test('daily timing boundary follows 4 a.m. Eastern across both clock changes',()=>{
 for(const [utc,expected] of [
  ['2026-03-08T07:59Z','2026-03-07T04:00:00-05:00'],
  ['2026-03-08T08:00Z','2026-03-08T04:00:00-04:00'],
  ['2026-11-01T08:59Z','2026-10-31T04:00:00-04:00'],
  ['2026-11-01T09:00Z','2026-11-01T04:00:00-05:00']
 ])assert.equal(dailyStart(new Date(utc)),expected);
});

test('reports actual attempts and timings without mixing past evidence or implying publication',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'pd-timing-'));
 const now=new Date('2026-12-12T11:00Z'),startedAt='2026-12-12T09:05:00.000Z';
 await mkdir(join(dir,'browser-bridge'));
 const base=join(dir,'browser-bridge/greenway-'+startedAt.replaceAll(':','-'));
 await writeFile(base+'-run.json',JSON.stringify({store:'greenway',trigger:'scheduled',route:'private'}));
 await writeFile(base+'-checkpoint.json',JSON.stringify({version:3,state:{startedAt},progress:{phase:'reports',timing:{elapsedMs:32}}}));
 await writeFile(join(dir,'seven-stars-publication.json'),JSON.stringify({checkedAt:'2026-12-11T10:00Z',files:{old:{}}}));
 await writeFile(join(dir,'hutchinson-kia-publication.json'),'{');
 const text=await readFile(await savePollingTimings(dir,now),'utf8');
 const report=JSON.parse(text);
 assert.equal(report.browser.length,1);
 assert.equal(report.browser[0].timing.elapsedMs,32);
 assert.equal(report.browser[0].complete,false);
 assert.equal(report.browser[0].trigger,'scheduled');
 assert.deepEqual(report.verification,[]);
 assert.deepEqual(report.unreadable,['hutchinson-kia-publication.json']);
 assert.ok(!text.includes('private'));
});
import {localSlot} from '../scripts/local-inventory-recovery.mjs';
test('morning checks and independent tasks use their own starts',()=>{
 for(const [hour,expected] of [[9,'04'],[11,'04'],[12,'07'],[17,'12']]){
  assert.equal(localSlot(new Date(Date.UTC(2026,11,12,hour,5))),'2026-12-12T'+expected+':00:00-05:00');
 }
});
