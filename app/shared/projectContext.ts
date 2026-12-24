/** Local, bounded project selection. No network, embeddings or model calls. */
export interface ProjectDocument { id:string; name:string; title:string; aliases:string[]; text:string; }
export interface ProjectTopic { ids:string[]; at:number; }
export type ContextKind='general'|'personal'|'clarify';
export interface ProjectPlan { kind:ContextKind; key:string; label:string; reference:string; ids:string[]; topic?:ProjectTopic; fullText?:boolean; example?:boolean; }
export const PROJECT_LIMITS={files:20,fileChars:100000,totalChars:220000,referenceChars:3600,fullReferenceChars:45000};
const norm=(s:string)=>s.toLowerCase().replace(/\s+/g,' ').trim();
const personal=/(简历|自我介绍|介绍.{0,4}(你|您|我)自己|本人|我的(项目|课题|经历|背景|职责|工作)|我(做过|负责)|你(们)?(在|做过|做的|负责|当时|之前|遇到|经历|参与|用过|使用过)|你(们)?(那个项目|这个项目|项目)|你(们)?的(项目|课题|经历|工作|职责|简历|角色)|您(的项目|在|做过|负责)|你为什么.{0,8}(离职|应聘|加入)|按(我|你)的?.{0,40}(项目|课题|资料)|结合(我|你).{0,20}(经历|项目|简历)|your (project|experience|work|role)|tell me about yourself|you (work|worked|implement|implemented|choose|chose|build|built))/i;
// Possession may contain the project name; a location phrase may precede the speaker.
const personalProject=/(?:我|你|您)的[^，。？！?\n]{0,24}(?:项目|课题|作业)|在[^，。？！?\n]{1,30}(?:项目|课题)(?:中|里|里面)[^。？！?\n]{0,30}(?:你|您|我)|(?:你|您)(?:具体|主要|都|实际)?(?:做了|完成了|负责了|实现了|参与了)/;
const isPersonal=(q:string)=>personal.test(q)||personalProject.test(q);
const projectAsk=/(项目|课题|作业|实验|选型|负责|遇到|难点|结果|效果|指标|为什么|怎么|如何|介绍|project|coursework|why|how)/i;
const genericDefinition=/(什么是|是什么|什么叫|是什么意思|解释|定义|区别|对比|原理|怎么(写|用)|如何(写|使用)|what is|what are|define|difference between|explain)/i;
const followup=/^(那|那么|然后|后来|当时|这个|该|它|你当时|你是怎么|你那个|你这个|还有|what about|and |then |how did you|why did you|为什么呢|效果呢|结果呢)/i;
// Requests for a concrete example/experience: answered from the most relevant real project, else a labelled constructed example.
export const exampleAsk=/(举.{0,4}例|例子|案例|实例|(讲|说|分享|描述|谈)(一下)?(一次|一个|个|一段).{0,24}(经历|经验|故事|情况|时候|场景)|有没有.{0,16}(经历|经验)|give (me )?(an? )?example|for (example|instance)|tell me about a time|describe a (time|situation)|share (an? )?(example|experience))/i;
const exampleDefinition=/(什么是|是什么|什么叫|原理|定义|区别|what is|what are|define|difference between)/i;
export const isExampleAsk=(q:string)=>exampleAsk.test(q)&&!(exampleDefinition.test(q)&&!isPersonal(q));
const selfIntro=/(自我介绍|介绍.{0,4}(你|您|我)自己|tell me about yourself)/i;
const overview=/(做过哪些|有哪些项目|项目经历|介绍.{0,4}项目|projects have you|your projects)/i;
const terms=(s:string):string[]=>{const n=norm(s);return [...new Set([...(n.match(/[a-z][a-z0-9+#.-]{1,}/g)??[]),...(n.match(/[\u3400-\u9fff]{2,}/g)??[]).flatMap(x=>Array.from({length:Math.max(0,x.length-1)},(_,i)=>x.slice(i,i+2)))])].filter(x=>!['项目','什么','怎么','如何','一下','你在','这个','你的','我们','介绍','时候','可以','问题'].includes(x));};
const score=(q:string,text:string)=>terms(q).reduce((n,t)=>n+(norm(text).includes(t)?(t.length>2?3:1):0),0);
export function projectDocument(id:string,name:string,text:string):ProjectDocument {
 const value=text.replace(/\r\n?/g,'\n').trim();if(!value||value.length>PROJECT_LIMITS.fileChars)throw new Error('资料为空或超过单文件10万字符限制');
 const title=(value.match(/^#\s+(.+)$/m)?.[1]??name.replace(/\.(md|markdown)$/i,'')).trim().slice(0,120);
 const declared=value.match(/^别名[：:]\s*(.+)$/m)?.[1].split(/[|｜,，;；、]/).map(x=>x.trim()).filter(x=>x.length>=2&&x.length<=60)??[];
 const course=((title+' '+name).match(/COMP\d{4}/gi)??[]);
 return {id,name,title,aliases:[...new Set([title,...course,...declared])].slice(0,24),text:value};
}
export function mergeProjectDocuments(existing:ProjectDocument[],incoming:ProjectDocument[]):ProjectDocument[] {
 const docs=[...existing];for(const doc of incoming){const index=docs.findIndex(x=>x.name===doc.name);if(index<0)docs.push(doc);else docs[index]=doc;}
 if(docs.length>PROJECT_LIMITS.files||docs.reduce((n,d)=>n+d.text.length,0)>PROJECT_LIMITS.totalChars)throw new Error('最多20份项目资料、合计22万字符；请先移除旧资料或导入精简版');return docs;
}
export function replaceProjectDocuments(existing:ProjectDocument[],incoming:ProjectDocument[]):ProjectDocument[]{
 return mergeProjectDocuments([],incoming).map(doc=>{
  const target=norm(doc.title+' '+doc.name);const same=existing.filter(old=>old.aliases.some(a=>a.length>=3&&target.includes(norm(a))));
  return {...doc,aliases:[...new Set([...doc.aliases,...same.flatMap(x=>x.aliases)])].slice(0,40)};
 });
}
export function projectSections(doc:ProjectDocument):{heading:string;text:string}[]{
 const out:{heading:string;text:string}[]=[];let heading='项目概况';let lines:string[]=[];
 const flush=()=>{const text=lines.join('\n').trim();if(text)out.push({heading,text});lines=[];};
 for(const line of doc.text.split('\n')){const match=line.match(/^##\s+(.+)$/);if(match){flush();heading=match[1];}else if(!/^#\s|^别名[：:]|^关键词[：:]|^来源[：:]/.test(line))lines.push(line);}flush();return out;
}
function matched(q:string,docs:ProjectDocument[]){const mention=norm(q).replace(/(?:的)?(?:这个|那个|这一个|那一个)(?=项目|课题)/g,'');return docs.filter(d=>d.aliases.some(a=>mention.includes(norm(a))));}
function selectReference(docs:ProjectDocument[],q:string,broad:boolean):string {
 let remaining=PROJECT_LIMITS.referenceChars;const blocks:string[]=[];
 for(const doc of docs){
  const sections=projectSections(doc);const boundaries=sections.filter(s=>/(事实边界|职责与状态|资料边界|核实状态)/.test(s.heading));
  const must=boundaries.map(s=>`## ${s.heading}\n${s.text}`);const prefix=`【项目资料：${doc.title}；来源：${doc.name}】\n`;
  if(prefix.length+must.join('\n').length+40>remaining)continue;
  let body=must.join('\n');const candidates=sections.filter(s=>!boundaries.includes(s)).map((s,i)=>({s,i,rank:score(q,s.heading+'\n'+s.text)+(/问题|难点|挑战|解决/.test(q)&&/问题|处理|难点/.test(s.heading)?15:0)+(/结果|效果|指标|成绩|iou|f1/i.test(q)&&/结果|口径/.test(s.heading)?15:0)})).sort((a,b)=>b.rank-a.rank||a.i-b.i);
  let taken=0;const budget=Math.min(remaining-prefix.length-25,broad?750:docs.length>1?1600:3400);
  for(const {s} of candidates){const chunk=`\n## ${s.heading}\n${s.text}`;if(body.length+chunk.length>budget)continue;body+=chunk;if(++taken>=(broad?1:3))break;}
  if(!body.trim())continue;const block=prefix+body+'\n【资料结束】';blocks.push(block);remaining-=block.length+2;
 }
 return blocks.join('\n\n');
}
export interface RouteOptions{topic?:ProjectTopic;priorQuestions?:string[];now?:number;fullText?:boolean;
 /** project ids referenced by the most recent answered turns (last ~5 Q&A), newest first wins */
 recent?:{ids:string[]};}
// Anaphora that ties a question to what was just discussed; plain "你" additionally needs a term found in that project.
const strongCue=/(其中|里面|这里面|这里|刚才|刚刚|上面|前面|之前说|你说的|你提到|提到的|这个|那个|这些|那些|当时|用的|采用的|选的|这一步|这部分|那部分)/;
const youCue=/(你|您|you)/i;
function recentProject(q:string,docs:ProjectDocument[],recent:RouteOptions['recent'],hasPersonal:boolean):ProjectDocument[]{
 if(!recent?.ids.length)return [];const found=docs.filter(d=>recent.ids.includes(d.id));if(!found.length||found.length>2)return [];
 const strong=strongCue.test(q);const termHit=found.some(d=>score(q,d.text)>=3);
 if(genericDefinition.test(q)&&!hasPersonal&&!strong)return [];
 return strong||(youCue.test(q)&&termHit)?found:[];
}
/** Company/culture/industry questions (or naming the target company) get the session's company brief. */
const companyAsk=/(岗位|职位|这份工作|这个工作|这个角色|胜任|贵司|贵公司|我们公司|你们公司|咱们公司|公司|企业|集团|行业|文化|价值观|使命|愿景|竞争对手|战略|为什么.{0,6}(选择|来|加入|应聘|投递|想做)|our company|this company|culture|values|industry|why (do you want to )?(join|work (here|for us)))/i;
export function companyRelevant(q:string,name?:string,role?:string):boolean{
 const n=(name??'').trim();const r=(role??'').trim();if(!n&&!r)return false;
 if(r&&r.length>=2&&norm(q).includes(norm(r)))return true;
 if(!n)return companyAsk.test(q);
 const core=n.replace(/(股份有限公司|有限责任公司|有限公司|集团公司|集团|公司|科技|技术|通信|股份)$/,'');
 return companyAsk.test(q)||norm(q).includes(norm(n))||(core.length>=2&&norm(q).includes(norm(core)));
}
function routeExample(q:string,docs:ProjectDocument[],options:RouteOptions,now:number):ProjectPlan {
 let selected=matched(q,docs);
 if(!selected.length&&options.recent?.ids.length&&/(那|这个|那个|刚才|其中|里面|这方面|这块)/.test(q))selected=docs.filter(d=>options.recent!.ids.includes(d.id)).slice(0,2);
 if(!selected.length){const previous=options.priorQuestions?.at(-1);const found=previous?matched(previous,docs):[];
  if(found.length===1)selected=found;
  else if(!previous&&options.topic&&now-options.topic.at>=0&&now-options.topic.at<=180000)selected=docs.filter(d=>options.topic!.ids.includes(d.id));}
 if(!selected.length){const ranked=docs.map(d=>({doc:d,n:score(q,d.text)})).filter(x=>x.n>=3).sort((a,b)=>b.n-a.n);
  if(ranked.length)selected=ranked[1]&&ranked[1].n>=ranked[0].n-2?ranked.slice(0,2).map(x=>x.doc):[ranked[0].doc];}
 selected=selected.slice(0,2);
 if(options.fullText&&selected.length){
  const reference=selected.map(doc=>`【项目原文：${doc.title}；来源：${doc.name}】\n${doc.text}\n【原文结束】`).join('\n\n');
  if(reference.length<=PROJECT_LIMITS.fullReferenceChars){const ids=selected.map(d=>d.id);return {kind:'personal',example:true,fullText:true,key:'example:full:'+ids.slice().sort().join('|'),ids,reference,label:'举例题 · 全文参考：'+selected.map(d=>d.title).join('、'),topic:ids.length===1?{ids,at:now}:undefined};}
 }
 // No direct match: a bounded overview of every project lets the model pick the closest real one.
 const pool=selected.length?selected:docs;const reference=selectReference(pool,q,!selected.length);
 const ids=reference?pool.filter(d=>reference.includes(`来源：${d.name}】`)).map(d=>d.id):[];
 const label=selected.length&&ids.length?'举例题 · 参考：'+pool.filter(d=>ids.includes(d.id)).map(d=>d.title).join('、'):'举例题 · 资料无直接对应，可能为构造示例';
 return {kind:'personal',example:true,key:'example:'+(selected.length?ids.slice().sort().join('|'):'overview'),ids,reference,label,topic:selected.length&&ids.length===1?{ids,at:now}:undefined};
}
export function routeProjectQuestion(q:string,docs:ProjectDocument[],options:RouteOptions={}):ProjectPlan {
 const now=options.now??Date.now();
 if(isExampleAsk(q))return routeExample(q,docs,options,now);let selected=matched(q,docs);const hasPersonal=isPersonal(q);const broad=selfIntro.test(q)||overview.test(q);
 let kind:ContextKind='general';
 // Explicit definitions stay general unless the current question ties them to personal work.
 const explicit=selected.length>0&&projectAsk.test(q)&&/(项目|课题|作业|实验|comp\d{4})/i.test(q)&&!(!hasPersonal&&genericDefinition.test(q));
 if(hasPersonal||explicit||(broad&&!genericDefinition.test(q)))kind='personal';
 if(!selected.length&&followup.test(q)&&(!genericDefinition.test(q)||hasPersonal)){
  const priors=options.priorQuestions??[];
  // Only the immediately preceding clear project context may resolve a short follow-up.
  const previous=priors.at(-1);
  if(previous){const found=matched(previous,docs);if(found.length===1&&(isPersonal(previous)||projectAsk.test(previous))&&!(!isPersonal(previous)&&genericDefinition.test(previous))){selected=found;kind='personal';}}
  else if(options.topic&&now-options.topic.at>=0&&now-options.topic.at<=180000){selected=docs.filter(d=>options.topic!.ids.includes(d.id));if(selected.length===options.topic.ids.length&&selected.length)kind='personal';}
 }
 if(!selected.length){const found=recentProject(q,docs,options.recent,hasPersonal);if(found.length){selected=found;kind='personal';}}
 if(!selected.length&&followup.test(q)&&(/这个项目|那个项目|该项目|你当时|当时怎么|你是怎么(解决|处理|实现)|how did you/i.test(q)))return {kind:'clarify',key:'clarify',label:'缺少项目上文 · 请说明项目名称',reference:'',ids:[]};
 if(kind==='personal'&&!selected.length&&!selfIntro.test(q)){
  const ranked=docs.map(d=>({doc:d,n:score(q,d.text)})).filter(x=>x.n>=3).sort((a,b)=>b.n-a.n);
  if(overview.test(q))selected=ranked.length?ranked.slice(0,3).map(x=>x.doc):docs.slice(0,5);
  else if(!/项目|课题|作业|project/i.test(q)&&/react|svm|sql|flask|python|api|机器学习|数据库/i.test(q)&&ranked.length)selected=ranked.slice(0,2).map(x=>x.doc);
  else if(/项目|课题|作业|project/i.test(q)){
   if(ranked.length&&ranked[0].n>=5&&(!ranked[1]||ranked[0].n>=ranked[1].n+3))selected=[ranked[0].doc];
   else return {kind:'clarify',key:'clarify',label:'项目不明确 · 请说明项目名称',reference:'',ids:[]};
  }
 }
 if(kind==='general')return {kind,key:'general',label:'通用回答 · 未引用个人资料',reference:'',ids:[]};
 if(selected.length>2&&!broad)return {kind:'clarify',key:'clarify',label:'涉及多个项目 · 请明确本题范围',reference:'',ids:[]};
 if(options.fullText&&selected.length){
  const reference=selected.map(doc=>`【项目原文：${doc.title}；来源：${doc.name}】\n${doc.text}\n【原文结束】`).join('\n\n');
  if(reference.length>PROJECT_LIMITS.fullReferenceChars)return {kind:'clarify',key:'clarify',label:'全文超出单次范围 · 请指定一个项目或改用章节',reference:'',ids:[]};
  const ids=selected.map(doc=>doc.id);
  return {kind:'personal',key:'full:'+ids.slice().sort().join('|'),ids,reference,fullText:true,label:'全文参考：'+selected.map(d=>d.title).join('、')+' · '+selected.reduce((n,d)=>n+d.text.length,0).toLocaleString()+'字符',topic:ids.length===1?{ids,at:now}:undefined};
 }
 const reference=selectReference(selected,q,broad);
 const ids=reference?selected.filter(d=>reference.includes(`来源：${d.name}】`)).map(d=>d.id):[];
 if(selected.length&&!reference)return {kind:'clarify',key:'clarify',label:'相关章节过长 · 请导入精简资料',reference:'',ids:[]};
 return {kind:'personal',key:ids.length?ids.slice().sort().join('|'):'resume',ids,reference,label:ids.length?'参考：'+selected.filter(d=>ids.includes(d.id)).map(d=>d.title).join('、'):'本人经历 · 参考已导入简历',topic:ids.length===1?{ids,at:now}:undefined};
}
