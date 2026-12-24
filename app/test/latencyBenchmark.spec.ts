import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatStream } from '../electron/llm/adapter';
import { codexChat } from '../electron/llm/codex';
import { benchmarkFailure, latencyMessages, runLatencyBenchmark } from '../electron/llm/latencyBenchmark';
vi.mock('../electron/llm/adapter',()=>({chatStream:vi.fn()}));
vi.mock('../electron/llm/codex',()=>({codexChat:vi.fn()}));
const dirs:string[]=[];
function profile(auth=true,baseUrl='https://api.deepseek.com/v1') {
  const path=mkdtempSync(join(tmpdir(),'meeting-bench-test-'));dirs.push(path);
  writeFileSync(join(path,'settings.json'),JSON.stringify({llm:{baseUrl,apiKeyEnc:'ENCRYPTED_FAKE'}}));
  if(auth){mkdirSync(join(path,'Codex'));writeFileSync(join(path,'Codex','auth.json'),'FAKE_NOT_READ');}
  return path;
}
afterEach(()=>{for(const path of dirs.splice(0))rmSync(path,{recursive:true,force:true});vi.resetAllMocks();});
function fakeCalls() {
  vi.mocked(chatStream).mockImplementation(async(_config,_messages,callbacks)=>{callbacks.onDelta('实用回答');return {text:'实用回答'};});
  vi.mocked(codexChat).mockImplementation(async(_messages,callbacks,options)=>{
    if(options.mode==='check')return {text:'ready'};
    options.onModel?.({model:'fake',effort:'low'});callbacks.onDelta('有据短答');return {text:'有据短答'};
  });
}
describe('Explicit synthetic latency benchmark, fake transports only',()=>{
  it('sends exactly three matched questions per provider without persisting secrets',async()=>{
    fakeCalls();const path=profile();const before=readFileSync(join(path,'settings.json'),'utf8');
    const report=await runLatencyBenchmark({profile:path,outputDir:path,decrypt:()=> 'SECRET_FAKE'});
    const raw=readFileSync(report,'utf8');const data=JSON.parse(raw);
    expect(data.results).toHaveLength(6);expect(data.results.every((x:any)=>x.status==='ok'&&x.firstTextMs>=0&&x.totalMs>=x.firstTextMs)).toBe(true);
    expect(chatStream).toHaveBeenCalledTimes(3);expect(codexChat).toHaveBeenCalledTimes(4);
    expect(raw).not.toMatch(/SECRET_FAKE|ENCRYPTED_FAKE|FAKE_NOT_READ/);
    expect(readFileSync(join(path,'settings.json'),'utf8')).toBe(before);
    const sent=vi.mocked(chatStream).mock.calls;
    expect(sent[0][0].model).toBe('deepseek-flash');expect(sent[0][0].baseUrl).toBe('https://api.deepseek.com/v1');
    expect(sent.map(x=>x[1])).toEqual(vi.mocked(codexChat).mock.calls.filter(x=>x[2].mode!=='check').map(x=>x[0]));
  });
  it('skips missing subscription and refuses to use a credential at another host',async()=>{
    fakeCalls();const path=profile(false,'https://api.deepseek.com.attacker.invalid');const decrypt=vi.fn();
    const file=await runLatencyBenchmark({profile:path,outputDir:path,decrypt});
    expect(JSON.parse(readFileSync(file,'utf8')).results.every((x:any)=>x.status==='skipped')).toBe(true);
    expect(chatStream).not.toHaveBeenCalled();expect(codexChat).not.toHaveBeenCalled();expect(decrypt).not.toHaveBeenCalled();
  });
  it('does not retry failed inference or log its sensitive error body',async()=>{
    const path=profile(false);vi.mocked(chatStream).mockRejectedValue(new Error('SECRET_FAKE: raw server echo'));
    const file=await runLatencyBenchmark({profile:path,outputDir:path,decrypt:()=> 'SECRET_FAKE'});
    const raw=readFileSync(file,'utf8');expect(raw).not.toContain('SECRET_FAKE');expect(chatStream).toHaveBeenCalledTimes(1);
    const data=JSON.parse(raw);expect(data.results[0].status).toBe('failed');expect(data.results[2].status).toBe('skipped');
  });
  it('can resume only DeepSeek without repeating subscription requests',async()=>{
    fakeCalls();const path=profile();const file=await runLatencyBenchmark({profile:path,outputDir:path,decrypt:()=> 'SECRET_FAKE',only:'deepseek'});
    const data=JSON.parse(readFileSync(file,'utf8'));expect(data.results).toHaveLength(3);expect(chatStream).toHaveBeenCalledTimes(3);expect(codexChat).not.toHaveBeenCalled();
  });
  it('exposes only diagnostic codes without server or credential strings',()=>{
    expect(benchmarkFailure(new Error('LLM HTTP 401: secret response'))).toEqual({errorName:'Error',httpStatus:401});
    expect(benchmarkFailure(new TypeError('secret',{cause:{code:'ENOTFOUND'}}))).toEqual({errorName:'TypeError',transportCode:'ENOTFOUND'});
    expect(JSON.stringify(benchmarkFailure(new Error('secret',{cause:{code:'SECRET'}})))).not.toContain('SECRET');
  });
  it('gives both providers practical, contextual prompts without invented metrics',()=>{
    const system=latencyMessages('增长多少？')[0].content as string;
    expect(system).toContain('80-180');expect(system).toContain('不输出思考过程');expect(system).toContain('没有带团队或销售增长数据');expect(system).toContain('绝不编造');
  });
});
