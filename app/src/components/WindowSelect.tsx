import {useEffect,useId,useLayoutEffect,useRef,useState,type KeyboardEvent} from 'react';
import {createPortal} from 'react-dom';

type Option={value:string;label:string;shortLabel?:string;group?:string};
type Props={value:string;options:Option[];onChange:(value:string)=>void;label:string;title?:string;className?:string;native?:boolean;disabled?:boolean;id?:string};
/** The list stays in the main webContents; no OS select popup/window is created. */
export function WindowSelect({value,options,onChange,label,title,className='',native=false,disabled=false,id:buttonId}:Props){
 const id=useId();const trigger=useRef<HTMLButtonElement>(null);const list=useRef<HTMLDivElement>(null);
 const [open,setOpen]=useState(false);const [active,setActive]=useState(0);
 const [position,setPosition]=useState({left:8,top:8,width:220,maxHeight:240});
 const selected=options.findIndex(o=>o.value===value);const current=options[selected];
 const close=(focus=false)=>{setOpen(false);if(focus)trigger.current?.focus();};
 const show=()=>{if(disabled||!options.length)return;setActive(Math.max(0,selected));setOpen(true);};
 const choose=(index:number)=>{const option=options[index];if(!option)return;close(true);if(option.value!==value)onChange(option.value);};
 useLayoutEffect(()=>{
  if(!open||!trigger.current)return;
  const rect=trigger.current.getBoundingClientRect();const width=Math.min(Math.max(rect.width,260),window.innerWidth-16);
  const below=window.innerHeight-rect.bottom-12;const above=rect.top-12;const desired=Math.min(240,options.length*34+8);
  const useBelow=below>=Math.min(180,desired)||below>=above;const height=Math.min(desired,useBelow?below:above);
  const top=useBelow?rect.bottom+4:Math.max(8,rect.top-height-4);
  setPosition({left:Math.max(8,Math.min(rect.left,window.innerWidth-width-8)),top,width,maxHeight:Math.max(60,height)});
 },[open,options.length]);
 useEffect(()=>{
  if(!open)return;
  const outside=(e:PointerEvent)=>{if(!trigger.current?.contains(e.target as Node)&&!list.current?.contains(e.target as Node))setOpen(false);};
  const blur=()=>setOpen(false);const scroll=(e:Event)=>{if(!list.current?.contains(e.target as Node))setOpen(false);};
  document.addEventListener('pointerdown',outside,true);window.addEventListener('blur',blur);window.addEventListener('resize',blur);window.addEventListener('scroll',scroll,true);
  return()=>{document.removeEventListener('pointerdown',outside,true);window.removeEventListener('blur',blur);window.removeEventListener('resize',blur);window.removeEventListener('scroll',scroll,true);};
 },[open]);
 useEffect(()=>{if(disabled)setOpen(false);},[disabled]);
 useEffect(()=>{if(open)list.current?.querySelector('[data-active=true]')?.scrollIntoView({block:'nearest'});},[open,active]);
 function key(e:KeyboardEvent){
  if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
   e.preventDefault();if(!open){show();return;}
   setActive(index=>e.key==='Home'?0:e.key==='End'?options.length-1:Math.max(0,Math.min(options.length-1,index+(e.key==='ArrowDown'?1:-1))));
  }else if(e.key==='Enter'||e.key===' '){e.preventDefault();if(open)choose(active);else show();}
  else if(e.key==='Escape'&&open){e.preventDefault();close(true);}
  else if(e.key==='Tab')close();
 }
 if(native)return <select className={className} aria-label={label} title={title} value={value} disabled={disabled} onChange={e=>onChange(e.target.value)}>{options.map(o=><option key={o.value} value={o.value}>{o.shortLabel??o.label}</option>)}</select>;
 return <>
  <button id={buttonId} type="button" ref={trigger} className={'window-select '+className} role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open?id:undefined} aria-activedescendant={open?id+'-'+active:undefined} aria-description={title??current?.label} disabled={disabled} onClick={()=>open?close():show()} onKeyDown={key}>
   <span>{current?.shortLabel??current?.label??options[0]?.label??label}</span><span aria-hidden="true">⌄</span>
  </button>
  {open&&createPortal(<div ref={list} id={id} role="listbox" aria-label={label} className="window-select-list" style={position}>
   {options.map((o,index)=><div key={o.value} role="presentation">{o.group&&o.group!==options[index-1]?.group&&<div className="window-select-group" role="presentation">{o.group}</div>}<div id={id+'-'+index} role="option" aria-selected={o.value===value} data-active={index===active} className="window-select-option" onPointerDown={e=>e.preventDefault()} onPointerMove={()=>setActive(index)} onClick={()=>choose(index)}><span aria-hidden="true">{o.value===value?'✓':''}</span><span>{o.label}</span></div></div>)}
  </div>,document.body)}
 </>;
}
