import {chatOnce,type LlmConfig} from './adapter';
import {answerTranslationMessages} from '../../shared/answerPresentation';
import type {AnswerLang} from '../../shared/protocol';
export async function translateAnswerText(config:LlmConfig,text:string,language:AnswerLang,signal:AbortSignal,once=chatOnce):Promise<string>{
  if(!['chinese','english'].includes(language)||!text.trim()||text.length>64000)throw new Error('翻译输入无效');
  if(signal.aborted)throw new Error('翻译已取消');
  const result=await once(config,answerTranslationMessages(text,language),{temperature:0,maxTokens:4000,signal});
  if(signal.aborted)throw new Error('翻译已取消');
  if(!result.text.trim())throw new Error('未收到译文，原文保留。');return result.text;
}
