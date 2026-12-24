import {describe,it,expect,afterEach} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {projectDocument,mergeProjectDocuments,replaceProjectDocuments,routeProjectQuestion,PROJECT_LIMITS} from '../shared/projectContext';
import {readProjectFiles} from '../electron/projectFiles';
import {buildAnswerMessages} from '../electron/llm/prompts';
import {codexContext} from '../electron/llm/codex';
import {SessionStore} from '../electron/sessions';
const wheat=projectDocument('wheat-v1','wheat.md',`# 虚构果园分割\n别名：果园项目 | COMP0000\n关键词：SVM IoU\n## 职责与事实边界\n本人负责SVM，队友负责神经网络；StandardScaler仅计划，标签待核实。\n## 架构与流程\n逐像素特征与分类。\n## 问题与处理\n本人在验证集比较SVM与随机森林，先分析误差。\n## 结果与口径\nIoU 0.7，仅抽样像素，不是全图。`);
const booking=projectDocument('booking-v1','booking.md',`# 虚构住宿平台\n别名：住宿项目 | DemoBooking\n关键词：React Hooks\n## 职责与事实边界\n本人负责React，后端事务未核实。\n## 问题与处理\nReact useEffect顺序错误，改为固定顶层调用。`);
const docs=[wheat,booking];const plan=(q:string,extra:Parameters<typeof routeProjectQuestion>[2]={})=>routeProjectQuestion(q,docs,{now:1000,...extra});
const dirs:string[]=[];afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const dir=()=>{const d=mkdtempSync(join(tmpdir(),'project-fiction-'));dirs.push(d);return d;};
describe('intent before project selection',()=>{
 it.each(['什么是SVM？','SVM是什么？','SVM和随机森林有什么区别？','请你解释一下SVM','React useEffect怎么写？','如果让你设计预订API？','什么是IoU？','Explain React Hooks','What is SVM?','你为什么认为SVM可以分类？','你的解释能详细一点吗？'])('keeps general knowledge clean: %s',q=>{expect(plan(q).kind).toBe('general');expect(plan(q).reference).toBe('');expect(plan(q).ids).toEqual([]);});
 it('selects only the explicitly named project, preserving ownership/status/metrics qualifiers',()=>{
  const result=plan('你在果园项目里为什么选SVM？');expect(result.kind).toBe('personal');expect(result.ids).toEqual(['wheat-v1']);expect(result.reference).toContain('队友负责');expect(result.reference).toContain('仅计划');expect(result.reference).toContain('待核实');expect(result.reference).not.toContain('住宿');
  const metrics=plan('你在果园项目的IoU怎么算？');expect(metrics.reference).toContain('仅抽样像素，不是全图');
 });
 it.each(['Asana API怎么调用？','Obsidian链接如何解析？','ConnectOnion为什么用REM？'])('does not treat a public tool name as personal intent: %s',q=>{const tool=projectDocument('tool','tool.md','# 集成项目\n别名：Asana | Obsidian | ConnectOnion\n## 职责与事实边界\n私有设计');expect(routeProjectQuestion(q,[tool]).reference).toBe('');expect(routeProjectQuestion(q,[tool]).kind).toBe('general');});
 it('resolves explicitly personal project pronouns even in a definition, and asks when no project is known',()=>{expect(plan('你那个项目的IoU是什么？',{topic:{ids:['wheat-v1'],at:0}}).ids).toEqual(['wheat-v1']);expect(plan('你那个项目结果怎样？').kind).toBe('clarify');});
 it('honors an explicit user request to answer from a named project',()=>{expect(plan('按我的果园项目回答：什么是IoU？').ids).toEqual(['wheat-v1']);});
 it('recognizes a named project without making every title match personal',()=>{expect(plan('介绍果园项目').ids).toEqual(['wheat-v1']);expect(plan('什么是DemoBooking？').kind).toBe('general');});
 it('can find a personal React example without a title, but a generic React question never retrieves it',()=>{expect(plan('你遇到过什么React问题？').reference).toContain('固定顶层调用');expect(plan('React有哪些问题？').reference).toBe('');});
 it('treats a personal project overview as personal, while a definition of project experience stays general',()=>{expect(plan('你有哪些项目经历？').kind).toBe('personal');expect(plan('项目经历是什么意思？').kind).toBe('general');});
 it('uses resume for self introduction and does not dump all projects',()=>{expect(plan('请你做自我介绍').kind).toBe('personal');expect(plan('请你做自我介绍').reference).toBe('');});
 it('continues a named project even if the preceding question was only transcribed',()=>{const r=plan('那你当时怎么解决的？',{priorQuestions:['你在果园项目里遇到了什么困难？']});expect(r.ids).toEqual(['wheat-v1']);});
 it('does not guess an unresolved project or use a general question as a project topic',()=>{expect(plan('这个项目呢？').kind).toBe('clarify');expect(plan('那你当时怎么解决的？',{priorQuestions:['什么是SVM？']}).kind).toBe('clarify');expect(plan('你在火星项目里做了什么？').kind).toBe('clarify');});
 it('uses a short-lived topic only when there is no intervening transcript, and rejects deleted/revised documents',()=>{
  const topic={ids:['wheat-v1'],at:0};expect(plan('那效果呢？',{topic}).ids).toEqual(['wheat-v1']);expect(plan('那效果呢？',{topic,now:180001}).kind).toBe('general');expect(plan('那效果呢？',{topic:{ids:['deleted'],at:0}}).reference).toBe('');
  expect(plan('那你当时怎么解决？',{topic,priorQuestions:['现在聊另一个问题']}).kind).toBe('clarify');
 });
 it('explicit general questions override a previous personal project',()=>{const topic={ids:['wheat-v1'],at:0};expect(plan('那SVM是什么？',{topic}).kind).toBe('general');expect(plan('什么是IoU？',{topic}).ids).toEqual([]);});
 it('asks for scope if several projects are explicitly requested without a broad overview',()=>{const third=projectDocument('third','third.md','# Third\n别名：第三项目\n## 职责与事实边界\n仅设计');expect(routeProjectQuestion('果园项目、住宿项目、第三项目分别遇到了什么？',[...docs,third]).kind).toBe('clarify');});
 it('keeps long sections whole instead of chopping off a negation/qualifier',()=>{const long=projectDocument('long','long.md','# Long\n别名：超长项目\n## 职责与事实边界\n'+('未核实。'.repeat(1000)));const r=routeProjectQuestion('你在超长项目做了什么？',[long]);expect(r.reference).toBe('');expect(r.kind).toBe('clarify');});
 it('bounds output even when several projects are eligible',()=>{const many=Array.from({length:10},(_,i)=>({...wheat,id:String(i),name:i+'.md',title:'虚构'+i}));expect(routeProjectQuestion('你做过哪些项目？',many).reference.length).toBeLessThanOrEqual(PROJECT_LIMITS.referenceChars);});
});
describe('prompt and local import boundaries',()=>{
 it.each(['segment','continuous','free'] as const)('does not forward resume/JD/project/memo/transcript for a general %s request',mode=>{
  const messages=buildAnswerMessages({mode,contextPolicy:'general',question:'什么是SVM',freeQuestion:mode==='free'?'什么是SVM':undefined,resume:'PRIVATE_RESUME',jd:'PRIVATE_JOB',memo:'PRIVATE_MEMO',background:'PRIVATE_GLOBAL',projectReference:'PRIVATE_PROJECT',recentTranscript:['PRIVATE_VOICE']});expect(JSON.stringify(messages)).not.toContain('PRIVATE_');
 });
 it('attaches only the selected section to the same prompt for both backends',()=>{const p=plan('你在果园项目的IoU怎么算？');const req={mode:'segment' as const,contextPolicy:p.kind,question:'q',recentTranscript:[],projectReference:p.reference};const a=buildAnswerMessages(req),b=buildAnswerMessages(req);expect(a).toEqual(b);expect(JSON.stringify(a)).toContain('抽样像素');expect(JSON.stringify(a)).not.toContain('住宿');});
 it('keeps clarification requests free of personal material',()=>{const a=buildAnswerMessages({mode:'segment',contextPolicy:'clarify',question:'哪个项目',resume:'PRIVATE',projectReference:'PRIVATE',recentTranscript:[]});expect(JSON.stringify(a)).not.toContain('PRIVATE');expect(JSON.stringify(a)).toContain('不猜测');});
 it('imports multiple selected Markdown files without changing a resume, and same-name replacement changes revision',()=>{
  const d=dir();const a=join(d,'a.md'),b=join(d,'b.markdown');writeFileSync(a,wheat.text);writeFileSync(b,booking.text);const loaded=readProjectFiles([a,b]);expect(loaded).toHaveLength(2);expect(loaded[0].aliases).toContain('果园项目');writeFileSync(a,wheat.text+'\n更新');const merged=mergeProjectDocuments(loaded,readProjectFiles([a]));expect(merged).toHaveLength(2);expect(merged[0].id).not.toBe(loaded[0].id);
  const store=new SessionStore(join(d,'session.json'));store.save({currentId:'one',sessions:[{id:'one',name:'虚构',createdAt:0,turns:[],resumeText:'保留虚构简历',projectContextEnabled:true,projectDocuments:merged},{id:'two',name:'另一个',createdAt:0,turns:[]}]});const result=store.load();expect(result.sessions[0].resumeText).toBe('保留虚构简历');expect(result.sessions[0].projectDocuments).toHaveLength(2);expect(result.sessions[1].projectDocuments).toBeUndefined();
 });
 it('rejects empty, binary, unsupported, oversized and directory inputs without fetching links',()=>{
  const d=dir();for(const [name,text] of [['empty.md',''],['binary.md','x\0y'],['file.pdf','x'],['huge.md','x'.repeat(400001)]]){const p=join(d,name);writeFileSync(p,text);expect(()=>readProjectFiles([p])).toThrow();}const folder=join(d,'folder.md');mkdirSync(folder);expect(()=>readProjectFiles([folder])).toThrow();
  const p=join(d,'links.md');writeFileSync(p,'# Link\nhttps://example.invalid/private\n![x](/private/no-read.png)');expect(readProjectFiles([p])[0].text).toContain('example.invalid');
 });
 it('enforces batch and combined size limits atomically',()=>{expect(()=>readProjectFiles(Array.from({length:21},()=>'/never-open.md'))).toThrow('20');expect(()=>mergeProjectDocuments([],Array.from({length:21},(_,i)=>({...wheat,id:String(i),name:i+'.md'})))).toThrow();expect(()=>mergeProjectDocuments([],Array.from({length:3},(_,i)=>({...wheat,id:String(i),name:i+'.md',text:'x'.repeat(100000)})))).toThrow();});
});

