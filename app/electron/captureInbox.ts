import {constants,closeSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,readdirSync,unlinkSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {pngDataUrl,MAX_SCREENSHOT_BYTES} from './macScreenshot';
export type CaptureSource='sck-window'|'sck-display'|'apple-native';
const NAME=/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.mccapture$/;
const MAX_TICKET=MAX_SCREENSHOT_BYTES*4/3+4096;
const TTL=120000;
export function privateDirectory(path:string):void {
  mkdirSync(path,{recursive:true,mode:0o700});
  const st=lstatSync(path);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)!==0)throw new Error('截图交接目录权限异常');
}
function secureJson(path:string,max:number):unknown {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const st=fstatSync(fd);if(!st.isFile()||st.uid!==process.getuid?.()||(st.mode&0o077)!==0||st.nlink!==1||st.size>max)throw new Error('截图交接文件不安全');return JSON.parse(readFileSync(fd,'utf8'));}
  finally{closeSync(fd);}
}
export class CaptureInbox {
  constructor(readonly root:string,private readonly recipientPID=process.pid){}
  private atomic(name:string,value:unknown):void {
    privateDirectory(this.root);const temp=join(this.root,randomUUID()+'.tmp');
    try{writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:'wx'});renameSync(temp,join(this.root,name));}finally{try{unlinkSync(temp);}catch{}}
  }
  configure(nativeEnabled:boolean):void{this.atomic('control.json',{version:1,nativeEnabled});}
  companionNativeReady(now=Date.now()):boolean {
    try{privateDirectory(this.root);const v=secureJson(join(this.root,'status.json'),2048) as any;
      return v?.version===1&&v.nativeReady===true&&Number.isFinite(v.at)&&now-v.at>=-1000&&now-v.at<3500;
    }catch{return false;}
  }
  /** Tickets are one-shot. No startup replay after TTL, no arbitrary path reads. */
  next(now=Date.now()):{id:string;image:string;source:CaptureSource}|undefined {
    privateDirectory(this.root);
    const files=readdirSync(this.root).filter(n=>NAME.test(n)).slice(0,8);
    for(const name of files){const path=join(this.root,name),id=NAME.exec(name)![1];
      try{
        const v=secureJson(path,MAX_TICKET) as any;
        if(v?.version!==1||v.id!==id||v.recipientPID!==this.recipientPID||!Number.isFinite(v.createdAt)||now-v.createdAt< -1000||now-v.createdAt>TTL||!['sck-window','sck-display','apple-native'].includes(v.source))throw new Error('截图票据无效或已过期');
        const image=pngDataUrl('data:image/png;base64,'+v.png);unlinkSync(path);
        return{id,image,source:v.source};
      }catch{try{unlinkSync(path);}catch{}this.receipt(id,'rejected');}
    }
    return undefined;
  }
  receipt(id:string,status:'accepted'|'rejected'):void {
    if(!NAME.test(id+'.mccapture'))throw new Error('无效截图ID');this.atomic(id+'.receipt',{version:1,id,status,at:Date.now()});
  }
}
