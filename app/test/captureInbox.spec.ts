import {afterEach,describe,it,expect} from 'vitest';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,chmodSync,symlinkSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CaptureInbox} from '../electron/captureInbox';
const roots:string[]=[];const id='11111111-1111-4111-8111-111111111111';
// Synthetic 1x1 PNG; never a real screenshot.
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
function setup(){const root=mkdtempSync(join(tmpdir(),'mc-capture-inbox-'));roots.push(root);return{root,inbox:new CaptureInbox(root)};}
function ticket(root:string,patch:Record<string,unknown>={}){const path=join(root,id+'.mccapture');writeFileSync(path,JSON.stringify({version:1,id,recipientPID:process.pid,source:'sck-window',createdAt:1000,png,...patch}),{mode:0o600});return path;}
afterEach(()=>{for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});});
describe('private one-shot screenshot handoff',()=>{
 it('consumes only one valid image and never replays it',()=>{const{root,inbox}=setup();const path=ticket(root);expect(inbox.next(1001)).toMatchObject({id,source:'sck-window'});expect(existsSync(path)).toBe(false);expect(inbox.next(1002)).toBeUndefined();});
 it.each([{recipientPID:process.pid+1},{recipientPID:undefined},{createdAt:-200000},{createdAt:9999999},{source:'untrusted'},{version:2},{id:'another'},{png:'AAAA'}])('rejects invalid/expired metadata or PNG %j',patch=>{const{root,inbox}=setup();ticket(root,patch);expect(inbox.next(1001)).toBeUndefined();expect(JSON.parse(readFileSync(join(root,id+'.receipt'),'utf8')).status).toBe('rejected');});
 it('rejects an old image after receiver restart instead of replaying it',()=>{const{root}=setup();ticket(root);expect(new CaptureInbox(root,process.pid+1).next(1001)).toBeUndefined();expect(new CaptureInbox(root,process.pid).next(1002)).toBeUndefined();});
 it('refuses symlink content and never deletes the destination',()=>{const{root,inbox}=setup();const outside=join(root,'keep.json');writeFileSync(outside,'PRIVATE_SENTINEL',{mode:0o600});symlinkSync(outside,join(root,id+'.mccapture'));expect(inbox.next(1001)).toBeUndefined();expect(readFileSync(outside,'utf8')).toBe('PRIVATE_SENTINEL');});
 it('refuses files readable by others',()=>{const{root,inbox}=setup();chmodSync(ticket(root),0o644);expect(inbox.next(1001)).toBeUndefined();});
 it('does not process ordinary files',()=>{const{root,inbox}=setup();writeFileSync(join(root,'ordinary.json'),'keep');expect(inbox.next(1001)).toBeUndefined();expect(readFileSync(join(root,'ordinary.json'),'utf8')).toBe('keep');});
 it('refuses an unsafe shared directory',()=>{const{root,inbox}=setup();chmodSync(root,0o755);expect(()=>inbox.next()).toThrow('目录');});
 it('delegates native capture only to a fresh ready companion',()=>{const{root,inbox}=setup();const file=join(root,'status.json');writeFileSync(file,JSON.stringify({version:1,nativeReady:true,at:1000}),{mode:0o600});expect(inbox.companionNativeReady(2000)).toBe(true);expect(inbox.companionNativeReady(5000)).toBe(false);writeFileSync(file,JSON.stringify({version:1,nativeReady:false,at:2000}));expect(inbox.companionNativeReady(2000)).toBe(false);});
 it('writes only a native toggle and receipts, no image in status',()=>{const{root,inbox}=setup();inbox.configure(false);expect(JSON.parse(readFileSync(join(root,'control.json'),'utf8'))).toEqual({version:1,nativeEnabled:false});inbox.receipt(id,'accepted');expect(JSON.parse(readFileSync(join(root,id+'.receipt'),'utf8')).status).toBe('accepted');});
});