describe('original project text comparison',()=>{
 const originalText='# Original course project\n## 职责与事实边界\n个人负责机器学习，团队还比较传统segmentation与深度学习。\n## 原版完整正文\n'+'原版细节，不得用摘要代替。'.repeat(700)+'\nFINAL_ORIGINAL_MARKER';
 const full=projectDocument('original','COMP0000-original.md',originalText);
 it('preserves the complete matching document, including its end beyond the old 3600 budget',()=>{const p=routeProjectQuestion('你在COMP0000项目里为什么用机器学习？',[full],{fullText:true});expect(p.fullText).toBe(true);expect(p.reference).toContain(originalText);expect(p.reference).toContain('FINAL_ORIGINAL_MARKER');expect(p.reference.length).toBeGreaterThan(3600);expect(p.label).toContain('全文参考');});
 it('does not mix full-text answer history with a sections-mode context key',()=>{const q='你在COMP0000项目里做了什么？';expect(routeProjectQuestion(q,[full],{fullText:true}).key).not.toBe(routeProjectQuestion(q,[full]).key);});
 it('keeps a general question clean even in full mode',()=>{const p=routeProjectQuestion('什么是SVM？',[full],{fullText:true});expect(p.kind).toBe('general');expect(p.reference).toBe('');expect(p.fullText).toBeUndefined();});
 it('rejects an oversized whole document instead of sending only its beginning',()=>{const huge=projectDocument('big','COMP0000-big.md','# Big\n'+('x'.repeat(PROJECT_LIMITS.fullReferenceChars)));const p=routeProjectQuestion('你在COMP0000项目做了什么？',[huge],{fullText:true});expect(p.kind).toBe('clarify');expect(p.reference).toBe('');expect(p.label).toContain('全文超出');});
 it('retains the complete text in both DeepSeek messages and Codex base instructions',()=>{const plan=routeProjectQuestion('你在COMP0000项目里为何选型？',[full],{fullText:true});const msgs=buildAnswerMessages({mode:'segment',contextPolicy:plan.kind,projectReference:plan.reference,projectFullText:plan.fullText,recentTranscript:[],question:'q'});expect(JSON.stringify(msgs)).toContain('FINAL_ORIGINAL_MARKER');expect(codexContext(msgs).instructions).toContain(originalText);expect(JSON.stringify(msgs)).toContain('传统segmentation与深度学习');});
 it('rejects an over-budget full prompt explicitly rather than silently clipping at 3600',()=>{expect(()=>buildAnswerMessages({mode:'free',contextPolicy:'personal',projectFullText:true,projectReference:'x'.repeat(45001),recentTranscript:[]})).toThrow('未截断');});
 it('replaces the batch without old summary bodies, while retaining aliases for the same course',()=>{const originals=[full];const replaced=replaceProjectDocuments([wheat,booking],originals);expect(replaced).toHaveLength(1);expect(replaced[0].text).toBe(originalText);expect(replaced[0].aliases).toContain('果园项目');expect(replaced[0].text).not.toContain('IoU 0.7');expect(routeProjectQuestion('你在果园项目做了什么？',replaced,{fullText:true}).reference).toContain('FINAL_ORIGINAL_MARKER');});
 it('persists full mode as a session preference and leaves the resume intact',()=>{const store=new SessionStore(join(dir(),'sessions.json'));store.save({currentId:'full',sessions:[{id:'full',name:'fixture',createdAt:0,turns:[],projectDocuments:[full],projectContextEnabled:true,projectReferenceMode:'full',resumeText:'原简历保留'}]});const s=store.load().sessions[0];expect(s.projectReferenceMode).toBe('full');expect(s.projectDocuments?.[0].text).toBe(originalText);expect(s.resumeText).toBe('原简历保留');});
});


