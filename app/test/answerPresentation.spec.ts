import {describe,expect,it} from 'vitest';
import {answerProviders,displayedAnswer,needsAnswerTranslation,answerTranslationMessages} from '../shared/answerPresentation';
import {translateAnswerText} from '../electron/llm/translateAnswer';
import {buildVisionMessages} from '../electron/llm/prompts';
import {defaultSettings} from '../electron/settings';
import {appendSegment} from '../shared/transcript';
import type {StoredTurn} from '../shared/protocol';
const original:StoredTurn={id:'fixture',kind:'segment',label:'fictional',provider:'codex',answerLang:'chinese',text:'虚构原始回答',status:'done'};
describe('paired manual answers',()=>{
 it('defaults Mac to both without removing the single-provider or translation choice',()=>{
  expect(defaultSettings('darwin').ui.dualAnswers).toBe(true);expect(defaultSettings('win32').ui.dualAnswers).toBe(false);
  expect(answerProviders(true,'segment')).toEqual(['deepseek','codex']);expect(answerProviders(true,'free')).toEqual(['deepseek','codex']);expect(answerProviders(false,'segment')).toEqual([undefined]);expect(answerProviders(true,'translate')).toEqual([undefined]);
 });
});
describe('answer translation preserves factual source',()=>{
 it('returns the original until a translation for this exact answer is available',()=>{
  expect(displayedAnswer(original,'english')).toBe(original.text);expect(needsAnswerTranslation(original,'chinese')).toBe(false);expect(needsAnswerTranslation(original,'english')).toBe(true);
  const cached={...original,translationSource:original.text,translations:{english:'Synthetic original answer'}};
  expect(displayedAnswer(cached,'english')).toBe('Synthetic original answer');expect(displayedAnswer(cached,'chinese')).toBe(original.text);expect(needsAnswerTranslation(cached,'english')).toBe(false);
  expect(displayedAnswer({...cached,text:'换了一份回答'},'english')).toBe('换了一份回答');expect(original.text).toBe('虚构原始回答');
 });
 it('does not translate an empty, partial or failed generation',()=>{
  expect(needsAnswerTranslation({...original,text:''},'english')).toBe(false);expect(needsAnswerTranslation({...original,status:'streaming'},'english')).toBe(false);expect(needsAnswerTranslation({...original,status:'error'},'english')).toBe(false);
 });
 it.each(['deepseek','codex'] as const)('sends only the answer body to its own %s route',async provider=>{
  const config={backend:provider==='codex'?'codex' as const:'api' as const,baseUrl:'https://api.deepseek.com/v1',model:'fixture',apiKey:'synthetic'};const ac=new AbortController();
  const text=await translateAnswerText(config,original.text,'english',ac.signal,async(route,messages,opts)=>{
   expect(route).toEqual(config);expect(messages).toEqual(answerTranslationMessages(original.text,'english'));expect(messages).toHaveLength(2);expect(messages[1].content).toBe(original.text);expect(opts!.signal).toBe(ac.signal);return {text:'translated'};
  });expect(text).toBe('translated');expect(original.text).toBe('虚构原始回答');
 });
 it('keeps the original on failure, cancellation or empty result',async()=>{
  const config={baseUrl:'https://example.invalid',model:'fixture',apiKey:''};const ac=new AbortController();
  await expect(translateAnswerText(config,original.text,'english',ac.signal,async()=>{throw new Error('quota');})).rejects.toThrow('quota');
  await expect(translateAnswerText(config,original.text,'english',ac.signal,async()=>({text:''}))).rejects.toThrow('原文');
  ac.abort();await expect(translateAnswerText(config,original.text,'english',ac.signal)).rejects.toThrow('取消');expect(original.text).toBe('虚构原始回答');
 });
 it('applies the selected language to future screenshots without losing the attachment',()=>{
  const messages=buildVisionMessages('question','data:image/png;base64,fixture',undefined,'english');expect(messages[0].content).toContain('英文');expect(JSON.stringify(messages)).toContain('data:image/png;base64,fixture');
 });
});
describe('transcript question boundaries',()=>{
 it('does not glue a complete question to the next utterance',()=>{
  const a={id:1,text:'你负责什么？',startTs:0,endTs:1000};const b={id:2,text:'接下来',startTs:1500,endTs:2000};expect(appendSegment([a],b)).toHaveLength(2);
 });
 it('does not glue competing Chinese and English outputs together',()=>{
  const a={id:1,text:'完整中文',lang:'zh',startTs:0,endTs:1000};const b={id:2,text:'English fragment',lang:'en',startTs:1500,endTs:2000};expect(appendSegment([a],b)).toHaveLength(2);
 });
});
