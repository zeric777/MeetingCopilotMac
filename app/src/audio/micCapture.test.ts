import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicCapture } from './micCapture';
afterEach(() => vi.unstubAllGlobals());
describe('Mac native audio uses the original capture interface', () => {
  it('uses the existing capture interface for native system audio on Mac', async () => {
    let callback:((buf:ArrayBuffer,ts:number)=>void)|undefined;const off=vi.fn();const start=vi.fn().mockResolvedValue(undefined);const stop=vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window',{mc:{platform:'darwin',startSystemCapture:start,stopSystemCapture:stop,onSystemPcm:(cb:any)=>{callback=cb;return off;}}});
    const capture=new MicCapture();const pcm=vi.fn();await capture.start(undefined,pcm,{audioProcessing:false});expect(capture.running).toBe(true);
    callback!(new Float32Array(2).buffer,99);expect(pcm).toHaveBeenCalledOnce();await capture.stop();expect(off).toHaveBeenCalledOnce();expect(stop).toHaveBeenCalledOnce();expect(capture.running).toBe(false);
  });
  it('works from the original setup preload and releases a failed listener', async () => {
    const off=vi.fn();vi.stubGlobal('window',{mcSetup:{platform:'darwin',startSystemCapture:()=>Promise.reject(new Error('permission denied')),stopSystemCapture:vi.fn(),onSystemPcm:()=>off}});
    const capture=new MicCapture();await expect(capture.start(undefined,()=>{},{audioProcessing:false})).rejects.toThrow('permission denied');expect(capture.running).toBe(false);expect(off).toHaveBeenCalledOnce();
  });
  it('cancels an in-flight native start and unregisters its PCM listener', async () => {
    let resolveStart: (() => void) | undefined;
    const off=vi.fn();const stop=vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window',{mc:{platform:'darwin',startSystemCapture:()=>new Promise<void>(resolve=>{resolveStart=resolve;}),stopSystemCapture:stop,onSystemPcm:()=>off}});
    const capture=new MicCapture();const pending=capture.start(undefined,()=>{},{audioProcessing:false});
    const rejected=expect(pending).rejects.toThrow('Capture cancelled');expect(capture.running).toBe(true);
    await capture.stop();resolveStart!();await rejected;
    expect(off).toHaveBeenCalledOnce();expect(stop).toHaveBeenCalledOnce();expect(capture.running).toBe(false);
  });

});
