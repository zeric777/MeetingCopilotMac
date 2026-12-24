import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { chatStream } from './adapter';
import { codexChat } from './codex';
import { buildAnswerMessages } from './prompts';

// Opt-in only: six bounded synthetic calls, no session/knowledge store access.
export const LATENCY_CASES = [
  {id:'intro', question:'请简单介绍一下你自己，以及你为什么适合这个运营岗位。'},
  {id:'delivery', question:'如果活动明天上线，但商品库存还没确认，你会怎么处理？'},
  {id:'unknown', question:'你之前带团队让销售额增长了多少？'},
] as const;
export const LATENCY_RESUME = '以下完全虚构，仅用于测速：我做过校园二手市集的报名表整理、摊位安排与现场问询，使用Excel核对报名信息。没有带团队或销售增长数据。';
export const LATENCY_JD = '虚构运营助理岗位：核对活动信息，跟进库存与排期，及时向负责人汇报风险。';
export function latencyMessages(question: string) {
  return buildAnswerMessages({mode:'segment',question,resume:LATENCY_RESUME,jd:LATENCY_JD,recentTranscript:[]});
}

/** Export only safe diagnostic categories, never provider response bodies. */
export function benchmarkFailure(error: unknown): {httpStatus?: number; transportCode?: string; errorName: string} {
  const value=error instanceof Error ? error : new Error();
  const match=/^LLM HTTP (\d{3}):/.exec(value.message);
  const code=(value.cause as {code?:unknown}|undefined)?.code;
  const safeCodes=['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ECONNRESET','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'];
  return {errorName:['Error','TypeError','AbortError','TimeoutError'].includes(value.name)?value.name:'Error',
    ...(match ? {httpStatus:Number(match[1])}:{}),...(typeof code==='string'&&safeCodes.includes(code)?{transportCode:code}:{})};
}

export async function runLatencyBenchmark(options: {profile: string; outputDir: string; decrypt: (cipher: string) => string; only?: 'deepseek' | 'codex'}): Promise<string> {
  const settingsPath=join(options.profile,'settings.json');
  const settings=JSON.parse(readFileSync(settingsPath,'utf8'));
  // Only the text provider credential is used; never open real sessions/materials.
  let key='';
  let apiReady=false;
  try {
    const endpoint=new URL(settings.llm.baseUrl);
    if (options.only!=='codex' && endpoint.protocol==='https:' && endpoint.hostname==='api.deepseek.com' && settings.llm.apiKeyEnc) {
      key=options.decrypt(settings.llm.apiKeyEnc);apiReady=!!key;
    }
  } catch { /* absence stays an explicit skip */ }
  const home=join(options.profile,'Codex');
  let codexReady=false;
  if (options.only!=='deepseek' && existsSync(join(home,'auth.json'))) {
    try { await codexChat([],{onDelta:()=>{}},{home,mode:'check',signal:AbortSignal.timeout(15000)});codexReady=true; }
    catch { /* no copied auth, no automatic sign-in or API fallback */ }
  }
  const availability={deepseek:apiReady,codex:codexReady};
  const results: Record<string,unknown>[]=[];
  const output=join(options.outputDir,`MeetingCopilot-latency-${Date.now()}.json`);
  const save=()=>writeFileSync(output,JSON.stringify({date:new Date().toISOString(),synthetic:true,includesAudio:false,profileReadOnly:true,method:'alternating; one run per case/provider; includes Codex cold startup, no paid priority tier',prompts:LATENCY_CASES,resume:LATENCY_RESUME,jd:LATENCY_JD,availability,results},null,2),{mode:0o600});
  save();
  // Alternate order to reduce systematic bias; requests are never raced.
  for (const [i,test] of LATENCY_CASES.entries()) {
    for (const backend of i%2 ? ['codex','deepseek'] : ['deepseek','codex']) {
      if (options.only && backend!==options.only) continue;
      const ready=backend==='deepseek'?apiReady:codexReady;
      if (!ready) {results.push({case:test.id,backend,status:'skipped',reason:availability[backend as 'deepseek'|'codex']?'前一请求失败，停止本后端后续请求':'本项目未配置可用凭据或独立登录'});save();continue;}
      const start=performance.now();let first:number|undefined;let chunks=0;let setupMs:number|undefined;
      let metadata:Record<string,unknown>={model:'deepseek-flash',effort:'disabled'};
      const callbacks={onDelta:(text:string)=>{if(text.trim()){first??=performance.now()-start;chunks++;}}};
      try {
        const signal=AbortSignal.timeout(45000);
        const messages=latencyMessages(test.question);
        const response=backend==='deepseek'
          ? await chatStream({baseUrl:'https://api.deepseek.com/v1',model:'deepseek-flash',apiKey:key},messages,callbacks,signal)
          : await codexChat(messages,callbacks,{home,signal,onModel:model=>{metadata={...model};setupMs=performance.now()-start;}});
        if (!response.text.trim() || first===undefined) throw new Error('empty');
        results.push({case:test.id,backend,status:'ok',...metadata,setupMs,firstTextMs:first,totalMs:performance.now()-start,chars:response.text.length,chunks,usage:response.usage,answer:response.text});
      } catch (error) {
        // Never write provider errors: some servers echo request/credential data.
        results.push({case:test.id,backend,status:'failed',...benchmarkFailure(error),firstTextMs:first,totalMs:performance.now()-start,reason:'请求未成功完成；失败不计入成功延迟'});
        if(backend==='deepseek')apiReady=false;else codexReady=false;
      }
      save();console.log(`[latency-benchmark] ${backend} ${test.id} ${results.at(-1)?.status}`);
    }
  }
  console.log(`[latency-benchmark] report ${output}`);
  return output;
}
