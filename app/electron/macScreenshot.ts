import {spawn, execFile, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {getResourceRoot} from './resourcePaths';
export const MAX_SCREENSHOT_BYTES=12*1024*1024;
export function pngDataUrl(value: unknown): string {
  if(typeof value!=='string' || value.length>MAX_SCREENSHOT_BYTES*4/3+128 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('仅支持不超过 12 MiB 的 PNG 截图');
  const data=Buffer.from(value.slice(value.indexOf(',')+1),'base64');
  if(data.length>MAX_SCREENSHOT_BYTES || data.length<24 || data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' || data.toString('ascii',12,16)!=='IHDR')throw new Error('截图 PNG 无效');
  const width=data.readUInt32BE(16),height=data.readUInt32BE(20);
  if(!width||!height||width*height>40000000)throw new Error('截图尺寸超过上限');
  return value;
}
/** One-shot main-process vault: no renderer image body, no disk persistence. */
export class ScreenshotVault {
  private timer?:ReturnType<typeof setTimeout>;
  private pending?: {id:string;image:string;expires:number};
  put(image:string,now=Date.now()):string { this.clear();const id=randomUUID();this.timer=setTimeout(()=>this.clear(),30000);this.timer.unref();this.pending={id,image:pngDataUrl(image),expires:now+30000};return id; }
  take(id:string,now=Date.now()):string { const value=this.pending;this.clear();if(!value||value.id!==id||value.expires<now)throw new Error('截图已过期，请重新截图。');return value.image; }
  clear():void {clearTimeout(this.timer);this.timer=undefined;this.pending=undefined;}
}
export class MacScreenshotHost {
  private child?:ChildProcessWithoutNullStreams;
  status='尚未启用';
  constructor(private onImage:(image:string)=>void,private onStatus:(message:string)=>void,private executable=join(getResourceRoot(),'native','ScreenshotBridge')){}
  async permission(request=false):Promise<boolean>{
    return new Promise(resolve=>execFile(this.executable,[request?'--request':'--status'],{timeout:10000,maxBuffer:4096},(error,stdout)=>{
      try{resolve(!error&&JSON.parse(stdout).granted===true);}catch{resolve(false);}
    }));
  }
  start():void{
    this.stop();let buffer='';const child=spawn(this.executable,['--watch'],{stdio:['pipe','pipe','pipe']});this.child=child;
    const state=(text:string)=>{this.status=text;this.onStatus(text);};
    child.stdout.setEncoding('utf8');child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});
    child.stdout.on('data',(chunk:string)=>{
      if(this.child!==child)return;buffer+=chunk;
      if(buffer.length>MAX_SCREENSHOT_BYTES*4/3+4096){this.stop();state('截图服务数据超限，已停止。');return;}
      let index:number;
      while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index);buffer=buffer.slice(index+1);
        try{const value=JSON.parse(line);if(value.kind==='ready')state('已就绪：Command+Shift+3 截图复制后自动问两家');
          else if(value.kind==='status')state(String(value.message).slice(0,250));
          else if(value.kind==='image')this.onImage(pngDataUrl('data:image/png;base64,'+value.png));
        }catch{this.stop();state('截图服务返回无效图片，已停止。');return;}
      }
    });
    child.on('error',()=>{if(this.child===child){this.stop();state('无法启动截图服务，请重新构建。');}});
    child.on('exit',()=>{if(this.child===child){this.child=undefined;if(this.status.startsWith('已就绪'))state('截图服务已退出，请重新检查权限。');}});
  }
  stop():void {const child=this.child;this.child=undefined;if(child){child.stdin.end();child.kill('SIGTERM');}this.status='已关闭自动截图';}
}
