import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { codexChat, codexArguments, codexChildren, cancelAllCodex, fastestEffort, codexContext } from '../electron/llm/codex';
import { AppleSpeechHost, MacSystemAudio, NativeJsonProcess } from '../electron/macNative';
import { defaultSettings, SettingsStore, plainCipher } from '../electron/settings';
import { buildPlanPatch, planDefinition } from '../shared/onboardingPlans';
import { deriveServiceHealth } from '../shared/healthState';

const codex = resolve('test/fixtures/mac-port/fake-codex.py');
const native = resolve('test/fixtures/mac-port/fake-native.py');
const directories: string[] = [];
const cleanups: (() => void)[] = [];
const temp = () => { const path=mkdtempSync(join(tmpdir(),'meeting-tests-')); directories.push(path); return path; };
afterEach(() => { cancelAllCodex(); for(const stop of cleanups.splice(0))stop(); for(const path of directories.splice(0))rmSync(path,{recursive:true,force:true}); vi.unstubAllGlobals(); });

const messages = (question: string) => [{role:'system' as const,content:'Only answer text.'},{role:'user' as const,content:question}];
describe('Mac adaptation defaults and original compatibility', () => {
  it('defaults Mac to system ASR without changing Windows defaults', () => {
    expect(defaultSettings('darwin').asr.backend).toBe('apple-speech');
    expect(defaultSettings('win32').asr.backend).toBe('local-realtime');
    expect(defaultSettings('darwin').llm.model).toBe('deepseek-flash');
    expect(defaultSettings('win32').llm.model).toBe('deepseek-chat');
  });
  it('adapts the existing recommended wizard plan on Mac without an ASR key', () => {
    const def=planDefinition('recommended','darwin');
    expect(def.backend).toBe('apple-speech');expect(def.asr).toBeUndefined();expect(def.llm?.preset.model).toBe('deepseek-flash');
    const patch=buildPlanPatch('recommended',{platform:'darwin',lang:'zh',micEnabled:true});
    expect(patch.asr).toEqual({backend:'apple-speech'});expect(patch.llm?.model).toBe('deepseek-flash');
    expect(planDefinition('recommended','win32').backend).toBe('cloud-realtime');
  });
  it('preserves cloud/advanced choices and transcription-only', () => {
    expect(planDefinition('mimo-simple','darwin').backend).toBe('cloud');
    expect(planDefinition('advanced','darwin').backend).toBeUndefined();
    expect(planDefinition('transcription-only','darwin').llm).toBeUndefined();
  });
  it('keeps Codex selection independent of the encrypted API credential', () => {
    const store=new SettingsStore(join(temp(),'settings.json'),plainCipher);
    store.applyPatch({llm:{apiKey:'fictional-key',backend:'codex'}});
    expect(store.getPublic().llm.backend).toBe('codex');expect(store.getLlmApiKey()).toBe('fictional-key');
    store.applyPatch({llm:{backend:'api'}});expect(store.getLlmApiKey()).toBe('fictional-key');
  });
  it('does not require an API key for the Codex text route', () => {
    const store=new SettingsStore(join(temp(),'settings.json'),plainCipher);store.applyPatch({llm:{backend:'codex'}});
    const health=deriveServiceHealth({settings:store.getPublic(),asr:{phase:'ready'},capturing:false});
    expect(health.answersAvailable).toBe(true);expect(health.llm.state).toBe('untested');expect(store.getPublic().llm.apiKeySet).toBe(false);
  });
  it('keeps original wizard styles outside requested transcript and three-column changes', () => {
    for(const file of ['src/onboarding/setup.css']) {
      const manifest=JSON.parse(readFileSync(resolve('../docs/upstream-manifest.json'),'utf8'));
      expect(createHash('sha256').update(readFileSync(file)).digest('hex'),file).toBe(manifest.files[file]);
    }
  });
});

