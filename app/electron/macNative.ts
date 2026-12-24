import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { getResourceRoot } from './resourcePaths';
import type { AsrEvent } from '../shared/protocol';

export function nativeHelperPath(): string { return join(getResourceRoot(), 'native', 'AppleSpeechHelper'); }

/** Newline framing is bounded before parsing; PCM never reaches a log or file. */
export class NativeJsonProcess {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private bytes = 0;
  constructor(private readonly executable = nativeHelperPath()) {}
  start(args: string[], onMessage: (value: Record<string, unknown>) => void, onError: (message: string) => void): void {
    this.stop(); this.buffer = ''; this.bytes = 0;
    const child = spawn(this.executable, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child) return;
      this.buffer += chunk;
      if (Buffer.byteLength(this.buffer) > 262144) { this.stop(); onError('Mac 原生服务数据超限'); return; }
      for (;;) {
        const newline = this.buffer.indexOf('\n'); if (newline < 0) break;
        const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
        try { const value = JSON.parse(line); if (value && typeof value === 'object' && !Array.isArray(value)) onMessage(value); }
        catch { this.stop(); onError('Mac 原生服务协议异常'); return; }
        if (this.child !== child) break;
      }
    });
    child.stderr.on('data', () => {});
    child.stdin.on('error', () => { if (this.child === child) { this.stop(); onError('Mac 原生服务输入已关闭。'); } });
    child.on('error', () => { if (this.child === child) { this.stop(); onError('无法启动 Mac 原生服务，请重新构建应用。'); } });
    child.on('exit', () => { if (this.child === child) { this.child = null; onError('Mac 原生服务已退出。'); } });
  }
  send(message: object): boolean {
    const child = this.child; if (!child) return false;
    const data = JSON.stringify(message) + '\n';
    if (child.stdin.writableLength + Buffer.byteLength(data) > 262144) return false;
    child.stdin.write(data); return true;
  }
  stop(): void {
    const child = this.child; this.child = null;
    if (!child) return;
    child.stdin.end(); child.kill('SIGTERM');
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1000);
    timer.unref(); child.once('exit', () => clearTimeout(timer));
  }
}

export class AppleSpeechHost {
  private readonly process: NativeJsonProcess;
  constructor(private readonly emit: (event: AsrEvent) => void, executable?: string) { this.process = new NativeJsonProcess(executable); }
  start(language: string): void {
    this.process.start([], (value) => {
      if (['ready', 'partial', 'segment', 'status', 'error'].includes(String(value.kind))) this.emit(value as unknown as AsrEvent);
    }, (message) => this.emit({ kind: 'error', message, fatal: true }));
    this.setLanguage(language);
  }
  sendPcm(buf: ArrayBuffer, captureTs: number, channel: 'them' | 'me'): void {
    if (buf.byteLength > 64000 || buf.byteLength % 4) return;
    this.process.send({ type: 'pcm', pcm: Buffer.from(buf).toString('base64'), captureTs, channel });
  }
  setLanguage(language: string): void { this.process.send({ type: 'config', language }); }
  flush(): void { this.process.send({ type: 'flush' }); }
  stop(): void { this.process.stop(); }
}

export class MacSystemAudio {
  private readonly process: NativeJsonProcess;
  private rejectStart?: (error: Error) => void;
  private timer?: NodeJS.Timeout;
  constructor(private readonly onPcm: (buf: ArrayBuffer, ts: number) => void, private readonly onError: (message: string) => void, executable?: string) { this.process = new NativeJsonProcess(executable); }
  start(): Promise<void> {
    this.stop();
    return new Promise((resolve, reject) => {
      this.rejectStart = reject;
      this.timer = setTimeout(() => this.fail('Mac 系统音频启动超时，请检查录制权限。'), 90000);
      this.process.start(['--capture-only'], (message) => {
        if (message.kind === 'ready') this.process.send({ type: 'start' });
        else if (message.kind === 'capture-started') { clearTimeout(this.timer); this.rejectStart = undefined; resolve(); }
        else if (message.kind === 'pcm' && typeof message.pcm === 'string' && typeof message.captureTs === 'number') {
          const data = Buffer.from(message.pcm, 'base64');
          if (data.length && data.length <= 64000 && data.length % 4 === 0) this.onPcm(Uint8Array.from(data).buffer, message.captureTs);
        } else if (message.kind === 'error') this.fail(String(message.message));
      }, (message) => this.fail(message));
    });
  }
  private fail(message: string): void { const reject = this.rejectStart; this.rejectStart = undefined; this.stop(); if (reject) reject(new Error(message)); else this.onError(message); }
  stop(): void { clearTimeout(this.timer); const reject = this.rejectStart; this.rejectStart = undefined; this.process.stop(); reject?.(new Error('已停止电脑声音捕获')); }
}
