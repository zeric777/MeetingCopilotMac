import {ProtectedSelect} from './ProtectedSelect';
import {useState} from 'react';
import type {ProjectDocument} from '../../shared/projectContext';
export interface CompanyState{name:string;role:string;jdText:string;jdName?:string;brief?:string;at?:number;sources?:{title:string;url:string}[]}
const cleanError=(e:unknown)=>String((e as Error)?.message??e).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');
function CompanySection({company,webSearch,onWebSearch,onResearch,onClear,onSaveTarget}:{company:CompanyState;webSearch:boolean;onWebSearch:(v:boolean)=>void;onResearch:(name:string,role:string,jd:string)=>Promise<void>;onClear:()=>void;onSaveTarget:(name:string,role:string,jd?:string)=>void}){
 const [name,setName]=useState(company.name);const [role,setRole]=useState(company.role);const [jd,setJd]=useState(company.jdText);
 const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [notice,setNotice]=useState('');
 const host=(u:string)=>{try{return new URL(u).hostname;}catch{return '';}};
 const jdDirty=jd.trim()!==company.jdText.trim();
 const plain={autoComplete:'off',autoCorrect:'off',spellCheck:false} as const;
 return <div className="company-section">
  <strong>目标公司与岗位</strong>
  <div className="company-row">
   <input aria-label="目标公司名称" placeholder="目标公司，例如：中国移动" value={name} maxLength={60} {...plain} onChange={e=>setName(e.target.value)} onBlur={()=>onSaveTarget(name.trim(),role.trim())}/>
   <input aria-label="目标职位" placeholder="目标职位，例如：算法工程师" value={role} maxLength={40} {...plain} onChange={e=>setRole(e.target.value)} onBlur={()=>onSaveTarget(name.trim(),role.trim())}/>
  </div>
  <label className="company-jd">招聘信息（从公司招聘页复制该岗位的职责、要求等，粘贴到这里）
   <textarea aria-label="粘贴招聘信息" rows={5} maxLength={20000} value={jd} {...plain} placeholder="粘贴岗位职责、任职要求、加分项……" onChange={e=>{setJd(e.target.value);setNotice('');}}/></label>
  <div className="company-row">
   <button className="btn" disabled={!jdDirty} onClick={()=>{onSaveTarget(name.trim(),role.trim(),jd.trim());setNotice(jd.trim()?`已保存 ${jd.trim().length} 字，作为本会话岗位JD（替换原JD）`:'已清空岗位JD');}}>保存招聘信息</button>
   <span className="dim">{notice||(company.jdText?`当前岗位JD：${company.jdName??''} · ${company.jdText.length}字`:'尚未保存招聘信息')}</span>
  </div>
  <div className="company-row">
   <button className="btn" disabled={busy||!name.trim()} onClick={()=>{setBusy(true);setError('');if(jdDirty)onSaveTarget(name.trim(),role.trim(),jd.trim());void onResearch(name.trim(),role.trim(),jd.trim()).catch(e=>setError(cleanError(e))).finally(()=>setBusy(false));}}>{busy?'正在联网整理…':company.brief?'重新联网搜索':'联网搜索公司并整理'}</button>
   {company.brief&&<button className="btn btn-sm" disabled={busy} onClick={onClear}>清除公司资料</button>}
  </div>
  <p className="dim">联网只发送公司名和职位去搜索；整理时会附上已保存的招聘信息，用来写“面试切入点”。不发送简历和项目资料。问到公司、文化、行业、岗位或提到公司名/职位名时，两家回答自动带上公司资料、职位和招聘信息，不额外等待。</p>
  {error&&<p role="alert">{error}</p>}
  {company.brief&&<details><summary>已整理：{company.name}{company.at?' · '+new Date(company.at).toLocaleString():''}（{company.brief.length}字）</summary><pre>{company.brief}</pre>
   {!!company.sources?.length&&<p className="dim">来源：{company.sources.map(s=>s.title+(host(s.url)?'（'+host(s.url)+'）':'')).join('；')}</p>}</details>}
  <label><input type="checkbox" checked={webSearch} onChange={e=>onWebSearch(e.target.checked)}/> 允许 DeepSeek 在需要时自动联网搜索（由模型判断；Codex 栏不联网）</label>
 </div>;
}
export function ProjectMaterials({documents,enabled,mode,onMode,onEnabled,onImport,onRemove,onClose,company,webSearch,onWebSearch,onResearch,onClearCompany,onSaveTarget}:{company:CompanyState;webSearch:boolean;onWebSearch:(v:boolean)=>void;onResearch:(name:string,role:string,jd:string)=>Promise<void>;onClearCompany:()=>void;onSaveTarget:(name:string,role:string,jd?:string)=>void;documents:ProjectDocument[];enabled:boolean;onEnabled:(value:boolean)=>void;mode:'sections'|'full';onMode:(mode:'sections'|'full')=>void;onImport:(replace?:boolean)=>Promise<void>;onRemove:(id:string)=>void;onClose:()=>void}){
 const [selected,setSelected]=useState('');const [busy,setBusy]=useState(false);const [error,setError]=useState('');const doc=documents.find(x=>x.id===selected)??documents[0];
 return <div className="project-overlay" role="dialog" aria-label="项目资料"><section className="project-panel">
  <header><strong>项目资料</strong><button className="btn btn-sm" onClick={onClose}>关闭</button></header>
  <CompanySection company={company} webSearch={webSearch} onWebSearch={onWebSearch} onResearch={onResearch} onClear={onClearCompany} onSaveTarget={onSaveTarget}/>
  <p>资料按会话保存，独立于简历；操作立即保存，移除不删原文件。导入、预览不调用模型。</p>
  <label><input type="checkbox" checked={enabled} onChange={e=>onEnabled(e.target.checked)}/> 启用项目资料按题引用</label>
  <p className="dim">文字/语音个人题才按所选范围发给当前 AI；双答发两家，各用额度。通用题不带个人资料，截图仍仅图。关闭项目引用后，简历仍仅用于本人题。</p>
  <label>发送范围 <ProtectedSelect aria-label="项目资料发送范围" value={mode} onChange={e=>onMode(e.target.value as 'sections'|'full')}><option value="sections">相关章节（较短）</option><option value="full">匹配项目全文（原版对照）</option></ProtectedSelect></label>
  <p className="dim">全文保留匹配项目正文，上限45,000字符；超限提示，不截断。回答上方显示范围与字符数。</p>
  <button className="btn" disabled={busy} onClick={()=>{setBusy(true);setError('');void onImport().catch(e=>setError(e.message)).finally(()=>setBusy(false));}}>{busy?'正在导入…':'导入 MD（可多选）'}</button>
  <button className="btn" disabled={busy} onClick={()=>{setBusy(true);setError('');void onImport(true).catch(e=>setError(e.message)).finally(()=>setBusy(false));}}>替换全部 MD（可多选）</button>
  {error&&<p role="alert">{error}</p>}
  <div className="project-content"><nav>{!documents.length&&<p>尚未导入。可选择原版资料，并用发送范围切换全文或章节。</p>}{documents.map(d=><div key={d.id}><button className={d.id===doc?.id?'project-item is-selected':'project-item'} onClick={()=>setSelected(d.id)}>{d.title}<small>{d.text.length.toLocaleString()} 字符</small></button><button className="btn btn-sm" aria-label={'移除 '+d.title} onClick={()=>onRemove(d.id)}>移除</button></div>)}</nav>
  <article>{doc?<><h3>{doc.title}</h3><p className="dim">{doc.name} · 保存的是导入时的快照；更新文件后请重新导入，同名文件会替换旧版。</p><pre>{doc.text}</pre></>:<p>资料重点保留职责、做法、问题、结果与待核实事项。可明确提问“按我的某某项目回答：……”以指定资料。</p>}</article></div>
 </section></div>;
}
