import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
export class InputSourceLease {
 private releaseAcknowledged=new WeakSet<ChildProcessWithoutNullStreams>();
 private failedRestore=new WeakSet<ChildProcessWithoutNullStreams>();
 private closing:Promise<void>=Promise.resolve();
 private generation=0;private token='';private child?:ChildProcessWithoutNullStreams;
 private pendingReject?: (error:Error)=>void;
 constructor(private executable:string,private onLost:(token:string)=>void,private observe?:(value:{kind:string;previousWasABC?:boolean;restored?:boolean;reason?:string;status?:number})=>void,private startupTimeoutMs=3000){}
 get active(){return !!this.child;}
 async acquire(token:string):Promise<void>{
  const generation=++this.generation;this.token=token;await this.stopChild();
  if(generation!==this.generation)throw new Error('输入焦点已变化');
  await new Promise<void>((resolve,reject)=>{
   const child=spawn(this.executable,['--lease'],{stdio:['pipe','pipe','pipe']});this.child=child;let buffer='';let ready=false;
   const timer=setTimeout(()=>fail('输入源切换超时'),this.startupTimeoutMs);
   const fail=(message:string)=>{clearTimeout(timer);if(!ready){this.pendingReject=undefined;reject(new Error(message));}if(this.child===child){if(ready)this.onLost(token);void this.release(token).catch(()=>{});}};
   this.pendingReject=error=>{clearTimeout(timer);reject(error);};
   child.stdout.setEncoding('utf8');child.stderr.on('data',()=>{});child.stdin.on('error',()=>fail('输入源服务已关闭'));
   child.stdout.on('data',(chunk:string)=>{
    buffer+=chunk;if(buffer.length>16384){fail('输入源服务协议异常');return;}
    for(let end;(end=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);let value;try{value=JSON.parse(line);}catch{fail('输入源服务协议异常');return;}
     if(['ready','released','error'].includes(value.kind))this.observe?.({kind:value.kind,previousWasABC:value.previousWasABC,restored:value.restored,reason:value.reason,status:value.status});
     if(value.kind==='ready'&&!ready){if(generation!==this.generation){fail('输入焦点已变化');return;}ready=true;clearTimeout(timer);this.pendingReject=undefined;resolve();}
     else if(value.kind==='invalidated')fail('系统输入源已手动切换');
     else if(value.kind==='error')fail('无法切换ABC，请保留普通输入或检查系统ABC输入源');
     else if(value.kind==='released'){this.releaseAcknowledged.add(child);if(value.restored===false){this.failedRestore.add(child);this.onLost(token);}}
    }
   });
   child.on('error',()=>fail('无法启动输入源服务'));
   child.on('exit',()=>{clearTimeout(timer);if(this.child===child){this.child=undefined;if(!ready){this.pendingReject=undefined;reject(new Error('输入源服务未就绪'));}else this.onLost(token);}});
  });
 }
 async release(token?:string):Promise<void>{if(token&&this.token!==token)return;++this.generation;this.token='';await this.stopChild();}
 private async stopChild(){
  this.pendingReject?.(new Error('输入焦点已变化'));this.pendingReject=undefined;
  const child=this.child;this.child=undefined;const previous=this.closing;
  this.closing=(async()=>{await previous.catch(()=>{});if(!child)return;await new Promise<void>(resolve=>{
   let settled=false;const done=()=>{if(settled)return;settled=true;clearTimeout(term);clearTimeout(kill);resolve();};
   const term=setTimeout(()=>child.kill('SIGTERM'),900);const kill=setTimeout(()=>{child.kill('SIGKILL');done();},1800);
   child.once('exit',done);child.stdin.end();if(child.exitCode!==null||child.signalCode!==null)done();
  });if(!this.releaseAcknowledged.has(child)||this.failedRestore.has(child))throw new Error('输入源恢复未确认');})();await this.closing;
 }
}
