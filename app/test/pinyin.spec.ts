import {describe,it,expect,afterEach} from 'vitest';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';
import {PinyinLexicon,replacePinyin} from '../shared/pinyin';
import {InputSourceLease} from '../electron/inputSourceLease';
const fixture={wo:[{w:'我',f:10},{w:'窝',f:1}],wode:[{w:'我的',f:20}],xiangmu:[{w:'项目',f:30}],xm:[{w:'项目',f:30}],ceshi:[{w:'测试',f:2}]};
describe('bounded local pinyin lookup',()=>{
 const lexicon=new PinyinLexicon(fixture);
 it.each([['wo','我'],['wode','我的'],['WO DE','我的'],["wo'de",'我的'],['xm','项目'],['xiangm','项目']])('%s selects a local candidate', (q,word)=>expect(lexicon.lookup(q)[0]?.text).toBe(word));
 it('consumes a known phrase from a longer input without dropping its remaining pinyin',()=>{const c=lexicon.lookup('wodexiangmu')[0];expect(c).toEqual({text:'我的',consumed:4});const a=replacePinyin('前wodexiangmu后',1,12,c);expect(a.text).toBe('前我的xiangmu后');expect(a.text.slice(a.remainingStart,a.remainingEnd)).toBe('xiangmu');});
 it.each(['','1','<script>','a'.repeat(65),'😀'])('rejects invalid or oversized composition: %s',q=>expect(lexicon.lookup(q)).toEqual([]));
 it('bounds candidates and deduplicates words',()=>{const items=Array.from({length:100},(_,i)=>({w:'虚构'+i,f:100-i}));const l=new PinyinLexicon({a:[...items,...items]});expect(l.lookup('a')).toHaveLength(45);});
 it('keeps replacement localized to the composition and respects the caret',()=>{const a=replacePinyin('abwo deXY',2,7,{text:'我的',consumed:5});expect(a.text).toBe('ab我的XY');expect(a.caret).toBe(4);});
 it('retains the approved dictionary and both notices byte-for-byte',()=>{for(const [name,expected] of [['google_pinyin_dict_utf8_55320.ts','05222277786bb929d00cf2a4f25cd9120e872ae9'],['NOTICE','64aaa8dbd68e6917b35c02655ba2f8d763165368'],['LICENSE','369c609bf0e6225198e1c7d3edb23d6414a5c55e']]){const b=readFileSync('resources/pinyin/vendor/'+name);expect(createHash('sha1').update(Buffer.concat([Buffer.from('blob '+b.length+'\0'),b])).digest('hex')).toBe(expected);}});
 it('matches the pinned local dictionary manifest and common phrases without a model',()=>{const b=readFileSync('resources/pinyin/dictionary.json'),m=JSON.parse(readFileSync('resources/pinyin/manifest.json','utf8'));expect(b.length).toBe(m.bytes);expect(createHash('sha256').update(b).digest('hex')).toBe(m.sha256);const l=new PinyinLexicon(JSON.parse(b.toString()));for(const [q,word] of [['wode','我的'],['xiangmu','项目'],['ceshi','测试']])expect(l.lookup(q).slice(0,9).map(x=>x.text)).toContain(word);});
});
const dirs:string[]=[];const leases:InputSourceLease[]=[];
afterEach(async()=>{for(const lease of leases.splice(0))await lease.release();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const shellQuote=(s:string)=>"'"+s.replaceAll("'", "'\\''")+"'";
const ackLine=`printf '%s\\n' '{"kind":"released","restored":true}'\n`;
function fake(delay=0,fail=false){
 const d=mkdtempSync(join(tmpdir(),'pinyin-fiction-'));dirs.push(d);const file=join(d,'helper.sh'),log=join(d,'trace.txt');
 const body=`#!/bin/sh\nprintf 'start\\n' >> ${shellQuote(log)}\nsleep ${delay}\nprintf '%s\\n' '${fail?'bad protocol':'{"kind":"ready"}'}'\ncat >/dev/null\nsleep 0.06\nprintf 'released\\n' >> ${shellQuote(log)}\n${ackLine}`;
 writeFileSync(file,body,{mode:0o700});return {file,log};
}
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
describe('input-source focus lease with a fake native process',()=>{
 it('waits for ready and closes stdin to restore on release',async()=>{const {file,log}=fake(),l=new InputSourceLease(file,()=>{},undefined,10000);leases.push(l);await l.acquire('one');expect(l.active).toBe(true);await l.release('one');expect(l.active).toBe(false);expect(readFileSync(log,'utf8')).toContain('released');},15000);
 it('ignores a stale token and waits for the previous helper to finish before reacquiring',async()=>{const {file,log}=fake(),l=new InputSourceLease(file,()=>{},undefined,10000);leases.push(l);await l.acquire('old');const closing=l.release('old');const next=l.acquire('new');await Promise.all([closing,next]);await l.release('old');expect(l.active).toBe(true);expect(readFileSync(log,'utf8').trim().split('\n')).toEqual(['start','released','start']);},15000);
 it('cancels focus before readiness and never accepts a late ready',async()=>{const {file}=fake(0.1),l=new InputSourceLease(file,()=>{},undefined,10000);leases.push(l);const p=expect(l.acquire('old')).rejects.toThrow();await pause(10);await l.release('old');await p;expect(l.active).toBe(false);await l.acquire('new');expect(l.active).toBe(true);},15000);
 it('does not claim recovery when the helper exits without a release acknowledgement',async()=>{const {file}=fake();writeFileSync(file,readFileSync(file,'utf8').replace(ackLine,''),{mode:0o700});const l=new InputSourceLease(file,()=>{},undefined,10000);leases.push(l);await l.acquire('missing');await expect(l.release('missing')).rejects.toThrow('恢复未确认');},15000);
 it('reports restoration failure instead of claiming the old input source was restored',async()=>{const {file}=fake();writeFileSync(file,readFileSync(file,'utf8')+`printf '%s\\n' '{"kind":"released","restored":false}'\n`,{mode:0o700});const l=new InputSourceLease(file,()=>{},undefined,10000);leases.push(l);await l.acquire('restore');await expect(l.release('restore')).rejects.toThrow('恢复未确认');},15000);
 it('fails closed on an explicit startup deadline without waiting for a helper',async()=>{const {file}=fake(1),l=new InputSourceLease(file,()=>{},undefined,30);leases.push(l);await expect(l.acquire('timeout')).rejects.toThrow('切换超时');await l.release().catch(()=>{});expect(l.active).toBe(false);},15000);
 it('fails closed for malformed helper output',async()=>{const {file}=fake(0,true),lost:string[]=[];const l=new InputSourceLease(file,t=>lost.push(t),undefined,10000);leases.push(l);await expect(l.acquire('bad')).rejects.toThrow();await l.release();expect(lost).not.toContain('bad');expect(l.active).toBe(false);},15000);
});