describe('natural personal project phrasing regression',()=>{
 const original=projectDocument('orchard-original','COMP0000-original.md','# 果园分割原版\n## 职责与事实边界\n本人负责机器学习，团队比较传统segmentation和深度学习。\n## 全文\n'+'原文保留。'.repeat(800)+'ORIGINAL_PERSONAL_END');
 const stored={...original,aliases:[...original.aliases,'果园项目']};
 it.each(['详细的解释一下你的果园项目，你做了些什么？','在果园的这个项目中，你为什么选择了机器学习，而不是其他的两种方法？','请解释一下您在果园项目中主要做了哪些工作？','我的果园项目里，SVM是什么作用？','你负责的果园项目，你完成了些什么？'])('sends the named whole project for: %s',q=>{
  const p=routeProjectQuestion(q,[stored,booking],{fullText:true});expect(p.kind).toBe('personal');expect(p.ids).toEqual(['orchard-original']);expect(p.reference).toContain(original.text);expect(p.reference).toContain('ORIGINAL_PERSONAL_END');
 });
 it.each(['什么是机器学习？','你能解释一下SVM和深度学习的区别吗？','你觉得传统segmentation方法怎么样？','机器学习在果园图像中的原理是什么？'])('does not attach personal projects to general explanations: %s',q=>{expect(routeProjectQuestion(q,[stored,booking],{fullText:true}).kind).toBe('general');});
 it('asks to identify a missing personal project instead of claiming a general response',()=>{const p=routeProjectQuestion('详细解释一下你的火星项目，你做了些什么？',[stored,booking],{fullText:true});expect(p.kind).toBe('clarify');expect(p.reference).toBe('');});
});
describe('example requests use real projects first, else a labelled constructed example',()=>{
 it.each(['举个例子说说你怎么处理团队分歧','能举例说明一下吗？','讲一次你解决困难的经历','Give me an example of handling pressure','Tell me about a time you failed'])('never refuses or clarifies: %s',q=>{const r=plan(q);expect(r.kind).toBe('personal');expect(r.example).toBe(true);});
 it('picks the matched project when the example mentions its terms',()=>{const r=plan('举个例子，你用React遇到的问题');expect(r.ids).toEqual(['booking-v1']);expect(r.reference).toContain('固定顶层调用');expect(r.label).toContain('虚构住宿平台');});
 it('falls back to a bounded overview of all projects when nothing matches',()=>{const r=plan('举个例子说说你怎么处理团队分歧');expect(r.reference.length).toBeLessThanOrEqual(PROJECT_LIMITS.referenceChars);expect(r.label).toContain('构造示例');});
 it('keeps the previous project for “那你举个例子”',()=>{expect(plan('那你举个例子',{priorQuestions:['你在果园项目里遇到了什么困难？']}).ids).toEqual(['wheat-v1']);expect(plan('那你举个例子',{topic:{ids:['wheat-v1'],at:0}}).ids).toEqual(['wheat-v1']);});
 it('uses full text in full mode for a matched project',()=>{const r=plan('举个例子，你在果园项目里怎么分析误差',{fullText:true});expect(r.fullText).toBe(true);expect(r.reference).toContain('【项目原文：虚构果园分割');});
 it('keeps “举例说明什么是X” general and private-free',()=>{const r=plan('举例说明什么是SVM');expect(r.kind).toBe('general');expect(r.reference).toBe('');});
 it('prompt allows a constructed example only on the example path, and the marker is parsed for display',async()=>{
  const {splitConstructed,CONSTRUCTED_MARK}=await import('../shared/answerPresentation');
  const ex=JSON.stringify(buildAnswerMessages({mode:'segment',contextPolicy:'personal',projectExample:true,question:'举个例子',recentTranscript:[]}));expect(ex).toContain(CONSTRUCTED_MARK);expect(ex).not.toContain('缺少依据时明确说资料未提供');
  const normal=JSON.stringify(buildAnswerMessages({mode:'segment',contextPolicy:'personal',question:'你在果园项目做了什么',recentTranscript:[]}));expect(normal).not.toContain(CONSTRUCTED_MARK);expect(normal).toContain('缺少依据时明确说资料未提供');
  expect(splitConstructed('【构造示例】\n我在一次课程项目中…')).toEqual({constructed:true,body:'我在一次课程项目中…'});expect(splitConstructed('[Constructed example] In one project…').constructed).toBe(true);expect(splitConstructed('我负责SVM')).toEqual({constructed:false,body:'我负责SVM'});
 });
});
