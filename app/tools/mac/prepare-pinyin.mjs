import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const fs=require('node:fs'),ts=require(process.cwd()+'/node_modules/typescript'),crypto=require('node:crypto');
const original=fs.readFileSync('resources/pinyin/vendor/google_pinyin_dict_utf8_55320.ts');
if(crypto.createHash('sha1').update(Buffer.concat([Buffer.from('blob '+original.length+'\0'),original])).digest('hex')!=='05222277786bb929d00cf2a4f25cd9120e872ae9')throw Error('source hash mismatch');
const source=original.toString('utf8');const ast=ts.createSourceFile('data.ts',source,ts.ScriptTarget.ES2022,true);let init;
for(const stmt of ast.statements)if(ts.isVariableStatement(stmt))for(const dec of stmt.declarationList.declarations)if(dec.name.getText(ast)==='dict')init=dec.initializer;
if(!init||!ts.isObjectLiteralExpression(init))throw Error('expected literal');const raw=JSON.parse(init.getText(ast)),out={};
for(const [key,items] of Object.entries(raw)){
 if(!/^[a-z]+$/.test(key)||key.length>80||!Array.isArray(items))throw Error('invalid key');
 const sorted=items.filter(x=>typeof x.w==='string'&&x.w.length>0&&x.w.length<=40&&Number.isFinite(x.f)&&x.f>=0).sort((a,b)=>b.f-a.f);out[key]=[...new Map(sorted.map(x=>[x.w,{w:x.w,f:x.f}])).values()].slice(0,128);
}
fs.writeFileSync('resources/pinyin/dictionary.json',JSON.stringify(out));const b=fs.readFileSync('resources/pinyin/dictionary.json');fs.writeFileSync('resources/pinyin/manifest.json',JSON.stringify({sourceCommit:'ee505cf7bab43cf70dcc2540579027aea432f28a',sourceGitBlob:'05222277786bb929d00cf2a4f25cd9120e872ae9',format:1,keys:Object.keys(out).length,maxPerKey:128,bytes:b.length,sha256:crypto.createHash('sha256').update(b).digest('hex')},null,2));console.log(fs.readFileSync('resources/pinyin/manifest.json','utf8'));
