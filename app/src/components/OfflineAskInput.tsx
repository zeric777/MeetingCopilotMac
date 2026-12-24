import {forwardRef,useEffect,useImperativeHandle,useRef,useState,type KeyboardEvent} from 'react';
import {PinyinLexicon,replacePinyin,type PinyinCandidate} from '../../shared/pinyin';
export interface AskInputHandle {prepare:()=>string|null;clear:()=>void;}
interface BufferState {start:number;end:number;text:string;}
export const OfflineAskInput=forwardRef<AskInputHandle,{disabled:boolean;placeholder:string;onSubmit:()=>void}>(function OfflineAskInput({disabled,placeholder,onSubmit},ref){
 const input=useRef<HTMLInputElement>(null);const nativeToken=useRef('');const lexicon=useRef<PinyinLexicon|null>(null);
 const supported=window.mc.platform==='darwin';const [offline,setOffline]=useState(supported);const offlineRef=useRef(offline);offlineRef.current=offline;
 const [focused,setFocused]=useState(false);const [ready,setReady]=useState(false);const [error,setError]=useState('');const [english,setEnglish]=useState(false);
 const [buffer,setBuffer]=useState<BufferState|null>(null);const bufferRef=useRef(buffer);bufferRef.current=buffer;
 const [candidates,setCandidates]=useState<PinyinCandidate[]>([]);const candidatesRef=useRef(candidates);candidatesRef.current=candidates;
 const [active,setActive]=useState(0);const activeRef=useRef(active);activeRef.current=active;
 const end=()=>{const token=nativeToken.current;nativeToken.current='';lexicon.current=null;setReady(false);if(token)void window.mc.pinyinBlur(token).catch(()=>setError('输入源恢复未确认，请检查菜单栏输入法。'));};
 const begin=async()=>{
  if(!offlineRef.current||disabled||document.activeElement!==input.current)return;
  if(nativeToken.current)return;
  const token='ime-'+crypto.randomUUID();nativeToken.current=token;setReady(false);setError('');
  try{
   const [dictionary]=await Promise.all([window.mc.pinyinDictionary(),window.mc.pinyinFocus(token)]);
   if(nativeToken.current!==token)return;
   lexicon.current=new PinyinLexicon(dictionary);setReady(true);
   const b=bufferRef.current;if(b){setCandidates(lexicon.current.lookup(b.text));setActive(0);}
  }catch{
   if(nativeToken.current!==token)return;end();setError('离线拼音未就绪，已暂停输入；可重试或切换“系统输入”。');
  }
 };
 useEffect(()=>{
  const focus=()=>{if(document.activeElement===input.current){setFocused(true);void begin();}};
  const blur=()=>{setFocused(false);end();};
  window.addEventListener('focus',focus);window.addEventListener('blur',blur);
  const off=supported?window.mc.onPinyinLost(token=>{if(nativeToken.current===token){end();setError('输入源或窗口焦点已变化，请重新点输入框。');input.current?.blur();}}):()=>{};
  return()=>{window.removeEventListener('focus',focus);window.removeEventListener('blur',blur);off();end();};
 },[disabled]);
 const update=(b:BufferState|null)=>{setBuffer(b);bufferRef.current=b;setCandidates(b?(lexicon.current?.lookup(b.text)??[]):[]);setActive(0);};
 const choose=(index=activeRef.current)=>{
  const el=input.current,b=bufferRef.current,c=candidatesRef.current[index];if(!el||!b)return;
  if(!c){update(null);return;}
  const result=replacePinyin(el.value,b.start,b.end,c);el.value=result.text;el.setSelectionRange(result.caret,result.caret);
  const text=result.text.slice(result.remainingStart,result.remainingEnd);update(text?{start:result.remainingStart,end:result.remainingEnd,text}:null);
 };
 useImperativeHandle(ref,()=>({
  prepare:()=>{if(bufferRef.current){choose();return null;}return input.current?.value.trim()??'';},
  clear:()=>{if(input.current)input.current.value='';update(null);}
 }));
 const insert=(text:string)=>{
  const el=input.current;if(!el)return;const start=el.selectionStart??el.value.length,end=el.selectionEnd??start;const b=bufferRef.current;
  const within=b&&start>=b.start&&end<=b.end;const from=within?b.start:start,to=within?b.end+text.length-(end-start):start+text.length;
  el.value=el.value.slice(0,start)+text+el.value.slice(end);el.setSelectionRange(start+text.length,start+text.length);update({start:from,end:to,text:el.value.slice(from,to)});
 };
 function key(e:KeyboardEvent<HTMLInputElement>){
  if(e.nativeEvent.isComposing)return;
  if(!offline){if(e.key==='Enter')onSubmit();return;}
  if(!ready){e.preventDefault();return;}
  if(e.metaKey||e.ctrlKey||e.altKey)return;
  const b=bufferRef.current;
  if(!english&&(/^[a-z]$/i.test(e.key)||(e.key==="'"&&b))){e.preventDefault();insert(e.key.toLowerCase());return;}
  if(b){
   if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();return;}
   if(/^[1-9]$/.test(e.key)){e.preventDefault();const page=Math.floor(activeRef.current/9)*9,index=page+Number(e.key)-1;if(candidatesRef.current[index])choose(index);return;}
   if(['ArrowDown','ArrowUp','PageDown','PageUp'].includes(e.key)){e.preventDefault();setActive(a=>Math.max(0,Math.min(candidates.length-1,a+(e.key==='ArrowDown'?1:e.key==='ArrowUp'?-1:e.key==='PageDown'?9:-9))));return;}
   if(e.key==='Escape'){e.preventDefault();const el=input.current!;el.value=el.value.slice(0,b.start)+el.value.slice(b.end);el.setSelectionRange(b.start,b.start);update(null);return;}
   if(e.key==='Backspace'){
    const el=input.current!,start=el.selectionStart??b.end,end=el.selectionEnd??start;
    if(start>b.start&&start<=b.end&&end<=b.end){e.preventDefault();const from=start===end?start-1:start;el.value=el.value.slice(0,from)+el.value.slice(end);el.setSelectionRange(from,from);const nextEnd=b.end-(end-from);update(nextEnd>b.start?{...b,end:nextEnd,text:el.value.slice(b.start,nextEnd)}:null);return;}
   }
   // Moving/editing outside composition explicitly keeps the typed Latin text.
   if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
   if(e.key.length===1){choose();}
  }
  if(e.key==='Enter'){e.preventDefault();onSubmit();}
 }
 const page=Math.floor(active/9)*9;
 return <div className="offline-ask-editor">
  <input ref={input} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} disabled={disabled} readOnly={offline&&!ready} aria-label="随便问" placeholder={placeholder}
   onFocus={()=>{setFocused(true);void begin();}} onClick={()=>{if(offline&&!ready&&!nativeToken.current)void begin();}} onBlur={()=>{setFocused(false);end();}} onKeyDown={key} onChange={()=>update(null)}
   onCompositionStart={()=>{if(offline){input.current?.blur();setError('检测到系统中文输入，已暂停；请重新进入本框完成英文输入源切换。');}}}/>
  {supported&&<button type="button" className="btn btn-sm input-mode" aria-label="随便问输入方式" onMouseDown={e=>e.preventDefault()} onClick={()=>{
   if(offline){if(bufferRef.current)update(null);end();setOffline(false);offlineRef.current=false;setError('');}
   else{setOffline(true);offlineRef.current=true;void begin();}
  }}>{offline?'本框拼音':'系统输入'}</button>}
  {offline&&<button type="button" className="btn btn-sm" aria-label="切换框内中英文" onMouseDown={e=>e.preventDefault()} onClick={()=>{if(bufferRef.current)update(null);setEnglish(e=>!e);}}>{english?'英':'中'}</button>}
  {offline&&focused&&<div className="offline-candidates" role="region" aria-label="框内拼音候选">
   {!ready?<span>{error||'正在准备本框拼音…'}</span>:buffer?<><span className="pinyin-code">{buffer.text}</span>{candidates.slice(page,page+9).map((c,index)=><button type="button" key={c.text} aria-pressed={page+index===active} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(page+index)}>{index+1}. {c.text}</button>)}{!candidates.length&&<span>未找到词，回车保留拼音</span>}{candidates.length>9&&<button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>setActive(a=>(Math.floor(a/9)*9+9)%candidates.length)}>下一页</button>}</>:<span>仅本框离线拼音 · 空格/数字选字，回车选字后再发送 · 共享排除尚未验证</span>}
  </div>}
  {error&&!focused&&<span className="offline-error" role="status">{error}</span>}
 </div>;
});
