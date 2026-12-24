import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,readFileSync,existsSync,rmSync,mkdirSync,writeFileSync,chmodSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {deriveServiceHealth} from '../shared/healthState';
import {defaultSettings,SettingsStore,plainCipher,selectSettingsCipher} from '../electron/settings';
import {ScreenshotVault,pngDataUrl} from '../electron/macScreenshot';
import {ShortcutBindings,shouldHideWindow} from '../electron/macVisibility';
import {dualScreenshot} from '../electron/llm/dualScreenshot';
import {codexChat,cancelAllCodex,cleanupAbandonedCodexImages} from '../electron/llm/codex';
import {chatStream,type ChatMessage} from '../electron/llm/adapter';
const image='data:image/png;base64,'+readFileSync('resources/test-image.png').toString('base64');
const dirs:string[]=[];
afterEach(()=>{vi.unstubAllGlobals();cancelAllCodex();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const config={baseUrl:'https://api.deepseek.com/v1',model:'deepseek-flash',apiKey:'synthetic-only',codexHome:'/unused-test'};
describe('screenshot boundaries',()=>{
  it('opens the Mac UI without probing or weakening system Keychain storage',()=>{
    const secure={secure:true,available:vi.fn(()=>{throw new Error('Keychain prompt');}),encrypt:vi.fn(),decrypt:vi.fn()};
    expect(selectSettingsCipher('darwin',secure,plainCipher)).toBe(secure);expect(secure.available).not.toHaveBeenCalled();expect(secure.encrypt).not.toHaveBeenCalled();expect(secure.decrypt).not.toHaveBeenCalled();
    expect(selectSettingsCipher('win32',{...secure,available:()=>false},plainCipher)).toBe(plainCipher);
  });

  it('cleans only owned, marked, private, abandoned screenshot directories',()=>{
    const base=mkdtempSync(join(tmpdir(),'meeting-tests-clean-'));dirs.push(base);
    for(const [pid,marker,privateMode] of [[111,true,true],[222,true,true],[333,false,true],[444,true,false]] as const){
      const path=join(base,`MeetingCopilot-port-Codex-${pid}-Abc123`);mkdirSync(path,{mode:privateMode?0o700:0o755});chmodSync(path,privateMode?0o700:0o755);
      if(marker)writeFileSync(join(path,'owner.json'),JSON.stringify({application:'MeetingCopilotMac',pid}),{mode:0o600});
      writeFileSync(join(path,'screenshot.png'),'synthetic disposable image');
    }
    expect(cleanupAbandonedCodexImages(base,pid=>pid===222)).toBe(1);
    expect(existsSync(join(base,'MeetingCopilot-port-Codex-111-Abc123'))).toBe(false);
    for(const pid of [222,333,444])expect(existsSync(join(base,`MeetingCopilot-port-Codex-${pid}-Abc123`))).toBe(true);
  });

  it('never accepts an old, reused, disabled or expired capture',()=>{
    const vault=new ScreenshotVault();expect(()=>vault.take('old')).toThrow();const id=vault.put(image,0);expect(vault.take(id,1)).toBe(image);expect(()=>vault.take(id,2)).toThrow();
    const expired=vault.put(image,0);expect(()=>vault.take(expired,30001)).toThrow();const disabled=vault.put(image);vault.clear();expect(()=>vault.take(disabled)).toThrow();
  });
  it.each(['https://example.com/image.png','data:image/png;base64,AAAA','data:image/jpeg;base64,AAAA'])('rejects unsupported or malformed %s',value=>expect(()=>pngDataUrl(value)).toThrow());
  it('bounds compressed input and decoded dimensions',()=>{
    const bytes=Buffer.from(image.split(',')[1],'base64');bytes.writeUInt32BE(40000001,16);expect(()=>pngDataUrl('data:image/png;base64,'+bytes.toString('base64'))).toThrow('尺寸');
    expect(()=>pngDataUrl('data:image/png;base64,'+'A'.repeat(12*1024*1024*4/3+200))).toThrow();
  });
});
describe('dual image transport',()=>{
  it('keeps a missing DeepSeek key from disabling an explicitly enabled Codex text route',()=>{
    const path=mkdtempSync(join(tmpdir(),'meeting-tests-health-'));dirs.push(path);const store=new SettingsStore(join(path,'settings.json'),plainCipher);
    store.applyPatch({ui:{dualAnswers:true}});expect(deriveServiceHealth({settings:store.getPublic(),asr:{phase:'ready'},capturing:false}).answersAvailable).toBe(true);
    expect(defaultSettings('darwin').ui.dualAnswers).toBe(true);
  });
  it('times out one stalled provider while preserving the completed answer',async()=>{
    const events:any[]=[];const active=new Map();await dualScreenshot({requestId:'timeout',image,config,timeoutMs:10,emit:e=>events.push(e),register:(id,ac)=>active.set(id,ac),unregister:id=>active.delete(id),stream:async(route,_messages,_cb,signal)=>{
      if(route.backend==='codex')return {text:'已完成'};
      return await new Promise((_resolve,reject)=>signal!.addEventListener('abort',()=>reject(new Error('timeout')),{once:true}));
    }});expect(events).toContainEqual({requestId:'timeout-codex',kind:'done',text:'已完成'});expect(events.some(e=>e.requestId==='timeout-deepseek'&&e.kind==='error')).toBe(true);expect(active.size).toBe(0);
  });

  it('sends the same image without session context and survives one provider failing',async()=>{
    const calls:any[]=[];const events:any[]=[];const active=new Map();
    await dualScreenshot({requestId:'same',image,config,emit:e=>events.push(e),register:(id,ac)=>active.set(id,ac),unregister:id=>active.delete(id),stream:async(route,messages,cb)=>{
      calls.push({route,messages});if(route.backend==='api')throw new Error('quota');cb.onDelta('独立回复');return {text:'独立回复'};
    }});
    expect(calls).toHaveLength(2);expect(calls[0].messages).toEqual(calls[1].messages);expect(JSON.stringify(calls[0].messages)).toContain(image);
    expect(events).toContainEqual({requestId:'same-deepseek',kind:'error',message:'quota'});expect(events).toContainEqual({requestId:'same-codex',kind:'done',text:'独立回复'});expect(active.size).toBe(0);
    expect(calls[0].route.model).toBe('deepseek-flash');expect(calls[1].route.backend).toBe('codex');
  });
  it('stops only the cancelled provider and cleans both controllers',async()=>{
    const events:any[]=[];const active=new Map<string,AbortController>();
    await dualScreenshot({requestId:'cancel',image,config,emit:e=>events.push(e),register:(id,ac)=>active.set(id,ac),unregister:id=>active.delete(id),stream:async(route,_messages,_cb,signal)=>{
      if(route.backend==='api'){active.get('cancel-deepseek')!.abort();throw new Error('aborted');}expect(signal!.aborted).toBe(false);return {text:'另一家完成'};
    }});
    expect(events).toContainEqual({requestId:'cancel-codex',kind:'done',text:'另一家完成'});expect(events.some(e=>e.requestId==='cancel-deepseek'&&e.kind==='done')).toBe(false);expect(active.size).toBe(0);
  });
  it('a missing DeepSeek key does not stop Codex or fall back to another API',async()=>{
    let count=0;const events:any[]=[];await dualScreenshot({requestId:'missing',image,config:{...config,apiKey:''},emit:e=>events.push(e),register:()=>{},unregister:()=>{},stream:async route=>{count++;expect(route.backend).toBe('codex');return{text:'ok'};}});expect(count).toBe(1);expect(events.some(e=>e.requestId==='missing-deepseek'&&e.kind==='error')).toBe(true);
  });
  it('sends a multimodal DeepSeek request with thinking disabled (fake fetch)',async()=>{
    let body:any;vi.stubGlobal('fetch',vi.fn(async(_url,options)=>{body=JSON.parse(options.body);return new Response('data: {"choices":[{"delta":{"content":"图片答案"}}]}\n\ndata: [DONE]\n\n',{status:200});}));
    const messages:ChatMessage[]=[{role:'user',content:[{type:'image_url',image_url:{url:image}},{type:'text',text:'虚构截图'}]}];
    const result=await chatStream(config,messages,{onDelta:()=>{}});expect(result.text).toBe('图片答案');expect(body.messages).toEqual(messages);expect(body.thinking).toEqual({type:'disabled'});
  });
  it.each(['image-case','image-case exit-case'])('Codex consumes real localImage and removes it on %s',async question=>{
    const home=mkdtempSync(join(tmpdir(),'meeting-tests-image-'));dirs.push(home);
    const work=codexChat([{role:'user',content:[{type:'text',text:question},{type:'image_url',image_url:{url:image}}]}],{onDelta:()=>{}},{home,executable:resolve('test/fixtures/mac-port/fake-codex.py')});
    if(question.includes('exit-case'))await expect(work).rejects.toThrow();else expect((await work).text).toBe('完整答复');
    const receipt=JSON.parse(readFileSync(join(home,'receipt.json'),'utf8'));expect(existsSync(receipt.path)).toBe(false);
  });
});
describe('reliable recovery and hotkey transactions',()=>{
  it('restores minimized/hidden/unfocused windows instead of hiding them',()=>{
    expect(shouldHideWindow({visible:true,minimized:true,focused:false})).toBe(false);expect(shouldHideWindow({visible:false,minimized:false,focused:false})).toBe(false);expect(shouldHideWindow({visible:true,minimized:false,focused:false})).toBe(false);expect(shouldHideWindow({visible:true,minimized:false,focused:true})).toBe(true);
  });
  it('restores previous bindings when a replacement conflicts',()=>{
    const registered=new Set<string>();const bindings=new ShortcutBindings({register:key=>{if(key==='occupied')return false;registered.add(key);return true;},unregister:key=>{registered.delete(key);}});
    bindings.replace([['Control+Shift+1',()=>{}]]);expect(()=>bindings.replace([['Control+2',()=>{}],['occupied',()=>{}]])).toThrow('占用');expect([...registered]).toEqual(['Control+Shift+1']);
    expect(()=>bindings.replace([['Command+Shift+3',()=>{}]])).toThrow('苹果截图');expect([...registered]).toEqual(['Control+Shift+1']);
    expect(()=>bindings.replace([['Control+1',()=>{}],['Ctrl+1',()=>{}]])).toThrow('相同');
  });
});
