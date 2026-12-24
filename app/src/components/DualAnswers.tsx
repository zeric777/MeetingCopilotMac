import {ProtectedSelect} from './ProtectedSelect';
import {useEffect,useRef,useState} from 'react';
import {displayedAnswer,splitConstructed} from '../../shared/answerPresentation';
import type {AnswerLang,StoredTurn} from '../../shared/protocol';
function AnswerColumn({provider,turn,onCancel,language}:{language:AnswerLang;provider:'deepseek'|'codex';turn?:StoredTurn;onCancel:(id:string)=>void}) {
  const body=useRef<HTMLDivElement>(null);const follow=useRef(true);const previous=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(previous.current!==turn?.id){previous.current=turn?.id;follow.current=true;if(body.current)body.current.scrollTop=0;return;}
    if(follow.current&&body.current)body.current.scrollTop=body.current.scrollHeight;
  },[turn?.id,turn?.text]);
  const [original,setOriginal]=useState(false);
  useEffect(()=>setOriginal(false),[turn?.id,language]);
  const marked=splitConstructed(turn?(original?turn.text:displayedAnswer(turn,language)):'');const text=marked.body;
  const title=provider==='deepseek'?'DeepSeek':'Codex';
  const state=turn?.translatingTo===language?'翻译中':!turn?'等待问题':turn.status==='streaming'?(turn.text?'正在回答':'等待首字'):turn.status==='error'?'未完成':'已完成';
  return <section className="dual-column" aria-label={title+' 回答'}>
    <header className="pane-head"><strong>{title}{turn&&!turn.provider?' · 历史单路':''}</strong><span className="dual-state">{state}</span>
      {turn?.status==='streaming'?<button className="btn btn-sm" onClick={()=>onCancel(turn.id)}>停止</button>:<button className="btn btn-sm" disabled={!turn?.text} onClick={()=>void navigator.clipboard.writeText(text)}>复制</button>}
      {turn&&displayedAnswer(turn,language)!==turn.text&&<button className="btn btn-sm" onClick={()=>setOriginal(v=>!v)}>{original?'译文':'原文'}</button>}
    </header>
    <div className="dual-body" ref={body} onScroll={()=>{const el=body.current;if(el)follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<48;}}>
      {turn?.referenceLabel&&<div className="reference-label">{turn.referenceLabel}</div>}
      {marked.constructed&&<div className="constructed-badge" title="资料中没有贴合的真实经历，此回答为模型构造的示例">构造示例 · 非资料事实</div>}
      {!turn?<span className="pane-empty">这一栏会独立显示回答。</span>:<>
        <div className="turn-body">{text||(turn.status==='streaming'?'正在等待回答…':'')}{turn.status==='streaming'&&<span className="cursor">▍</span>}</div>
        {turn.translationError&&<div className="answer-error">{turn.translationError}</div>}
        {turn.error&&<div className="answer-error">{turn.error}</div>}
      </>}
    </div>
  </section>;
}
export function DualAnswers({turns,onCancel,language,onVisibleAnswers}:{turns:StoredTurn[];language:AnswerLang;onVisibleAnswers?:(ids:string[])=>void;onCancel:(id:string)=>void}) {
  const groups=[...new Map(turns.map(turn=>[turn.groupId??turn.id,turn])).entries()];
  const latest=groups.at(-1)?.[0]??'';const [selected,setSelected]=useState(latest);
  useEffect(()=>setSelected(latest),[latest]);
  const current=groups.some(([id])=>id===selected)?selected:latest;
  useEffect(()=>{onVisibleAnswers?.(turns.filter(turn=>(turn.groupId??turn.id)===current).map(turn=>turn.id));},[current,turns.length,onVisibleAnswers]);
  const pair=turns.filter(turn=>(turn.groupId??turn.id)===current);
  return <div className="dual-workspace">
    <div className="dual-question"><label htmlFor="answer-question">问题</label><ProtectedSelect id="answer-question" value={current} onChange={e=>setSelected(e.target.value)}>
      {!groups.length&&<option value="">等待截图或提问</option>}
      {groups.map(([id,turn],index)=><option key={id} value={id}>{index+1}. {turn.label||'截图问答'}</option>)}
    </ProtectedSelect></div>
    <div className="dual-columns">
      <AnswerColumn language={language} provider="deepseek" turn={pair.find(t=>t.provider==='deepseek'||!t.provider)} onCancel={onCancel}/>
      <AnswerColumn language={language} provider="codex" turn={pair.find(t=>t.provider==='codex')} onCancel={onCancel}/>
    </div>
  </div>;
}