describe('Codex official protocol through a disposable fake process', () => {
  it('uses independent ephemeral subscription chat and final text replacement', async () => {
    const delta:string[]=[]; const result=await codexChat(messages('normal-case'),{onDelta:x=>delta.push(x)},{home:temp(),executable:codex});
    expect(result.text).toBe('完整答复');expect(delta.join('')).not.toContain('SHOULD_NOT_APPEAR');expect(codexChildren.size).toBe(0);
  });
  it.each(['tool-case','exit-case'])('rejects incomplete/forbidden %s', async question => {
    await expect(codexChat(messages(question),{onDelta:()=>{}},{home:temp(),executable:codex})).rejects.toThrow();
    expect(codexChildren.size).toBe(0);
  });
  it('supports cancellation and leaves no retained active request', async () => {
    const controller=new AbortController();const promise=codexChat(messages('cancel-case'),{onDelta:()=>{}},{home:temp(),executable:codex,signal:controller.signal});
    const result=expect(promise).rejects.toThrow('已停止');controller.abort();await result;expect(codexChildren.size).toBe(0);
  });
  it('rejects before starting when the caller already cancelled', async () => {
    const controller=new AbortController();controller.abort();await expect(codexChat(messages('normal-case'),{onDelta:()=>{}},{home:temp(),executable:codex,signal:controller.signal})).rejects.toThrow('已停止');
  });
  it('checks the subscription without a model request', async () => {
    const result=await codexChat([],{onDelta:()=>{}},{home:temp(),executable:codex,mode:'check'});expect(result.text).toContain('未发起推理');
  });
  it('disables shell, plugins, MCP, browser, and daemon tools', () => {
    const args=codexArguments();for(const value of ['features.shell_tool=false','features.plugins=false','mcp_servers={}','features.browser_use=false','features.daemon_auto_start=false'])expect(args).toContain(value);
  });
});

describe('Apple speech and system audio bridge with fake helper only', () => {
  it('keeps the two speakers distinct and flushes partials', async () => {
    const events:any[]=[];
    await new Promise<void>((resolve,reject)=>{
      const host=new AppleSpeechHost(event=>{
        events.push(event);
        if(event.kind==='ready'){host.sendPcm(new Float32Array(160).buffer,123,'me');host.sendPcm(new Float32Array(160).buffer,124,'them');host.flush();}
        if(events.filter(x=>x.kind==='partial').length===3)resolve();
        if(event.kind==='error')reject(new Error(event.message));
      },native);cleanups.push(()=>host.stop());host.start('auto');
    });
    expect(events.filter(x=>x.kind==='partial').map(x=>x.speaker)).toEqual(['me','them','them']);expect(events.at(-1).text).toBe('');
  });
  it('receives PCM for the original renderer level meter without an ASR side effect', async () => {
    let frames=0;
    await new Promise<void>((resolve,reject)=>{
      const audio=new MacSystemAudio((buf,ts)=>{expect(buf.byteLength).toBe(640);expect(ts).toBe(123);frames++;resolve();},message=>reject(new Error(message)),native);
      cleanups.push(()=>audio.stop());void audio.start().catch(reject);
    });expect(frames).toBe(1);
  });
  it('cancels an audio permission/start wait', async () => {
    const audio=new MacSystemAudio(()=>{},()=>{},native);const promise=audio.start();const result=expect(promise).rejects.toThrow('已停止');audio.stop();await result;
  });
  it('rejects malformed native protocol output once', async () => {
    let count=0;await new Promise<void>(resolve=>{const process=new NativeJsonProcess(native);cleanups.push(()=>process.stop());process.start(['--corrupt'],()=>{},()=>{count++;resolve();});});expect(count).toBe(1);
  });

});


describe('Fast practical answers', () => {
  it('chooses only advertised efforts and tolerates older catalogs', () => {
    expect(fastestEffort({model:'x',supportedReasoningEfforts:[{reasoningEffort:'high'},{reasoningEffort:'low'}]})).toBe('low');
    expect(fastestEffort({model:'x',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'none'}]})).toBe('none');
    expect(fastestEffort({model:'x'})).toBeUndefined();
    expect(fastestEffort({model:'x',supportedReasoningEfforts:[{reasoningEffort:'future'}]})).toBeUndefined();
  });
  it('does not drop the first user message when there is no system message', () => {
    const input=[{role:'user' as const,content:'帮我准备自我介绍'}];
    expect(codexContext(input).conversation).toEqual(input);
    expect(codexContext(input).instructions).toContain('文字');
  });
  it('retains all system references without converting a user into instructions', () => {
    const value=codexContext([{role:'system',content:'短答'},{role:'system',content:'背景'},{role:'user',content:'问题'}]);
    expect(value.instructions).toBe('短答\n\n背景');expect(value.conversation).toEqual([{role:'user',content:'问题'}]);
  });
});
