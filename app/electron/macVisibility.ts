/** Small injectable operations keep window recovery and hotkey rollback testable. */
export function shouldHideWindow(state: {visible: boolean; minimized: boolean; focused: boolean}): boolean {
  return state.visible && !state.minimized && state.focused;
}
export interface ShortcutApi { register(key:string, fn:()=>void):boolean; unregister(key:string):void }
export class ShortcutBindings {
  private active = new Map<string,()=>void>();
  constructor(private api: ShortcutApi) {}
  replace(bindings: [string,()=>void][]): void {
    const wanted=bindings.filter(([key])=>key.trim());
    const canonical=(key:string)=>key.toLowerCase().replace(/commandorcontrol|cmdorctrl/g,process.platform==='darwin'?'command':'control').replace(/cmd/g,'command').replace(/ctrl/g,'control').split('+').sort().join('+');
    if(new Set(wanted.map(([key])=>canonical(key))).size!==wanted.length) throw new Error('两个快捷键不能相同。');
    if(wanted.some(([key])=>canonical(key)==='3+command+shift')) throw new Error('Command+Shift+3 保留给苹果截图，请选择其他快捷键。');
    const previous=this.active;
    for(const key of previous.keys())this.api.unregister(key);
    const next=new Map<string,()=>void>();
    try {
      for(const [key,fn] of wanted) { if(!this.api.register(key,fn)) throw new Error(`快捷键 ${key} 已被占用，请换一组。`); next.set(key,fn); }
      this.active=next;
    } catch(error) {
      for(const key of next.keys())this.api.unregister(key);
      const restored=new Map<string,()=>void>();
      for(const [key,fn] of previous)if(this.api.register(key,fn))restored.set(key,fn);
      this.active=restored;
      throw error;
    }
  }
}
