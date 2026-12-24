import {useLayoutEffect,useRef,useState,type SelectHTMLAttributes} from 'react';
import {WindowSelect} from './WindowSelect';
/** Preserve select value/events for existing settings while never opening its native popup on Mac. */
export function ProtectedSelect(props:SelectHTMLAttributes<HTMLSelectElement>){
 const ref=useRef<HTMLSelectElement>(null);const [options,setOptions]=useState<{value:string;label:string;group?:string}[]>([]);
 const [value,setValue]=useState('');const [label,setLabel]=useState('选择');
 useLayoutEffect(()=>{
  const select=ref.current;if(!select)return;
  setOptions(Array.from(select.options).map(o=>({value:o.value,label:o.text,group:o.parentElement?.tagName==='OPTGROUP'?(o.parentElement as HTMLOptGroupElement).label:undefined})));
  setValue(select.value);setLabel(props['aria-label']??props.title??select.parentElement?.querySelector('label')?.textContent??'选择');
 },[props.children,props.value,props.title,props['aria-label']]);
 if(window.mc.platform!=='darwin')return <select {...props}/>;
 const id=props.id;
 return <>
  <select {...props} id={id? id+'-native':undefined} data-select-id={id} ref={ref} hidden aria-hidden="true" tabIndex={-1} style={{display:'none'}} onChange={e=>{setValue(e.target.value);props.onChange?.(e);}}/>
  <WindowSelect id={id} value={props.value===undefined?value:String(props.value)} options={options} label={label} title={props.title} className={props.className} disabled={props.disabled} onChange={next=>{const select=ref.current;if(select){select.value=next;select.dispatchEvent(new Event('change',{bubbles:true}));}}}/>
 </>;
}
