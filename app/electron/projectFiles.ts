import {readFileSync,statSync} from 'node:fs';
import {basename,extname} from 'node:path';
import {createHash} from 'node:crypto';
import {projectDocument,mergeProjectDocuments,type ProjectDocument,PROJECT_LIMITS} from '../shared/projectContext';
/** Read only explicitly selected local Markdown files. No links, OCR, AI or prewarm. */
export function readProjectFiles(paths:string[]):ProjectDocument[]{
 if(paths.length>PROJECT_LIMITS.files)throw new Error('一次最多导入20份MD');
 const docs=paths.map(path=>{
  if(!['.md','.markdown'].includes(extname(path).toLowerCase())||!statSync(path).isFile()||statSync(path).size>400000)throw new Error('仅支持不超过400KB的Markdown文件');
  const text=readFileSync(path,'utf8');if(text.includes('\0'))throw new Error('资料不是有效文本');
  const name=basename(path);return projectDocument(createHash('sha256').update(name+'\n'+text).digest('hex').slice(0,24),name,text);
 });return mergeProjectDocuments([],docs);
}
