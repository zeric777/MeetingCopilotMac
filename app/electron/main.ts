/**
 * MeetingCopilot main process: overlay window, stealth, hotkeys,
 * settings, IPC hub, ASR worker host. PLAN.en.md §5.
 */
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  safeStorage,
  powerMonitor,
  screen,
  session,
  shell,
} from 'electron';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { release } from 'os';
import { join } from 'path';
import {
  captureKindForPlatform,
  whisperExecutionProvidersForPlatform,
} from '../shared/platform';
import { AsrHost } from './asrHost';
import { MacScreenshotHost, ScreenshotVault } from './macScreenshot';
import {CaptureInbox,type CaptureSource} from './captureInbox';
import { ShortcutBindings, shouldHideWindow } from './macVisibility';
import { MacSystemAudio } from './macNative';
import {InputSourceLease} from './inputSourceLease';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import { codexChat, cancelAllCodex, cleanupAbandonedCodexImages } from './llm/codex';
import { translateAnswerText } from './llm/translateAnswer';
import { dualScreenshot } from './llm/dualScreenshot';
import { runLatencyBenchmark } from './llm/latencyBenchmark';
import {
  LocalPythonProbe,
  buildDiagnosticsReport,
  recentDiagnosticErrors,
  recordDiagnosticError,
} from './diagnostics';
import { openExternalUrl } from './externalLinks';
import { FunasrSidecar, parseLocalWsPort, pythonCandidates, resolvePython } from './funasrSidecar';
import { resolveTestApiKey, runProviderTest, withoutCandidateKey } from './providerTest';
import { getResourceRoot } from './resourcePaths';
import { SettingsStore, plainCipher, selectSettingsCipher, type SecretCipher } from './settings';
import { SETUP_READY_MARKER, createSetupWindow } from './setupWindow';
import { AppTray, trayIconPath } from './tray';
import { isRendererCommand, type TrayCommand, type TrayMenuState } from '../shared/trayMenu';
import { KnowledgeStore } from './knowledge';
import { SessionStore } from './sessions';
import { readProjectFiles } from './projectFiles';
import { DOC_EXTENSIONS, extractDocText } from './docparse';
import { basename } from 'path';
import { chatOnce, chatStream, chatStreamWithSearch, type ChatResult } from './llm/adapter';
import { deepseekSearch, formatHits, researchCompany, SEARCH_INSTRUCTION, WEB_SEARCH_TOOL } from './llm/webSearch';
import { visionChat } from './llm/vision';
import {
  buildAnswerMessages,
  buildMemoUpdateMessages,
  buildPrewarmMessages,
  buildStablePrefix,
  buildTranslateMessages,
  buildVisionMessages,
  clampMemo,
} from './llm/prompts';
import type { AppInfo, PublicSettings, UiLang } from '../shared/protocol';
import {
  IPC,
  type AsrEvent,
  type LlmAskPayload,
  type LlmEvent,
  type OnboardingCompletePayload,
  type OnboardingProgressPatch,
  type ProviderTestRequest,
  type ProviderTestResult,
  type SettingsPatch,
} from '../shared/protocol';
import { mainStrings } from './uiStrings';

const MODEL_ID = 'onnx-community/whisper-large-v3-turbo-ONNX';

/** tray 「检查更新」 (Phase 4). A real updater is Phase 5; until then the honest
 * answer is the releases page, opened through the same allowlist as every other
 * documentation link. */
const RELEASES_URL = 'https://github.com/JWM0203/MeetingCopilot/releases/latest';

/** Region-selection overlay: shows the captured screen as an opaque bg (so a
 * content-protected window never renders black locally) and lets the user drag
 * a rectangle. Uses window.mc from the shared preload. */
const regionOverlayHtml = (tip: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;cursor:crosshair;user-select:none}
#img{position:fixed;inset:0;width:100vw;height:100vh;object-fit:fill}
#dim{position:fixed;inset:0;background:rgba(0,0,0,0.35)}
#sel{position:fixed;display:none;border:2px solid #2a6df4;box-shadow:0 0 0 9999px rgba(0,0,0,0.35)}
#tip{position:fixed;top:14px;left:50%;transform:translateX(-50%);color:#fff;background:rgba(0,0,0,0.65);padding:6px 14px;border-radius:8px;font:13px 'Microsoft YaHei',sans-serif;z-index:9}
</style></head><body>
<img id="img"/><div id="dim"></div><div id="sel"></div>
<div id="tip">${tip}</div>
<script>
(async()=>{try{const u=await window.mc.regionImage();if(u){document.getElementById('img').src=u;}}catch(e){}})();
let sx,sy,drag=false;const sel=document.getElementById('sel'),dim=document.getElementById('dim');
function rect(e){return{x:Math.min(sx,e.clientX),y:Math.min(sy,e.clientY),width:Math.abs(e.clientX-sx),height:Math.abs(e.clientY-sy)};}
function upd(e){const r=rect(e);sel.style.left=r.x+'px';sel.style.top=r.y+'px';sel.style.width=r.width+'px';sel.style.height=r.height+'px';}
addEventListener('mousedown',e=>{drag=true;sx=e.clientX;sy=e.clientY;dim.style.display='none';sel.style.display='block';upd(e);});
addEventListener('mousemove',e=>{if(drag)upd(e);});
addEventListener('mouseup',e=>{if(!drag)return;drag=false;const r=rect(e);if(r.width>4&&r.height>4)window.mc.regionRect(r);else window.mc.regionCancel();});
addEventListener('keydown',e=>{if(e.key==='Escape')window.mc.regionCancel();});
</script></body></html>`;

app.setName('MeetingCopilot');

// E2E/demo hook: run against an isolated profile — must precede the
// single-instance lock so a test instance never collides with a real one
const isolatedTestBundle = app.getPath('exe').includes('.Tests.app/');
const benchmarkRequested = process.argv.some(x=>x==='--benchmark-latency'||x==='--benchmark-latency-deepseek');
const benchmarkSource = join(app.getPath('appData'),'MeetingCopilotMac','Port');
// Never run a second Chromium instance against the user's live profile.
const benchmarkRuntime = benchmarkRequested && !isolatedTestBundle && !process.env.MC_USERDATA
  ? mkdtempSync(join(app.getPath('temp'),'meeting-latency-runtime-')) : undefined;
if (benchmarkRuntime) app.once('will-quit',()=>{try{rmSync(benchmarkRuntime,{recursive:true,force:true});}catch{/* temporary Chromium cleanup only */}});
const isolatedSmoke = !!process.env.MC_USERDATA && (isolatedTestBundle || !!process.env.MC_MAC_SMOKE);
if (isolatedSmoke) app.commandLine.appendSwitch('use-mock-keychain');
if (benchmarkRuntime) app.setPath('userData',benchmarkRuntime);
else if (process.env.MC_USERDATA) app.setPath('userData', process.env.MC_USERDATA);
else if (!isolatedTestBundle) { const profile = join(app.getPath('appData'), 'MeetingCopilotMac', 'Port'); mkdirSync(profile, {recursive:true, mode:0o700}); app.setPath('userData', profile); }

if (isolatedTestBundle && (!process.env.MC_USERDATA || !process.argv.some(x => x === '--smoke' || x === '--ui-test-focus'))) {
  app.exit(0);
} else if (benchmarkRuntime) {
  // Explicit local benchmark only; no UI, microphone, session store, or auto-work.
  app.whenReady().then(() => runLatencyBenchmark({
    profile:benchmarkSource, outputDir:app.getPath('temp'),
    only:process.argv.includes('--benchmark-latency-deepseek')?'deepseek':undefined,
    decrypt:value => value.startsWith('plain:') ? plainCipher.decrypt(value) : safeStorage.decryptString(Buffer.from(value,'base64')),
  })).then(() => app.quit()).catch(() => {console.error('[latency-benchmark] unavailable');app.exit(1);});
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  bootstrap();
}

function bootstrap(): void {
  let win: BrowserWindow | null = null;
  /** first-run wizard window; mutually exclusive with `win` until completion */
  let setupWin: BrowserWindow | null = null;
  /** the wizard was reopened from a running main window (设置 → 重新运行配置
   * 向导 / the upgrade notice). Re-run mode never quits the app. */
  let setupRerun = false;
  let settings: SettingsStore;
  const smokeCalls:{provider:string;mode:string}[]=[];
  const smokeTranslations:string[]=[];
  const smokeContexts:LlmAskPayload[]=[];
  const smokePrewarm:{disabled:boolean;material:boolean}[]=[];
  let screenshotHost: MacScreenshotHost | undefined;
  const screenshotVault=new ScreenshotVault();
  const captureInbox=new CaptureInbox(isolatedSmoke?join(app.getPath('userData'),'CaptureBridge'):join(app.getPath('appData'),'MeetingCopilotMac','CaptureBridge'));
  let screenshotRendererReady=false;
  function deliverScreenshot(image:string,source:CaptureSource):void {
    if(!win||win.isDestroyed()||!screenshotRendererReady)throw new Error('截图界面尚未就绪');
    const captureId=screenshotVault.put(image);showWindow();win.webContents.send('mac:screenshot',{captureId,source});
  }
  let inboxTimer:ReturnType<typeof setInterval>|undefined;
  let companionWasReady=false;
  let lastAcceptedCaptureTicket='';
  function pollCaptureInbox():void {
    if(!win||win.isDestroyed()||!screenshotRendererReady)return;
    try {
      const companionReady=captureInbox.companionNativeReady();
      if(companionReady!==companionWasReady){companionWasReady=companionReady;win.webContents.send('mac:screenshot-status',companionReady?'已就绪：独立后台工具接收苹果截图；Control＋2 截图双答':screenshotHost?.status??'请检查截图权限');}
      const ticket=captureInbox.next();if(!ticket)return;
      if(ticket.source==='apple-native'&&!settings.data.ui.nativeScreenshot){captureInbox.receipt(ticket.id,'rejected');return;}
      deliverScreenshot(ticket.image,ticket.source);captureInbox.receipt(ticket.id,'accepted');lastAcceptedCaptureTicket=ticket.id;
    }catch{win?.webContents.send('mac:screenshot-status','独立截图交接失败；请查看截图工具状态，不会自动重发。');}
  }
  const shortcuts=new ShortcutBindings(globalShortcut);
  function syncMacIntegration():void {
    if(process.platform!=='darwin'||isolatedSmoke)return;
    if(settings.data.ui.hideDock)app.dock?.hide();else void app.dock?.show();
    screenshotVault.clear();screenshotHost?.stop();
    try{captureInbox.configure(!!settings.data.ui.nativeScreenshot);}catch{/* private bridge failure must not affect existing native capture */}
    if(settings.data.ui.nativeScreenshot)screenshotHost?.start();
  }
  let knowledge: KnowledgeStore;
  let sessionStore: SessionStore;
  let osLang: UiLang = 'zh';
  /** set by before-quit so window handlers stop prompting mid-shutdown */
  let quitting = false;
  let pinyinToken='';let pinyinProtect=false;
  const inputSourceLease=new InputSourceLease(join(getResourceRoot(),'native','InputSourceBridge'),token=>{
    if(pinyinToken===token){pinyinToken='';pinyinProtect=false;if(win&&!win.isDestroyed())win.setContentProtection(settings.data.ui.stealth);if(win&&!win.isDestroyed())win.webContents.send('mac:pinyin-lost',token);}
  },value=>{if(isolatedTestBundle&&process.env.MC_REAL_INPUT_SOURCE_PROBE==='1'){
    const path=join(app.getPath('userData'),'input-source-probe.json');let values:unknown[]=[];try{values=JSON.parse(readFileSync(path,'utf8'));}catch{}values.push(value);writeFileSync(path,JSON.stringify(values.slice(-30),null,2));
  }});
  const releasePinyin=async()=>{pinyinToken='';pinyinProtect=false;if(win&&!win.isDestroyed())win.setContentProtection(settings.data.ui.stealth);await inputSourceLease.release();};

  /** an ASR-affecting settings patch arrived while the wizard owned the flow */
  let pendingAsrRestart = false;
  /** renderer capture lifecycle; the tray menu and the diagnostics report read it */
  let capturing = false;
  const asr = new AsrHost();
  const sidecar = new FunasrSidecar();
  const tray = new AppTray();

  /** main-process strings in the current UI language */
  const T = () => mainStrings(settings.data.ui.lang, osLang);

  /** getPublic() + real knowledge char count (KB lives outside settings.json) */
  function publicSettings(): PublicSettings {
    const pub = settings.getPublic();
    pub.knowledge = { chars: knowledge.chars };
    return pub;
  }

  function buildAsrOptions() {
    const a = settings.data.asr;
    const backend = a.backend ?? 'local';
    // each backend has its own config slot so switching never clobbers the others
    let cloud: { baseUrl: string; model: string; apiKey: string } | undefined;
    if (backend === 'local-realtime') {
      // fixed localhost sidecar (auto-spawned); only the model is a choice
      cloud = {
        baseUrl: 'ws://127.0.0.1:10097',
        model: a.localRealtime?.model ?? 'fun-asr-nano',
        apiKey: '',
      };
    } else if (backend === 'cloud-realtime') {
      const rtKey = settings.getRealtimeAsrApiKey() ?? '';
      if (a.realtime?.baseUrl && a.realtime?.model && rtKey) {
        cloud = { baseUrl: a.realtime.baseUrl, model: a.realtime.model, apiKey: rtKey };
      }
    } else if (a.cloud?.baseUrl && a.cloud?.model && settings.getCloudAsrApiKey()) {
      cloud = { baseUrl: a.cloud.baseUrl, model: a.cloud.model, apiKey: settings.getCloudAsrApiKey()! };
    }
    return {
      // the worker treats both realtime flavors identically (same WS engine)
      backend: (backend === 'local-realtime' ? 'cloud-realtime' : backend) as
        | 'local'
        | 'cloud'
        | 'cloud-realtime'
        | 'apple-speech',
      modelsDir: a.modelsDir ?? join(app.getPath('userData'), 'models'),
      modelId: MODEL_ID,
      ep: whisperExecutionProvidersForPlatform(process.platform),
      language: a.language,
      cloud,
    };
  }

  /** start the ASR worker; a local ws:// realtime backend auto-spawns the
   * python sidecar first (selecting the preset is all the user does) */
  async function startAsr(): Promise<void> {
    const opts = buildAsrOptions();
    const port = opts.backend === 'cloud-realtime' ? parseLocalWsPort(opts.cloud?.baseUrl) : null;
    if (port) {
      try {
        // NOT app.getAppPath(): packaged that resolves inside app.asar, which
        // python cannot read and the OS cannot use as a spawn cwd
        await sidecar.ensureRunning(port, getResourceRoot(), opts.cloud?.model);
        console.log(`[sidecar] local ASR ready on :${port}`);
      } catch (e) {
        const message = T().sidecarFail((e as Error).message);
        console.error(`[sidecar] ${message}`);
        recordDiagnosticError('sidecar', (e as Error).message);
        win?.webContents.send(IPC.asrEvent, { kind: 'error', message, fatal: true });
        return;
      }
    } else {
      await sidecar.stop(); // switched away from local — reclaim its RAM/VRAM
    }
    asr.start(opts);
  }

  const safeCipher: SecretCipher = {
    available: () => safeStorage.isEncryptionAvailable(),
    secure: true,
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  };

  function cipher(): SecretCipher {
    if (isolatedSmoke) return plainCipher;
    return selectSettingsCipher(process.platform,safeCipher,plainCipher);
  }

  // ---- window visibility + system tray ----------------------------------
  // Quit/hide matrix (Phase 4):
  //   hide  (hotkey / 「—」 / tray toggle) -> window stays alive, app keeps
  //         running, tray is the way back; NEVER quits.
  //   quit  (titlebar ✕ / tray 退出 / OS shutdown) -> app.quit() -> before-quit
  //         reaps the ASR utilityProcess, the python sidecar and the tray.
  //   first-run wizard closed without completing -> app.quit() (Phase 2), since
  //         nothing is configured and no main window exists yet.
  //   re-run wizard closed -> main window keeps running; window-all-closed does
  //         not fire because the overlay is still open (possibly hidden).

  function showWindow(): void {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    // Disconnected monitors must not leave the restored window off screen.
    const bounds=win.getBounds();
    const visible=screen.getAllDisplays().some(d=>bounds.x+80>d.workArea.x && bounds.y+40>d.workArea.y && bounds.x<d.workArea.x+d.workArea.width-80 && bounds.y<d.workArea.y+d.workArea.height-40);
    if(!visible){const area=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;win.setBounds({x:area.x+20,y:area.y+20,width:Math.min(bounds.width,area.width-40),height:Math.min(bounds.height,area.height-40)});}
    if(process.platform==='darwin'){
      win.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
      app.focus({steal:true});
    }
    win.show();
    win.moveTop();win.focus();
    if(process.platform==='darwin')setTimeout(()=>{if(win&&!win.isDestroyed())win.setVisibleOnAllWorkspaces(false,{skipTransformProcessType:true});},500);
  }

  function toggleWindow(): void {
    if (!win) return;
    if (shouldHideWindow({visible:win.isVisible(),minimized:win.isMinimized(),focused:win.isFocused()})) win.hide();
    else showWindow();
  }

  function trayState(): TrayMenuState {
    return { windowVisible: !!win?.isVisible(), capturing };
  }

  /** rebuild the tray menu — call after anything the menu shows has changed */
  function refreshTray(): void {
    tray.refresh();
  }

  function handleTrayCommand(command: TrayCommand): void {
    if (command === 'quit') {
      app.quit();
      return;
    }
    if (command === 'toggle-window') {
      toggleWindow();
      return;
    }
    if (command === 'check-updates') {
      void openExternalUrl(RELEASES_URL);
      return;
    }
    if (isRendererCommand(command)) {
      // capture, sessions and the panels live in the renderer; a hidden window
      // would swallow the result, so make it visible first
      showWindow();
      win?.webContents.send(IPC.trayCommand, { command });
    }
  }

  function ensureTray(): void {
    if (tray.exists) return;
    tray.create({
      iconPath: trayIconPath(getResourceRoot()),
      labels: () => T().tray,
      state: trayState,
      onCommand: handleTrayCommand,
      onClick: toggleWindow,
      onDoubleClick: showWindow,
    });
  }

  /** one-shot balloon the first time the window disappears (spec §A) */
  function noticeWindowHidden(): void {
    if (!tray.exists || settings.data.ui.trayNoticeShown) return;
    settings.applyPatch({ ui: { trayNoticeShown: true } });
    const t = T();
    tray.notifyHidden(t.trayNoticeTitle, t.trayNoticeBody);
    console.log('[tray] hide notice shown once');
  }

  /**
   * 开机自动启动. Deliberately inert in development: `setLoginItemSettings`
   * would register the electron.exe dev launcher (and on Linux Electron does
   * not implement it at all), so the stored intent is kept and applied by the
   * installed build instead.
   */
  function applyAutoLaunch(enabled: boolean): void {
    if (process.platform === 'linux') return;
    if (!app.isPackaged) {
      console.log(`[autolaunch] ${enabled ? 'on' : 'off'} stored; not applied in a dev build`);
      return;
    }
    try {
      app.setLoginItemSettings({ openAtLogin: enabled });
    } catch (e) {
      console.warn('[autolaunch] could not be applied:', (e as Error).message);
    }
  }

  /** the OS is the source of truth; reconcile it with the stored intent once */
  function syncAutoLaunch(): void {
    if (process.platform === 'linux' || !app.isPackaged) return;
    const wanted = !!settings.data.ui.autoLaunch;
    try {
      if (app.getLoginItemSettings().openAtLogin !== wanted) applyAutoLaunch(wanted);
    } catch (e) {
      console.warn('[autolaunch] could not be read:', (e as Error).message);
    }
  }

  function registerHotkeys(ui=settings.data.ui): void {
    if(isolatedSmoke)return;
    shortcuts.replace([[ui.hotkeyToggle,()=>toggleWindow()],[ui.hotkeyShot,()=>win?.webContents.send(IPC.shotHotkey)]]);
  }

  function createWindow(): void {
    win = new BrowserWindow({
      width: 1180,
      height: 560,
      minWidth: 640,
      minHeight: 380,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      resizable: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setContentProtection(settings.data.ui.stealth||pinyinProtect);
    const endPinyin=()=>{if(pinyinToken&&!win?.isDestroyed())win?.webContents.send('mac:pinyin-lost',pinyinToken);void releasePinyin().catch(()=>{});};
    win.on('blur',endPinyin);win.on('hide',endPinyin);win.on('minimize',endPinyin);win.on('closed',endPinyin);
    win.webContents.on('render-process-gone',()=>void releasePinyin());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());

    win.webContents.on('did-start-loading',()=>{screenshotRendererReady=false;});
    win.webContents.on('did-finish-load', () => {
      // replay cached ASR state for late-attaching renderer
      if (asr.lastReady) win?.webContents.send(IPC.asrEvent, asr.lastReady);
      if (asr.lastStatus) win?.webContents.send(IPC.asrEvent, asr.lastStatus);
      if (process.env.MC_AUTOSTART === '1') {
        // executeJavaScript(code, true) supplies the user gesture that
        // getDisplayMedia needs — used by the E2E smoke test.
        void win?.webContents.executeJavaScript(
          'window.__mcAutoStart && window.__mcAutoStart()',
          true,
        );
      }
      if (process.env.MC_MAC_SMOKE && process.env.MC_USERDATA) {
        const output = process.env.MC_MAC_SMOKE;
        void (async () => {
          const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
          await wait(900);
          mkdirSync(output, {recursive:true});
          const save = async (name: string) => { const image = await win!.webContents.capturePage(); writeFileSync(join(output,name+'.png'),image.toPNG()); };
          await save('main');
          const dual=await win!.webContents.executeJavaScript(`(()=>{
            const columns=[...document.querySelectorAll('.dual-column')];if(!columns.length)return null;
            const bodies=columns.map(el=>el.querySelector('.dual-body'));bodies.forEach(el=>el.scrollTop=0);
            const head=columns[0].querySelector('header').getBoundingClientRect().top;
            bodies[0].scrollTop=150;
            const result={columns:columns.length,independentScroll:bodies[0].scrollTop>0&&bodies[1].scrollTop===0,fixedHeader:columns[0].querySelector('header').getBoundingClientRect().top===head,noOverflow:document.documentElement.scrollWidth<=innerWidth,questionSelection:false};
            const select=document.querySelector('select[data-select-id="answer-question"]');select.value=select.options[0].value;select.dispatchEvent(new Event('change',{bubbles:true}));return result;
          })()`);
          if(dual){await wait(100);dual.questionSelection=await win!.webContents.executeJavaScript(`document.querySelector('select[data-select-id="answer-question"]').value==='old'&&[...document.querySelectorAll('.dual-body')].every(el=>el.scrollTop===0)`);win!.setSize(736,560);await wait(150);await save('dual-narrow');dual.narrowNoOverflow=await win!.webContents.executeJavaScript(`document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('.dual-column')].every(el=>el.getBoundingClientRect().width>160)`);win!.setSize(1180,560);await wait(100);}
          win!.hide();toggleWindow();await wait(100);const hidden=win!.isVisible();
          win!.minimize();await wait(150);toggleWindow();await wait(200);const minimized=win!.isVisible()&&!win!.isMinimized();
          const recovery={hidden,minimized};
          let actions:Record<string,unknown>|null=null;
          if(process.env.MC_SMOKE_ACTIONS==='1'){
            const buttons=await win!.webContents.executeJavaScript(`(()=>{const a=document.querySelector('.bubble-them .bubble-btns button:last-child'),b=document.querySelector('.bubble-me .bubble-btns button:last-child');return {them:a?.textContent,me:b?.textContent};})()`);
            await win!.webContents.executeJavaScript(`document.querySelector('.bubble-them .bubble-btns button:last-child').click()`);await wait(250);
            const bothThem=smokeCalls.slice(-2).map(x=>x.provider).sort().join(',')==='codex,deepseek';
            await win!.webContents.executeJavaScript(`document.querySelector('.bubble-me .bubble-btns button:last-child').click()`);await wait(250);
            const bothMe=smokeCalls.slice(-2).map(x=>x.provider).sort().join(',')==='codex,deepseek';
            await win!.webContents.executeJavaScript(`document.querySelector('[aria-label="切换答案语言"]').click()`);await wait(300);
            const english=await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.dual-body')].every(el=>el.textContent.includes('[EN'))`);
            await save('translated');
            const originals=await win!.webContents.executeJavaScript(`(()=>{[...document.querySelectorAll('.dual-column header button')].filter(el=>el.textContent==='原文').forEach(el=>el.click());return true;})()`);await wait(80);
            const restored=await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.dual-body')].every(el=>el.textContent.includes('虚构双答')&&!el.textContent.includes('[EN'))`);
            await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.dual-column header button')].filter(el=>el.textContent==='译文').forEach(el=>el.click())`);await wait(80);
            await win!.webContents.executeJavaScript(`document.querySelector('[aria-label="切换答案语言"]').click()`);await wait(100);
            const backChinese=await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.dual-body')].every(el=>el.textContent.includes('虚构双答'))`);
            await win!.webContents.executeJavaScript(`document.querySelector('[aria-label="切换答案语言"]').click()`);await wait(150);
            const cached=smokeTranslations.length===2&&await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.dual-body')].every(el=>el.textContent.includes('[EN'))`);
            await win!.webContents.executeJavaScript(`(()=>{const select=document.querySelector('select[data-select-id="answer-question"]');select.value=select.options[0].value;select.dispatchEvent(new Event('change',{bubbles:true}));})()`);await wait(250);
            const changedQuestion=smokeTranslations.length===4&&await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.dual-body')].every(el=>el.textContent.includes('[EN'))`);
            await win!.webContents.executeJavaScript(`(()=>{const select=document.querySelector('select[data-select-id="answer-question"]');select.value=select.options[1].value;select.dispatchEvent(new Event('change',{bubbles:true}));})()`);await wait(150);
            const cachedQuestion=smokeTranslations.length===4&&await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.dual-body')].every(el=>el.textContent.includes('[EN'))`);
            actions={buttons,bothThem,bothMe,english,originals,restored,backChinese,cached,changedQuestion,cachedQuestion,translationProviders:smokeTranslations,sourceScoped:smokeTranslations.slice().sort().join(',')==='codex,codex,deepseek,deepseek'};
          }
          let projects:Record<string,boolean>|null=null;
          if(process.env.MC_SMOKE_PROJECTS==='1'){
            const clickText=async(selector:string,label:string)=>win!.webContents.executeJavaScript(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(el=>el.textContent.startsWith(${JSON.stringify(label)})).click()`);
            const ask=async(text:string)=>{await win!.webContents.executeJavaScript(`(()=>{const input=document.querySelector('.answer-input input');input.value=${JSON.stringify(text)};document.querySelector('.answer-input > button.btn-primary').click();})()`);await wait(200);};
            const freshClean=(p:LlmAskPayload)=>{const {history,...fresh}=p;return !JSON.stringify(fresh).includes('PRIVATE_')&&!JSON.stringify(history??[]).replaceAll('PRIVATE_LEGACY_MARKER','').includes('PRIVATE_')&&(p.provider==='deepseek'||!JSON.stringify(history??[]).includes('PRIVATE_LEGACY_MARKER'));};
            const clean=(calls:LlmAskPayload[])=>calls.length===2&&calls.every(p=>freshClean(p)&&!p.projectReference&&!p.resume&&!p.jd&&!p.memo);
            await clickText('.session-bar button','项目资料');await wait(80);
            await clickText('.project-panel>button','导入 MD');await wait(180);
            await win!.webContents.executeJavaScript(`(()=>{const select=document.querySelector('[aria-label="项目资料发送范围"]');select.value='full';select.dispatchEvent(new Event('change',{bubbles:true}));})()`);await wait(80);
            const imported=await win!.webContents.executeJavaScript(`document.querySelector('.project-content').textContent.includes('虚构果园分割')&&document.querySelector('.project-panel > label > input[type=checkbox]').checked`);
            const noImportRequest=smokeContexts.length===0&&smokePrewarm.every(p=>!p.material||!p.disabled);
            await save('projects');
            win!.setSize(736,560);await wait(100);await save('projects-narrow');
            const narrow=await win!.webContents.executeJavaScript(`document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.project-panel').getBoundingClientRect().right<=innerWidth`);
            win!.setSize(1180,560);await wait(80);
            await clickText('.project-panel header button','关闭');await wait(80);
            await win!.webContents.executeJavaScript(`document.querySelector('.bubble-them .bubble-btns button:last-child').click()`);await wait(200);
            const generalClean=clean(smokeContexts.slice(-2));
            await win!.webContents.executeJavaScript(`document.querySelector('.bubble-me .bubble-btns button:last-child').click()`);await wait(200);
            const pair=smokeContexts.slice(-2);
            const personal=pair.length===2&&pair.every(p=>p.contextPolicy==='personal'&&p.projectReference?.includes('StandardScaler仅计划')&&p.projectFullText&&p.projectReference.includes('ORIGINAL_END_MARKER')&&p.projectReference.length>3600&&!p.resume&&freshClean(p))&&pair[0].projectReference===pair[1].projectReference;
            const labels=await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.reference-label')].every(el=>el.textContent.includes('参考：'))`);
            const naturalPersonal=[];
            for(const q of ['详细的解释一下你的果园项目，你做了些什么？','在果园的这个项目中，你为什么选择了机器学习，而不是其他的两种方法？']){
              await ask(q);const calls=smokeContexts.slice(-2);naturalPersonal.push(calls.length===2&&calls.every(p=>p.contextPolicy==='personal'&&p.projectFullText&&p.projectReference?.includes('ORIGINAL_END_MARKER'))&&calls[0].projectReference===calls[1].projectReference);
            }
            const naturalPhrasing=naturalPersonal.every(Boolean);

            await ask('那你当时怎么解决的？');const follow=smokeContexts.slice(-2).every(p=>p.contextPolicy==='personal'&&p.projectReference?.includes('虚构果园'));
            await ask('SVM和随机森林有什么区别？');const switchGeneral=clean(smokeContexts.slice(-2));
            // a project discussed within the last five question groups continues across an intervening general question
            await ask('那你当时怎么解决的？');const recentFollow=smokeContexts.slice(-2).every(p=>p.contextPolicy==='personal'&&p.projectReference?.includes('虚构果园'));
            await clickText('.session-bar button','项目资料');await wait(80);
            await clickText('.project-panel>button','替换全部 MD');await wait(160);
            const replaced=await win!.webContents.executeJavaScript(`document.querySelectorAll('.project-item').length===1`);
            await wait(500);
            const persisted=await win!.webContents.executeJavaScript(`window.mc.loadSessions().then(f=>f.sessions[0].projectDocuments.length===1&&f.sessions[0].resumeText==='PRIVATE_RESUME_MARKER'&&f.sessions[0].projectReferenceMode==='full')`);
            await clickText('.project-content nav button.btn','移除');await wait(80);
            const removed=await win!.webContents.executeJavaScript(`document.querySelectorAll('.project-item').length===0`);
            projects={narrow,imported,noImportRequest,generalClean,personal,labels,naturalPhrasing,follow,switchGeneral,recentFollow,replaced,persisted,removed};
            await clickText('.project-panel header button','关闭');await wait(80);
          }
          let inbox:Record<string,boolean>|null=null;
          if(process.env.MC_SMOKE_INBOX==='1'){
            if(process.env.MC_SMOKE_INBOX_EXTERNAL==='1'){const end=Date.now()+15000;while(!lastAcceptedCaptureTicket&&Date.now()<end)await wait(50);}
            await wait(500);
            const calls=smokeCalls.filter(x=>x.mode==='screenshot-inbox');
            const pair=await win!.webContents.executeJavaScript(`window.mc.loadSessions().then(f=>f.sessions.flatMap(s=>s.turns).filter(t=>t.kind==='vision'))`);
            const root=captureInbox.root;
            const accepted=lastAcceptedCaptureTicket==='11111111-1111-4111-8111-111111111111';
            inbox={coldStartPair:calls.length===2&&calls.some(c=>c.provider==='deepseek')&&calls.some(c=>c.provider==='codex'),bothDone:pair.length===2&&pair.every((t:any)=>t.status==='done'&&t.text.includes('无真实模型请求')),label:pair.every((t:any)=>t.label==='Control＋2 截图问答'),accepted};
            await win!.webContents.executeJavaScript('window.mc.nativeScreenshotReady()');await wait(550);
            inbox.noReplay=smokeCalls.filter(x=>x.mode==='screenshot-inbox').length===2;
            await save('inbox-pair');
          }
          let controls:Record<string,boolean>|null=null;
          if(process.env.MC_SMOKE_CONTROLS==='1'){
            // Deterministic inventory only; never open audio, permission prompts or a model.
            await win!.webContents.executeJavaScript(`Object.defineProperty(navigator.mediaDevices,'enumerateDevices',{configurable:true,value:async()=>[{kind:'audioinput',deviceId:'fictional-device',label:'虚构测试音源：很长的设备名称用于窄窗口换行验证'}]});navigator.mediaDevices.dispatchEvent(new Event('devicechange'));`);await wait(100);
            const click=async(label:string)=>{const selector='button[aria-label="'+label+'"]';await win!.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`);await wait(70);};
            const key=async(label:string,key:string)=>{const selector='button[aria-label="'+label+'"]';await win!.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true}))`);await wait(70);};
            const noList=async()=>win!.webContents.executeJavaScript(`!document.querySelector('.window-select-list')`);
            const sameWindow=async()=>win!.webContents.executeJavaScript(`(()=>{const el=document.querySelector('.window-select-list');return !!el&&el.ownerDocument===document&&el.parentElement===document.body&&!document.querySelector('.titlebar select')})()`);
            const windowsBefore=BrowserWindow.getAllWindows().length;
            await click('对方音频输入');const audioInline=await sameWindow();await save('audio-menu');
            await win!.webContents.executeJavaScript(`document.querySelectorAll('.window-select-option')[1].click()`);await wait(100);
            const audioSaved=settings.getPublic().audio.themDeviceId==='fictional-device'&&await noList();
            await click('对方语音识别语言');const languageInline=await sameWindow();await save('language-menu');
            await key('对方语音识别语言','End');await key('对方语音识别语言','Enter');
            const keyboardSaved=settings.getPublic().asr.language==='english'&&await noList();
            await click('对方语音识别语言');await key('对方语音识别语言','Home');await key('对方语音识别语言','Escape');
            const escapeKeeps=settings.getPublic().asr.language==='english'&&await noList();
            await click('对方语音识别语言');await key('对方语音识别语言','Tab');const tabCloses=await noList();
            await click('对方语音识别语言');await win!.webContents.executeJavaScript(`document.querySelector('.brand').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`);await wait(60);const outsideCloses=await noList();
            await click('对方语音识别语言');await win!.webContents.executeJavaScript(`window.dispatchEvent(new Event('blur'))`);await wait(60);const blurCloses=await noList();
            win!.setSize(736,560);await wait(80);await click('对方音频输入');await save('controls-narrow');
            const bounded=await win!.webContents.executeJavaScript(`(()=>{const r=document.querySelector('.window-select-list').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()`);
            win!.setSize(1180,560);await wait(80);const resizeCloses=await noList();
            await win!.webContents.executeJavaScript(`Object.defineProperty(navigator.mediaDevices,'enumerateDevices',{configurable:true,value:async()=>[]});navigator.mediaDevices.dispatchEvent(new Event('devicechange'));`);await wait(80);
            const unplugged=await win!.webContents.executeJavaScript(`!document.querySelector('button[aria-label="对方音频输入"]')&&!document.querySelector('.window-select-list')`);
            controls={audioInline,languageInline,audioSaved,keyboardSaved,escapeKeeps,tabCloses,outsideCloses,blurCloses,bounded,resizeCloses,unplugged,noExtraWindows:BrowserWindow.getAllWindows().length===windowsBefore,protectionEnabled:win!.isContentProtected(),noRequests:smokeContexts.length===0&&smokeCalls.length===0&&!capturing};
          }
          let pinyin:Record<string,boolean>|null=null;
          if(process.env.MC_SMOKE_PINYIN==='1'){
            const key=async(key:string)=>{await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true}))`);await wait(20);};
            const type=async(text:string)=>{for(const ch of text)await key(ch);};
            const focus=async()=>{await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').focus()`);for(let n=0;n<40;n++){if(await win!.webContents.executeJavaScript(`!document.querySelector('.answer-input input').readOnly`))return;await wait(50);}throw new Error('pinyin focus timeout');};
            const windows=BrowserWindow.getAllWindows().length;
            // macOS 27.2 keeps reporting protection as on after it is really turned off, so compare the app's last request with the user's setting.
            let requestedProtection:boolean|undefined;const applyProtection=win!.setContentProtection.bind(win!);
            win!.setContentProtection=enable=>{requestedProtection=enable;applyProtection(enable);};
            await focus();await type('wode');await save('pinyin');
            const candidates=await win!.webContents.executeJavaScript(`document.querySelector('.offline-candidates').textContent.includes('我的')&&document.querySelector('.offline-candidates').ownerDocument===document`);
            if(process.env.MC_SHARE_PROBE&&isolatedTestBundle){
              const windowId=win!.getMediaSourceId().split(':')[1];
              const raw=await new Promise<string>(resolve=>execFile(process.env.MC_SHARE_PROBE!,[windowId,join(output,'shared-capture.png')],{timeout:8000},(error,stdout)=>resolve(error?'{"status":"probe-failed"}':stdout)));
              let result;try{result=JSON.parse(raw);}catch{result={status:'probe-failed'};}
              writeFileSync(join(output,'share-probe-result.json'),JSON.stringify({contentProtection:win!.isContentProtected(),candidateInMainWindow:candidates,probe:result},null,2));
            }

            const protection=win!.isContentProtected()&&!!pinyinToken;
            await key('9');const invalidNumberKeeps=await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').value==='wode'&&document.querySelector('.offline-candidates').textContent.includes('我的')`);
            await key('Enter');const selectOnly=smokeCalls.length===0&&await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').value==='我的'`);
            await key('Enter');await wait(100);const sendAfterSelection=smokeCalls.length===2&&smokeContexts.every(p=>p.freeQuestion==='我的');
            await type('wode');await key('Escape');const escapeClears=await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').value===''`);
            await type('wo');await key('Backspace');const backspace=await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').value==='w'`);await key('Escape');
            await type('wode');await key('2');const numeric=await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').value!== 'wode'`);
            await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').value='';document.querySelector('.answer-input input').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.answer-input input').blur()`);await wait(80);
            const released=!pinyinToken&&requestedProtection===settings.data.ui.stealth;
            await focus();await type('wodexiangmu');await key(' ');await key(' ');const phrase=await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').value==='我的项目'`);
            win!.setSize(736,560);await wait(80);await type('ceshi');await save('pinyin-narrow');
            const narrow=await win!.webContents.executeJavaScript(`(()=>{const r=document.querySelector('.offline-candidates').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()`);win!.setSize(1180,560);await wait(80);
            await win!.webContents.executeJavaScript(`document.querySelector('[aria-label="随便问输入方式"]').click()`);await wait(80);
            const ordinary=await win!.webContents.executeJavaScript(`!document.querySelector('.answer-input input').readOnly&&document.querySelector('[aria-label="随便问输入方式"]').textContent==='系统输入'`);
            const modeReleases=!pinyinToken;
            pinyin={candidates,protection,invalidNumberKeeps,selectOnly,sendAfterSelection,escapeClears,backspace,numeric,released,phrase,narrow,ordinary,modeReleases,noExtraWindow:BrowserWindow.getAllWindows().length===windows};
            await win!.webContents.executeJavaScript(`document.querySelector('.answer-input input').blur()`);
          }
          const before = await win!.webContents.executeJavaScript(`({ titlebar: !!document.querySelector('.titlebar'), transcript: !!document.querySelector('.transcript-panel'), settings: !!document.querySelector('.settings'), text: document.body.innerText })`);
          await win!.webContents.executeJavaScript('window.__mcOpenSettings && window.__mcOpenSettings()');
          await wait(350); await save('settings');
          if(controls){
            controls.noVisibleNativeSelect=await win!.webContents.executeJavaScript(`[...document.querySelectorAll('select')].every(el=>el.getClientRects().length===0)`);
            await win!.webContents.executeJavaScript(`document.querySelector('.settings select').nextElementSibling.click()`);await wait(70);await save('settings-menu');
            controls.groupedSettings=await win!.webContents.executeJavaScript(`document.querySelectorAll('.window-select-group').length===2&&document.querySelector('.window-select-list').ownerDocument===document`);
            await win!.webContents.executeJavaScript(`document.querySelector('.settings select').nextElementSibling.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);await wait(70);
            await win!.webContents.executeJavaScript(`document.querySelector('button[aria-label="主题"]').click()`);await wait(70);
            await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.window-select-option')].find(el=>el.textContent.includes('浅色')).click()`);await wait(70);
            controls.settingsChange=await win!.webContents.executeJavaScript(`[...document.querySelectorAll('.settings select')].find(el=>[...el.options].some(o=>o.value==='system')).value==='light'`);
            controls.inputSuggestionsOff=await win!.webContents.executeJavaScript(`(()=>{const input=document.querySelector('.answer-input input');input.value='虚构中文输入测试';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));const ok=input.ownerDocument===document&&input.autocomplete==='off'&&input.spellcheck===false&&input.getAttribute('autocorrect')==='off'&&input.value==='虚构中文输入测试';input.value='';return ok})()`);
            controls.noRequests=controls.noRequests&&smokeCalls.length===0&&smokeContexts.length===0;
          }
          const after = await win!.webContents.executeJavaScript(`({ apple: document.body.innerText.includes('Mac 系统语音'), codex: document.body.innerText.includes('Codex'), text: document.body.innerText })`);
          writeFileSync(join(output,'smoke.json'),JSON.stringify({main:before,settings:after,dual,recovery,actions,projects,controls,pinyin,inbox,synthetic:true,capturing:false},null,2));
          console.log('[mac-smoke] complete'); app.quit();
        })().catch(() => { console.error('[mac-smoke] failed'); app.exit(1); });
      }
      // E2E: exercise the FULL renderer->IPC->main->LLM->stream->renderer path.
      if (process.env.MC_E2E_LLM) {
        const q = process.env.MC_E2E_LLM;
        const js = `(async()=>{const d=[];const done=new Promise(r=>{const off=window.mc.onLlmEvent(e=>{if(e.kind==='delta')d.push(e.text);else if(e.kind==='done'){off();r({ok:true,text:e.text||d.join('')});}else if(e.kind==='error'){off();r({ok:false,error:e.message});}});});window.mc.llmAsk({requestId:'e2e-llm',mode:'free',freeQuestion:${JSON.stringify(q)},recentTranscript:[]});return await done;})()`;
        void win?.webContents
          .executeJavaScript(js, true)
          .then((r) => console.log('[e2e-llm]', JSON.stringify(r)))
          .catch((e) => console.log('[e2e-llm] threw', (e as Error).message));
      }
      // Visual QA of the main window (same spirit as MC_SETUP_SHOT for the
      // wizard): open the settings panel, let it paint, capture a PNG.
      if (process.env.MC_MAIN_SHOT) {
        const dir = process.env.MC_MAIN_SHOT;
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const shoot = async (name: string): Promise<void> => {
          const image = await win?.webContents.capturePage();
          if (!image) return;
          mkdirSync(dir, { recursive: true });
          const file = join(dir, `${name}.png`);
          writeFileSync(file, image.toPNG());
          console.log(`[main] screenshot ${file}`);
        };
        void (async () => {
          try {
            await win?.webContents.executeJavaScript(
              'window.__mcOpenSettings && window.__mcOpenSettings()',
              true,
            );
            await wait(1200);
            await shoot('main-settings-common');
            // expand 高级 and scroll to it, so the collapsed half is reviewable too
            await win?.webContents.executeJavaScript(
              `(()=>{const p=document.querySelector('.settings');if(!p)return 0;p.querySelectorAll('details').forEach(d=>d.open=true);p.scrollTop=p.scrollHeight;return p.scrollHeight;})()`,
            );
            await wait(600);
            await shoot('main-settings-advanced');
          } catch (e) {
            console.warn('[main] screenshot failed:', (e as Error).message);
          }
        })();
      }
      if (process.env.MC_E2E_SHOT) {
        const q = process.env.MC_E2E_SHOT;
        const js = `(async()=>{const d=[];const done=new Promise(r=>{const off=window.mc.onLlmEvent(e=>{if(e.kind==='delta')d.push(e.text);else if(e.kind==='done'){off();r({ok:true,text:e.text||d.join('')});}else if(e.kind==='error'){off();r({ok:false,error:e.message});}});});window.mc.shotAsk({requestId:'e2e-shot',question:${JSON.stringify(q)}});return await done;})()`;
        void win?.webContents
          .executeJavaScript(js, true)
          .then((r) => console.log('[e2e-shot]', JSON.stringify(r)))
          .catch((e) => console.log('[e2e-shot] threw', (e as Error).message));
      }
    });

    // the tray menu shows 显示/隐藏窗口, so it has to follow the real state —
    // whichever of the four hide paths was used (hotkey, 「—」, tray, IPC)
    // "where did my window go" is THE support question for a frameless,
    // taskbar-less, content-protected overlay, so both transitions are logged
    win.on('show', () => {
      console.log('[window] shown');
      refreshTray();
    });
    win.on('hide', () => {
      console.log('[window] hidden');
      refreshTray();
      noticeWindowHidden();
    });

    win.on('closed', () => {
      win = null;
    });

    if (process.env.ELECTRON_RENDERER_URL) {
      void win.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'));
    }

    // the tray belongs to the running app, not to the first-run wizard: an
    // unconfigured machine that closes the wizard must still quit (Phase 2)
    ensureTray();
  }

  /** normal boot: warm the ASR worker, bind hotkeys, show the overlay */
  function startMainApp(): void {
    void startAsr();
    try{registerHotkeys();}catch(error){void dialog.showMessageBox({type:'warning',message:'呼出快捷键未能注册',detail:(error as Error).message+' 可以使用菜单栏图标恢复窗口并修改设置。'});}
    syncAutoLaunch();
    createWindow();
    syncMacIntegration();
  }

  /**
   * First-run gate. While the wizard is up there is no ASR worker, no python
   * sidecar, no cloud connection and no LLM prewarm — an unconfigured machine
   * must not spawn anything.
   */
  function openSetupWindow(rerun = false): void {
    if (setupWin) {
      if (setupWin.isMinimized()) setupWin.restore();
      setupWin.show();
      setupWin.focus();
      return;
    }
    setupRerun = rerun;
    const w = createSetupWindow();
    setupWin = w;

    // E2E: drive the wizard->main-app handover without a human click
    if (process.env.MC_E2E_ONBOARDING_COMPLETE === '1') {
      w.webContents.on('did-finish-load', () => {
        void w.webContents.executeJavaScript('window.mcSetup.completeOnboarding({})', true);
      });
    }

    if (process.env.MC_MAC_SMOKE && process.env.MC_USERDATA) {
      const output = process.env.MC_MAC_SMOKE;
      w.webContents.once('did-finish-load', () => {
        setTimeout(() => {
          void (async () => {
            mkdirSync(output, {recursive:true});
            const image = await w.webContents.capturePage();
            writeFileSync(join(output,'wizard.png'),image.toPNG());
            const state = await w.webContents.executeJavaScript('({text: document.body.innerText, hasBridge: !!window.mcSetup})');
            writeFileSync(join(output,'smoke.json'),JSON.stringify({wizard:state,synthetic:true,capturing:false},null,2));
            console.log('[mac-smoke] complete'); app.quit();
          })().catch(() => app.exit(1));
        },1600);
      });
    }
    w.on('close', (e) => {
      // completion closes this window programmatically, an OS shutdown /
      // app.quit() must never be blocked by a modal, and a re-run just puts
      // the user back into a working app — no prompt in any of those cases
      if (quitting || setupRerun || settings.data.onboarding.completed) return;
      const t = T();
      const choice = dialog.showMessageBoxSync(w, {
        type: 'warning',
        title: t.setupQuitTitle,
        message: t.setupQuitTitle,
        detail: t.setupQuitMessage,
        buttons: [t.setupQuitConfirm, t.setupQuitCancel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (choice !== 0) e.preventDefault();
    });

    w.on('closed', () => {
      const wasRerun = setupRerun;
      setupWin = null;
      setupRerun = false;
      if (wasRerun) {
        // keys saved before the user backed out still have to reach the engine
        if (pendingAsrRestart) {
          pendingAsrRestart = false;
          void asr.stop().then(() => startAsr());
        }
        win?.focus();
        return;
      }
      // first-run launch closed without finishing => nothing is configured and
      // there is no other window; Phase 4 adds a tray
      if (!settings.data.onboarding.completed) app.quit();
    });
  }

  app.whenReady().then(() => {
    // users who never chose a UI language get their OS language (zh → zh, else en)
    if(!isolatedSmoke)try{cleanupAbandonedCodexImages();}catch{/* optional abandoned private temporary cleanup */}
    osLang = app.getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en';
    settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'), cipher(), osLang);
    // Replace only the previous Mac default, never a user's custom shortcut.
    if(process.platform==='darwin'&&!isolatedSmoke&&settings.data.ui.hotkeyToggle==='Command+B')settings.applyPatch({ui:{hotkeyToggle:'Control+Shift+1'}});
    screenshotHost=new MacScreenshotHost(image=>{
      if(!win||win.isDestroyed()||!settings.data.ui.nativeScreenshot)return;
      // A fresh ready companion owns this gesture, preventing duplicate AI requests.
      if(captureInbox.companionNativeReady())return;
      try{deliverScreenshot(image,'apple-native');}catch{win.webContents.send('mac:screenshot-status','截图界面尚未就绪，请稍后重新截图。');}
    },message=>{if(!captureInbox.companionNativeReady())win?.webContents.send('mac:screenshot-status',message);});
    ipcMain.on('mac:screenshot-ready',event=>{if(event.sender===win?.webContents){screenshotRendererReady=true;
      if(isolatedSmoke&&process.env.MC_SMOKE_INBOX&&process.env.MC_MAC_SMOKE){mkdirSync(process.env.MC_MAC_SMOKE,{recursive:true});writeFileSync(join(process.env.MC_MAC_SMOKE,'capture-ready.json'),JSON.stringify({pid:process.pid,requests:smokeCalls.filter(x=>x.mode==='screenshot-inbox').length}));}
      pollCaptureInbox();}});
    inboxTimer=setInterval(pollCaptureInbox,500);inboxTimer.unref();
    ipcMain.handle('mac:screenshot-permission',async (event,action:string)=>{
      if(event.sender!==win?.webContents)throw new Error('无效窗口');
      if(isolatedSmoke)return '隔离测试未请求系统权限';
      if(action==='settings'){await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent');return '请在输入监控中允许截图服务，然后点击重新检查。';}
      if(!['check','request'].includes(action))throw new Error('无效权限操作');
      const granted=await screenshotHost!.permission(action==='request');
      if(granted&&settings.data.ui.nativeScreenshot&&!isolatedSmoke)screenshotHost!.start();
      return granted?'已允许输入监控；截图服务已重新检查。':'尚未允许输入监控。请在系统设置中允许 ScreenshotBridge（MeetingCopilot 截图服务）后重新检查。';
    });
    ipcMain.handle('mac:screenshot-status',()=>captureInbox.companionNativeReady()?'已就绪：独立后台工具接收苹果截图；Control＋2 截图双答':screenshotHost?.status??'不可用');
    knowledge = new KnowledgeStore(join(app.getPath('userData'), 'knowledge.md'));
    sessionStore = new SessionStore(join(app.getPath('userData'), 'sessions.json'));

    // Electron's `audio: loopback` display-media source is Windows-only.
    // macOS/Linux use a selectable ordinary input in the renderer instead.
    if (captureKindForPlatform(process.platform) === 'loopback') {
      session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
        desktopCapturer
          .getSources({ types: ['screen'] })
          .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
          .catch((e) => {
            console.error('[main] display media handler failed:', e);
            callback({});
          });
      });
    }

    let macAudioOwner: Electron.WebContents | null = null;
    const macAudio = new MacSystemAudio((buf, ts) => macAudioOwner?.send('mac:system-pcm', buf, ts), (message) => {
      win?.webContents.send(IPC.asrEvent, { kind: 'error', message, fatal: true });
    });
    ipcMain.handle(IPC.macSystemStart, (event) => {
      if (event.sender !== win?.webContents && event.sender !== setupWin?.webContents) throw new Error('Invalid capture owner');
      macAudioOwner = event.sender;
      event.sender.once('destroyed', () => { if (macAudioOwner === event.sender) { macAudioOwner = null; macAudio.stop(); } });
      return macAudio.start();
    });
    ipcMain.handle(IPC.macSystemStop, (event) => { if (macAudioOwner === event.sender) { macAudioOwner = null; macAudio.stop(); } });
    let codexLogin: AbortController | null = null;
    const codexHome = join(app.getPath('userData'), 'Codex');
    const llmConfig = (backend=settings.data.llm.backend) => ({ backend, codexHome,
      baseUrl: settings.data.llm.baseUrl, model: settings.data.llm.model, apiKey: backend==='codex'?'':settings.getLlmApiKey() ?? '' });
    ipcMain.handle(IPC.codexAccount, async (_event, action: string) => {
      codexLogin?.abort(); codexLogin = null;
      if (action === 'cancel') return '已取消 Codex 登录';
      if (!['login', 'check'].includes(action)) throw new Error('未知 Codex 操作');
      const controller = new AbortController(); codexLogin = controller;
      try { const result = await codexChat([], {onDelta: () => {}}, { home: codexHome, mode: action as 'login' | 'check', signal: controller.signal, openLogin: url => { void shell.openExternal(url); } }); return result.text; }
      catch { return 'Codex 操作未完成，请检查独立官方登录和程序版本。'; }
      finally { if (codexLogin === controller) codexLogin = null; }
    });
    app.on('before-quit', () => { macAudio.stop(); cancelAllCodex(); });
    // ---- IPC ----
    ipcMain.on(IPC.capturePcm, (_e, buf: ArrayBuffer, captureTs: number, channel: 'them' | 'me') => {
      asr.sendPcm(buf, captureTs, channel === 'me' ? 'me' : 'them');
    });

    // ---- P1-6: DeepSeek prefix-cache prewarm + keep-warm while capturing ----
    // One max_tokens=1 request with the byte-identical stable prefix builds the
    // provider-side KV cache, so the first real answer prefills at 0.1x price
    // and lower latency. Re-ping when the cache would go cold (same pattern as
    // the ASR 45s keep-warm). Real answer requests refresh the cache themselves.
    const PREWARM_IDLE_MS = 4 * 60_000;
    let lastPrefix: string | null = null;
    let lastPrefixActivity = 0; // last time the answer prefix hit the provider
    let keepWarmTimer: NodeJS.Timeout | null = null;

    /** same material fallback as llmAsk — prewarm MUST match real requests byte-for-byte */
    function stablePrefixFor(resume?: string, jd?: string): string {
      const hasMaterial = !!(resume || jd);
      const effResume = resume || (hasMaterial ? '' : knowledge.text);
      return buildStablePrefix(effResume, jd ?? '', settings.data.llm.answerLang);
    }

    async function doPrewarm(prefix: string, reason: string): Promise<void> {
      const apiKey = settings.getLlmApiKey();
      if (!apiKey || settings.data.llm.backend === 'codex' || settings.data.llm.answerWithVision) return; // vision path ≠ DeepSeek
      lastPrefix = prefix;
      lastPrefixActivity = Date.now();
      try {
        const r = await chatOnce(
          llmConfig(),
          buildPrewarmMessages(prefix),
          { maxTokens: 1 },
        );
        console.log(
          `[prewarm] ${reason}: cache_hit=${r.usage?.prompt_cache_hit_tokens ?? '?'} cache_miss=${r.usage?.prompt_cache_miss_tokens ?? '?'} prompt=${r.usage?.prompt_tokens ?? '?'}`,
        );
      } catch (e) {
        console.warn('[prewarm] failed:', (e as Error).message);
      }
    }

    ipcMain.on(
      IPC.llmPrewarm,
      (_e, payload: { resume?: string; jd?: string; immediate?: boolean; disablePersonal?:boolean } = {}) => {
        if(isolatedSmoke){smokePrewarm.push({disabled:!!payload.disablePersonal,material:!!(payload.resume||payload.jd)});return;}
        if(payload.disablePersonal){lastPrefix=null;return;}
        const prefix = stablePrefixFor(payload.resume, payload.jd);
        const dirty = prefix !== lastPrefix;
        const cold = Date.now() - lastPrefixActivity >= PREWARM_IDLE_MS;
        if (!dirty && !cold) return;
        if (payload.immediate || capturing) {
          void doPrewarm(prefix, dirty ? 'dirty' : 'refresh');
        } else {
          lastPrefix = null; // mark stale; the next ▶ prewarm sees dirty and reheats
        }
      },
    );

    // last-known capture lifecycle, for the diagnostics report only
    let lastCaptureStartedAt: string | undefined;
    let lastCaptureStoppedAt: string | undefined;

    ipcMain.on(IPC.captureStarted, () => {
      console.log('[main] capture started');
      lastCaptureStartedAt = new Date().toISOString();
      capturing = true;
      refreshTray(); // 开始转写 -> 停止转写
      if (!keepWarmTimer) {
        keepWarmTimer = setInterval(() => {
          if (!capturing || !lastPrefix) return;
          if (Date.now() - lastPrefixActivity >= PREWARM_IDLE_MS) {
            void doPrewarm(lastPrefix, 'keep-warm');
          }
        }, 60_000);
      }
    });
    ipcMain.on(IPC.captureStopped, () => {
      console.log('[main] capture stopped');
      lastCaptureStoppedAt = new Date().toISOString();
      capturing = false;
      refreshTray();
      if (keepWarmTimer) {
        clearInterval(keepWarmTimer);
        keepWarmTimer = null;
      }
      asr.flush();
    });
    ipcMain.handle(IPC.settingsGet, () => publicSettings());
    // pull-based replay: renderer asks after subscribing, so instant-ready
    // cloud engines can't race the subscription (stuck "模型加载中" bug)
    ipcMain.handle(IPC.asrReplay, () => ({ ready: asr.lastReady, status: asr.lastStatus }));
    ipcMain.handle(IPC.settingsSet, (_e, patch: SettingsPatch) => {
      if (patch.ui?.hotkeyToggle !== undefined || patch.ui?.hotkeyShot !== undefined) {
        registerHotkeys({...settings.data.ui,...patch.ui});
      }
      try{settings.applyPatch(patch);}catch(error){registerHotkeys();throw error;}
      if(patch.ui?.hideDock!==undefined||patch.ui?.nativeScreenshot!==undefined)syncMacIntegration();
      if (patch.ui?.stealth !== undefined) {
        win?.setContentProtection(patch.ui.stealth||pinyinProtect);
      }
      // the tray menu is a snapshot: rebuild it in the newly chosen language
      if (patch.ui?.lang !== undefined) refreshTray();
      if (patch.ui?.autoLaunch !== undefined) applyAutoLaunch(patch.ui.autoLaunch);
      // backend/cloud change => rebuild the ASR worker with the new engine.
      // language alone can hot-update without a restart.
      if (
        patch.asr &&
        (patch.asr.backend !== undefined ||
          patch.asr.cloud !== undefined ||
          patch.asr.realtime !== undefined ||
          patch.asr.localRealtime !== undefined)
      ) {
        // While the wizard is up the engine must NOT be rebuilt per key save:
        // on a first run nothing is configured yet (a restart would spawn the
        // local python sidecar the user never agreed to), and in a re-run it
        // would bounce the live engine once per card. The wizard writes its
        // plan as one final patch; the restart happens exactly once after it.
        if (setupWin || !settings.data.onboarding.completed) pendingAsrRestart = true;
        else void asr.stop().then(() => startAsr());
      } else if (patch.asr?.language) {
        asr.setLanguage(patch.asr.language);
      }
      return publicSettings();
    });
    // ---- first-run wizard state (settings v2) ----
    let wizardReadyLogged = false;
    ipcMain.handle(IPC.onboardingGet, (e) => {
      // one-shot boot marker: the wizard's own renderer reached main, which
      // proves setup.html loaded, its module graph ran and the setup preload
      // bridge is live. tools/packaged-smoke.mjs asserts it.
      if (!wizardReadyLogged && setupWin && e.sender === setupWin.webContents) {
        wizardReadyLogged = true;
        console.log(SETUP_READY_MARKER);
      }
      return settings.getOnboarding();
    });
    ipcMain.handle(IPC.onboardingSaveProgress, (_e, patch: OnboardingProgressPatch = {}) =>
      settings.saveOnboardingProgress(patch ?? {}),
    );
    ipcMain.handle(IPC.onboardingComplete, (_e, payload: OnboardingCompletePayload = {}) => {
      const state = settings.completeOnboarding(payload ?? {});
      // create the main window BEFORE closing the wizard: closing the last
      // window first would fire window-all-closed and quit the app mid-handover
      if (!win) {
        // startMainApp() already builds the engine from the finished settings
        startMainApp();
      } else if (pendingAsrRestart) {
        // re-run: the main window kept running, so apply the deferred rebuild
        void asr.stop().then(() => startAsr());
      }
      pendingAsrRestart = false;
      setupWin?.close();
      return state;
    });
    // main window -> "重新运行配置向导" / the upgrade notice
    ipcMain.handle(IPC.onboardingRerun, () => {
      openSetupWindow(true);
      return true;
    });

    // ---- app shell services (wizard + main window) ----
    // The renderer never navigates: window.open is denied and will-navigate is
    // prevented, so documentation links come back here to be validated.
    ipcMain.handle(IPC.externalOpen, (_e, url: unknown) => openExternalUrl(url));
    // read on an explicit paste-button click only — never polled
    ipcMain.handle(IPC.clipboardReadText, () => clipboard.readText());
    ipcMain.handle(
      IPC.appGetInfo,
      (): AppInfo => ({
        version: app.getVersion(),
        platform: process.platform,
        packaged: app.isPackaged,
      }),
    );

    // ---- provider connection tests (Phase 3) ----
    // Runs ONLY on an explicit user action from the wizard or Settings. The
    // candidate key lives in a local const for the duration of one call: it is
    // never persisted here, never logged, and never travels back to the
    // renderer inside the result.
    ipcMain.handle(
      IPC.providerTest,
      async (_e, incoming: ProviderTestRequest): Promise<ProviderTestResult> => {
        const req = incoming ?? ({} as ProviderTestRequest);
        const apiKey = resolveTestApiKey(req, (slot) => settings.getApiKeyForSlot(slot));
        // the plaintext candidate stops here: everything downstream sees a
        // request without it, and the key only as a separate argument
        const request = withoutCandidateKey(req);
        const result = await runProviderTest(
          { ...request, language: request.language ?? settings.data.asr.language },
          apiKey,
        );
        // one dedicated write; applyPatch() would restart the ASR engine
        if (request.slot) {
          settings.recordVerification(request.slot, {
            lastTestAt: new Date().toISOString(),
            lastTestOk: result.ok,
            lastTestCode: result.code,
            latencyMs: result.latencyMs,
          });
        }
        if (!result.ok) {
          recordDiagnosticError(
            `provider-test/${request.capability}`,
            `${result.code} (${request.providerId} ${request.model})`,
          );
        }
        console.log(
          `[provider-test] ${request.capability} ${request.providerId} -> ${result.code} (${result.latencyMs ?? '?'}ms)`,
        );
        return result;
      },
    );

    // ---- local diagnostics (Phase 3) ----
    // Purely local: built on request, returned to the renderer for the user to
    // copy. Nothing is uploaded, nothing is written to disk, and the builder
    // never receives a key, a transcript or any knowledge-base text.
    const pythonProbe = new LocalPythonProbe(() =>
      resolvePython(pythonCandidates(getResourceRoot())),
    );

    ipcMain.handle(IPC.diagnosticsGet, (): string => {
      pythonProbe.start(); // background; 'unknown' until it settles
      const ready = asr.lastReady?.kind === 'ready' ? asr.lastReady : null;
      const status = asr.lastStatus?.kind === 'status' ? asr.lastStatus : null;
      return buildDiagnosticsReport({
        appVersion: app.getVersion(),
        packaged: app.isPackaged,
        platform: process.platform,
        arch: process.arch,
        osRelease: release(),
        electronVersion: process.versions.electron,
        nodeVersion: process.versions.node,
        uiLang: osLang,
        settings: settings.data,
        weakCrypto: settings.getPublic().weakCrypto,
        knowledgeChars: knowledge.chars,
        capture: {
          active: capturing,
          lastStartedAt: lastCaptureStartedAt,
          lastStoppedAt: lastCaptureStoppedAt,
        },
        asr: {
          ready: !!ready,
          ep: ready?.ep,
          gpuSuspect: ready?.gpuSuspect,
          state: status?.state,
        },
        localPython: pythonProbe.status,
        errors: recentDiagnosticErrors(),
        generatedAt: new Date(),
      });
    });

    ipcMain.handle(IPC.logsOpenFolder, async (): Promise<boolean> => {
      // userData holds settings.json, sessions.json and knowledge.md -- the
      // exact folder a user needs when asked to check or wipe their data
      const err = await shell.openPath(app.getPath('userData'));
      if (err) console.warn('[diagnostics] could not open the data folder:', err);
      return err === '';
    });

    ipcMain.handle(IPC.knowledgeImport, async () => {
      const r = await dialog.showOpenDialog({
        title: T().kbImportTitle,
        filters: [{ name: 'Markdown/Text', extensions: ['md', 'markdown', 'txt'] }],
        properties: ['openFile'],
      });
      if (!r.canceled && r.filePaths[0]) {
        try {
          knowledge.setFromText(readFileSync(r.filePaths[0], 'utf8'));
        } catch (e) {
          console.error('[knowledge] import failed:', (e as Error).message);
        }
      }
      return { chars: knowledge.chars };
    });
    ipcMain.handle(IPC.knowledgeClear, () => {
      knowledge.clear();
      return { chars: knowledge.chars };
    });
    // Target-company brief: explicit user button only; DeepSeek official search + one summary call.
    ipcMain.handle('company:research',async(event,name:unknown,extra?:{role?:unknown;jd?:unknown})=>{
      if(event.sender!==win?.webContents)throw new Error('公司资料窗口无效');
      const role=typeof extra?.role==='string'?extra.role.slice(0,40):'';const jd=typeof extra?.jd==='string'?extra.jd.slice(0,20000):'';
      if(typeof name!=='string'||!name.trim()||name.trim().length>60)throw new Error('请输入1–60字的公司名称');
      if(isolatedSmoke)return {brief:`虚构公司资料：${name.trim()}`,sources:[{title:'虚构来源',url:'https://example.com/'}],at:Date.now()};
      const config=llmConfig('api');let official=false;try{official=new URL(config.baseUrl).hostname==='api.deepseek.com';}catch{/* reported below */}
      if(!official||!config.apiKey)throw new Error('联网搜索需要在设置中配置 DeepSeek 官方接口与 Key');
      const ac=new AbortController();const timer=setTimeout(()=>ac.abort(),90000);
      try{return await researchCompany(config,name,{role,jd,signal:ac.signal});}finally{clearTimeout(timer);}
    });
    ipcMain.handle('projects:pick',async event=>{
      if(event.sender!==win?.webContents)throw new Error('项目资料窗口无效');
      if(isolatedSmoke)return readProjectFiles([join(app.getPath('userData'),'synthetic-project.md')]);
      const result=await dialog.showOpenDialog(win!,{title:'导入项目资料（支持多选MD，仅本机解析）',filters:[{name:'Markdown',extensions:['md','markdown']}],properties:['openFile','multiSelections']});
      return result.canceled?[]:readProjectFiles(result.filePaths);
    });
    ipcMain.handle(IPC.knowledgePick, async (_e, slot: 'resume' | 'jd' = 'resume') => {
      const r = await dialog.showOpenDialog({
        title: slot === 'jd' ? T().pickJdTitle : T().pickResumeTitle,
        filters: [{ name: T().docFilter, extensions: [...DOC_EXTENSIONS] }],
        properties: ['openFile'],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      try {
        // deterministic parse (mammoth / pdf-parse) — no LLM in the loop;
        // '' for scanned PDFs, the renderer warns the user
        const text = await extractDocText(r.filePaths[0]);
        return { name: basename(r.filePaths[0]), text, chars: text.length };
      } catch (e) {
        console.error('[knowledge] pick failed:', (e as Error).message);
        return null;
      }
    });
    ipcMain.handle(IPC.sessionsLoad, () => sessionStore.load());
    ipcMain.on(IPC.sessionsSave, (_e, data) => sessionStore.save(data));

    // ---- region screenshot: capture full screen, let the user drag a region
    // on a STEALTH overlay that shows the capture as its (opaque) background —
    // avoids the transparent-window black-screen bug and is excluded from
    // recording via content protection. Returns the cropped image dataURL. ----
    let regionResolve: ((r: { x: number; y: number; width: number; height: number } | null) => void) | null = null;
    let pendingRegionImage: string | null = null;
    let regionWin: BrowserWindow | null = null;

    ipcMain.handle(IPC.regionImage, () => pendingRegionImage);
    ipcMain.on(IPC.regionRect, (_e, r) => {
      const f = regionResolve;
      regionResolve = null;
      regionWin?.close();
      f?.(r);
    });
    ipcMain.on(IPC.regionCancel, () => {
      const f = regionResolve;
      regionResolve = null;
      regionWin?.close();
      f?.(null);
    });

    ipcMain.handle(IPC.regionPick, async () => {
      const disp = screen.getPrimaryDisplay();
      const sf = disp.scaleFactor;
      const w = Math.round(disp.size.width * sf);
      const h = Math.round(disp.size.height * sf);
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } });
      const src = sources.find((s) => s.display_id === String(disp.id)) ?? sources[0];
      if (!src) return null;
      const full = src.thumbnail;
      pendingRegionImage = full.toDataURL();

      const rect = await new Promise<{ x: number; y: number; width: number; height: number } | null>((resolve) => {
        regionResolve = resolve;
        const b = disp.bounds;
        const ov = new BrowserWindow({
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          frame: false,
          alwaysOnTop: true,
          skipTaskbar: true,
          hasShadow: false,
          resizable: false,
          movable: false,
          fullscreenable: false,
          enableLargerThanScreen: true,
          webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true },
        });
        regionWin = ov;
        ov.setContentProtection(true); // selection overlay invisible to recording
        ov.setAlwaysOnTop(true, 'screen-saver');
        ov.on('closed', () => {
          if (regionResolve) {
            const f = regionResolve;
            regionResolve = null;
            f(null);
          }
          regionWin = null;
        });
        void ov.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(regionOverlayHtml(T().regionTip)));
      });

      const img = pendingRegionImage;
      pendingRegionImage = null;
      if (!rect || rect.width < 4 || rect.height < 4 || !img) return null;
      try {
        const cropped = full.crop({
          x: Math.round(rect.x * sf),
          y: Math.round(rect.y * sf),
          width: Math.round(rect.width * sf),
          height: Math.round(rect.height * sf),
        });
        return cropped.toDataURL();
      } catch (e) {
        console.error('[region] crop failed:', (e as Error).message);
        return null;
      }
    });
    ipcMain.handle('mac:pinyin-dictionary',event=>{
      if(event.sender!==win?.webContents)throw new Error('Invalid owner');
      const root=join(getResourceRoot(),'resources','pinyin');const data=readFileSync(join(root,'dictionary.json'));
      const manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
      if(data.length!==manifest.bytes||createHash('sha256').update(data).digest('hex')!==manifest.sha256)throw new Error('本地拼音词库校验失败');
      return JSON.parse(data.toString('utf8'));
    });
    ipcMain.handle('mac:pinyin-focus',async(event,token:string)=>{
      if(event.sender!==win?.webContents||typeof token!=='string'||!/^ime-[a-z0-9-]{1,100}$/.test(token))throw new Error('Invalid owner');
      if(!isolatedSmoke&&(!win?.isFocused()||!win.isVisible()))throw new Error('输入框不在前台');
      pinyinToken=token;pinyinProtect=true;win?.setContentProtection(true);
      if(!isolatedSmoke||(isolatedTestBundle&&process.env.MC_REAL_INPUT_SOURCE_PROBE==='1'))try{await inputSourceLease.acquire(token);}catch(e){if(pinyinToken===token)await releasePinyin();throw e;}
    });
    ipcMain.handle('mac:pinyin-blur',async(event,token:string)=>{if(event.sender!==win?.webContents)throw new Error('Invalid owner');if(pinyinToken===token)await releasePinyin();});
    app.on('before-quit',()=>void releasePinyin());
    powerMonitor.on('suspend',()=>{if(pinyinToken&&!win?.isDestroyed())win?.webContents.send('mac:pinyin-lost',pinyinToken);void releasePinyin().catch(()=>{});});
    ipcMain.handle(IPC.stealthSet, (_e, on: boolean) => {
      settings.applyPatch({ ui: { stealth: on } });
      win?.setContentProtection(on||pinyinProtect);
      return on;
    });
    ipcMain.on(IPC.winHide, () => win?.hide());
    ipcMain.on(IPC.appQuit, () => app.quit());

    // ---- LLM (R4): streaming answers; key stays in the main process ----
    const llmControllers = new Map<string, AbortController>();
    ipcMain.handle('llm:translate-answer',async(event,payload:{requestId:string;provider:'deepseek'|'codex';language:'chinese'|'english';text:string})=>{
      if(event.sender!==win?.webContents||!payload||!['deepseek','codex'].includes(payload.provider)||!['chinese','english'].includes(payload.language)||typeof payload.text!=='string'||!payload.text.trim()||payload.text.length>64000||typeof payload.requestId!=='string'||payload.requestId.length>120)throw new Error('翻译请求无效');
      if(isolatedSmoke){smokeTranslations.push(payload.provider);return `[${payload.language==='english'?'EN':'中文'} · ${payload.provider}] Synthetic answer translation.`;}
      const ac=new AbortController();llmControllers.set(payload.requestId,ac);const timer=setTimeout(()=>ac.abort(),120000);
      try{
        const config=llmConfig(payload.provider==='codex'?'codex':'api');
        if(payload.provider==='deepseek'&&(!config.apiKey||new URL(config.baseUrl).hostname!=='api.deepseek.com'))throw new Error('请检查 DeepSeek 官方接口与 Key；原文已保留。');
        return await translateAnswerText(config,payload.text,payload.language,ac.signal);
      }finally{clearTimeout(timer);llmControllers.delete(payload.requestId);}
    });
    ipcMain.on(IPC.llmAsk, (_e, payload: LlmAskPayload) => {
      const sendEv = (ev: LlmEvent) => win?.webContents.send(IPC.llmEvent, ev);
      if(isolatedSmoke){
        smokeContexts.push(payload);smokeCalls.push({provider:payload.provider??'single',mode:payload.mode});
        setTimeout(()=>sendEv({requestId:payload.requestId,kind:'done',text:'虚构双答：'+(payload.question??payload.freeQuestion??'')}),60);return;
      }
      const selected=payload.provider;
      if(selected && !['deepseek','codex'].includes(selected))return;
      const config={...llmConfig(selected==='codex'?'codex':selected==='deepseek'?'api':undefined),...(selected?{backend:selected==='codex'?'codex' as const:'api' as const}:{})};
      const apiKey = config.apiKey;
      let officialDeepSeek=false;try{officialDeepSeek=new URL(config.baseUrl).hostname==='api.deepseek.com';}catch{/* invalid config surfaces in its own column */}
      if(selected==='deepseek'&&!officialDeepSeek){
        sendEv({requestId:payload.requestId,kind:'error',message:'DeepSeek 栏需要在设置中配置 DeepSeek 官方接口。'});return;
      }
      if (!apiKey && config.backend !== 'codex') {
        sendEv({ requestId: payload.requestId, kind: 'error', message: T().noApiKey });
        return;
      }
      const ac = new AbortController();
      llmControllers.set(payload.requestId, ac);
      const isTranslate = payload.mode === 'translate';
      // session dual-slot material first; the global default KB only fills in
      // when the session has nothing (translate stays a clean pass-through)
      const hasMaterial = !!(payload.resume || payload.jd || payload.background);
      if(payload.contextPolicy)lastPrefix=null;
      const messages = buildAnswerMessages({
        contextPolicy:payload.contextPolicy,projectReference:payload.projectReference,projectFullText:payload.projectFullText,projectExample:payload.projectExample,companyName:payload.companyName,companyBrief:payload.companyBrief,targetRole:payload.targetRole,companyJd:payload.companyJd,
        mode: payload.mode,
        question: payload.question,
        freeQuestion: payload.freeQuestion,
        recentTranscript: payload.recentTranscript,
        answerLang: payload.answerLang ?? settings.data.llm.answerLang,
        history: payload.history,
        resume: isTranslate ? undefined : payload.resume,
        jd: isTranslate ? undefined : payload.jd,
        memo: isTranslate ? undefined : payload.memo,
        background: isTranslate||payload.contextPolicy ? undefined : payload.background || (hasMaterial ? undefined : knowledge.text),
      });

      // "answer with multimodal": route through the vision provider (proxy-aware,
      // non-streaming). Otherwise stream from the text LLM (direct, fastest).
      const useVision =
        !selected && settings.data.llm.answerWithVision &&
        payload.mode !== 'translate' &&
        !!settings.data.vision.baseUrl &&
        !!settings.data.vision.model &&
        !!settings.getVisionApiKey();

      // DeepSeek official API only: the model decides whether to call web_search
      const useSearch=!!payload.webSearch&&!isTranslate&&!useVision&&config.backend!=='codex'&&officialDeepSeek&&!!apiKey;
      if(useSearch&&messages[0]?.role==='system'&&typeof messages[0].content==='string')messages[0]={...messages[0],content:messages[0].content+'\n\n'+SEARCH_INSTRUCTION};

      // a real answer request refreshes the provider-side prefix cache itself
      if (!isTranslate && !useVision && payload.mode !== 'free'&&!payload.contextPolicy) {
        lastPrefix = stablePrefixFor(payload.resume || payload.background, payload.jd);
        lastPrefixActivity = Date.now();
      }

      const work = useVision
        ? visionChat(
            {
              baseUrl: settings.data.vision.baseUrl!,
              model: settings.data.vision.model!,
              apiKey: settings.getVisionApiKey()!,
              proxyUrl: settings.data.vision.proxyUrl,
            },
            messages,
            ac.signal,
          ).then((text) => {
            sendEv({ requestId: payload.requestId, kind: 'delta', text });
            return { text };
          })
        : useSearch
          ? chatStreamWithSearch(
              config,
              messages,
              {
                onDelta: (text) => sendEv({ requestId: payload.requestId, kind: 'delta', text }),
                onSearch: (query) => sendEv({ requestId: payload.requestId, kind: 'search', query }),
              },
              ac.signal,
              (query) => deepseekSearch(apiKey, query, { count: 6, signal: ac.signal }).then((hits) => formatHits(hits)),
              WEB_SEARCH_TOOL,
            )
          : chatStream(
            config,
            messages,
            { onDelta: (text) => sendEv({ requestId: payload.requestId, kind: 'delta', text }) },
            ac.signal,
          );

      work
        .then((r) => {
          const u = (r as ChatResult).usage;
          if (u) {
            // prewarm acceptance signal: after a warm, hit ≈ prefix length
            console.log(
              `[llm] done mode=${payload.mode} cache_hit=${u.prompt_cache_hit_tokens ?? '?'} cache_miss=${u.prompt_cache_miss_tokens ?? '?'}`,
            );
          }
          sendEv({ requestId: payload.requestId, kind: 'done', text: r.text });
        })
        .catch((e: Error) => {
          if (ac.signal.aborted) return; // user cancelled — not an error
          console.error('[llm] request failed:', e.message);
          sendEv({ requestId: payload.requestId, kind: 'error', message: e.message });
        })
        .finally(() => llmControllers.delete(payload.requestId));
    });
    ipcMain.on(IPC.llmCancel, (_e, requestId: string) => {
      llmControllers.get(requestId)?.abort();
      llmControllers.delete(requestId);
    });

    // P1-5: fold a finished Q&A into the rolling interview memo. Async and
    // off the critical answer path — renderer serializes calls per session.
    ipcMain.handle(
      IPC.memoUpdate,
      async (_e, p: { memo: string; question: string; answer: string }): Promise<string> => {
        const apiKey = settings.getLlmApiKey();
        if (!apiKey && settings.data.llm.backend !== 'codex') return '';
        try {
          const r = await chatOnce(
            llmConfig(),
            buildMemoUpdateMessages(p.memo ?? '', p.question ?? '', p.answer ?? ''),
            { maxTokens: 700, temperature: 0.2 },
          );
          return clampMemo(r.text);
        } catch (e) {
          console.warn('[memo] update failed:', (e as Error).message);
          return '';
        }
      },
    );

    // Cheap one-shot translation to Chinese (inline transcript 对照; off-session,
    // no history pollution). Uses the fast text model (deepseek-chat).
    ipcMain.handle(IPC.translateText, async (_e, text: string) => {
      const apiKey = settings.getLlmApiKey();
      if (!apiKey && settings.data.llm.backend !== 'codex') throw new Error(T().noApiKeyShort);
      const r = await chatStream(
        llmConfig(),
        buildTranslateMessages(text),
        { onDelta: () => {} },
      );
      return r.text;
    });

    let screenshotBusy=false;
    ipcMain.on('mac:screenshot-ask',(_event,payload:{captureId:string;requestId:string})=>{
      if(_event.sender!==win?.webContents||typeof payload?.requestId!=='string'||payload.requestId.length>100)return;
      if(isolatedSmoke){
        if(!process.env.MC_SMOKE_INBOX)return;
        try{screenshotVault.take(payload.captureId);for(const provider of ['deepseek','codex']){smokeCalls.push({provider,mode:'screenshot-inbox'});win?.webContents.send(IPC.llmEvent,{requestId:payload.requestId+'-'+provider,kind:'done',text:'虚构截图链路测试：无真实模型请求。'});}}catch{}
        return;
      }
      const emit=(provider:'deepseek'|'codex',ev:Omit<LlmEvent,'requestId'>)=>win?.webContents.send(IPC.llmEvent,{...ev,requestId:payload.requestId+'-'+provider});
      let image:string;
      try{image=screenshotVault.take(payload.captureId);if(screenshotBusy)throw new Error('上一张截图仍在回答，请停止或等待完成后重新截图。');}
      catch(error){for(const provider of ['deepseek','codex'] as const)emit(provider,{kind:'error',message:(error as Error).message} as any);return;}
      screenshotBusy=true;
      void dualScreenshot({requestId:payload.requestId,image,answerLang:settings.data.llm.answerLang,config:llmConfig(),
        emit:event=>win?.webContents.send(IPC.llmEvent,event),
        register:(id,ac)=>llmControllers.set(id,ac),unregister:id=>llmControllers.delete(id),
      }).catch(()=>{for(const provider of ['deepseek','codex'] as const)win?.webContents.send(IPC.llmEvent,{requestId:payload.requestId+'-'+provider,kind:'error',message:'截图无效，未发送。'});})
        .finally(()=>{screenshotBusy=false;});
    });
    app.on('before-quit',()=>{for(const ac of llmControllers.values())ac.abort();screenshotVault.clear();screenshotHost?.stop();});

    // ---- R5: screenshot -> vision model. Our own window is excluded from
    // the capture automatically (content protection). ----
    ipcMain.on(
      IPC.shotAsk,
      (_e, payload: { requestId: string; question: string; background?: string; imageDataUrl?: string }) => {
      const sendEv = (ev: LlmEvent) => win?.webContents.send(IPC.llmEvent, ev);
      const vision = settings.data.vision;
      const apiKey = settings.getVisionApiKey();
      if (!vision.baseUrl || !vision.model || !apiKey) {
        sendEv({
          requestId: payload.requestId,
          kind: 'error',
          message: T().noVision,
        });
        return;
      }
      const ac = new AbortController();
      llmControllers.set(payload.requestId, ac);
      // region mode provides a pre-cropped image; else capture the full screen
      const imgP = payload.imageDataUrl
        ? Promise.resolve(payload.imageDataUrl)
        : desktopCapturer
            .getSources({ types: ['screen'], thumbnailSize: { width: 1600, height: 900 } })
            .then((sources) => sources[0].thumbnail.toDataURL());
      imgP
        .then((dataUrl) =>
          visionChat(
            { baseUrl: vision.baseUrl!, model: vision.model!, apiKey, proxyUrl: vision.proxyUrl },
            buildVisionMessages(payload.question, dataUrl, payload.background || knowledge.text,settings.data.llm.answerLang),
            ac.signal,
          ),
        )
        .then((text) => {
          sendEv({ requestId: payload.requestId, kind: 'delta', text });
          sendEv({ requestId: payload.requestId, kind: 'done', text });
        })
        .catch((e: Error) => {
          if (ac.signal.aborted) return;
          console.error('[vision] request failed:', e.message);
          sendEv({ requestId: payload.requestId, kind: 'error', message: e.message });
        })
        .finally(() => llmControllers.delete(payload.requestId));
    });

    // ---- ASR: warm the worker at launch (PLAN §6.3) ----
    asr.onEvent((ev: AsrEvent) => {
      if (ev.kind === 'segment') {
        const e2e = ev.timings.inferEndTs - ev.timings.speechEndTs;
        console.log(`[asr] #${ev.id} (${ev.lang ?? '?'}, ${ev.audioMs}ms audio, e2e ${e2e}ms)`);
      } else if (ev.kind === 'ready') {
        console.log(`[asr] ready ep=${ev.ep} load=${ev.loadMs}ms warm=${ev.warmMs}ms gpuSuspect=${ev.gpuSuspect}`);
        if (process.env.MC_E2E_QUIT_ON_ASR_READY === '1') {
          setTimeout(() => app.quit(), 250);
        }
      } else if (ev.kind === 'error') {
        console.error(`[asr] error (fatal=${ev.fatal}): ${ev.message}`);
        // only fatal events belong in the support report — a transient
        // per-segment failure would flood the 50-entry buffer
        if (ev.fatal) recordDiagnosticError('asr', ev.message);
        if (ev.fatal) {
          // engine diagnostics are deliberately English (they end up in logs
          // and in the diagnostics report); the sentence AROUND them is the
          // part the user reads, so it gets localized here
          win?.webContents.send(IPC.asrEvent, { ...ev, message: T().asrEngineFail(ev.message) });
          return;
        }
      } else if (ev.kind === 'status') {
        console.log(`[asr] status=${ev.state} queued=${ev.queuedSegments}`);
      }
      win?.webContents.send(IPC.asrEvent, ev);
    });

    // First run (or MC_FORCE_ONBOARDING=1 for testing): the wizard owns the
    // whole startup — no overlay window, no ASR worker, no sidecar spawn.
    if (process.env.MC_FORCE_ONBOARDING === '1' || !settings.data.onboarding.completed) {
      openSetupWindow();
    } else {
      startMainApp();
    }
  });

  app.on('activate',()=>{if(win)showWindow();else if(setupWin){setupWin.show();setupWin.focus();}});
  app.on('second-instance', () => {
    if(win){showWindow();return;}
    const target = setupWin ?? win;
    if (target?.isMinimized()) target.restore();
    target?.show();
    target?.focus();
  });

  app.on('before-quit', () => {
    quitting = true;
    clearInterval(inboxTimer);
    globalShortcut.unregisterAll();
    tray.destroy();
    void asr.stop();
    void sidecar.stop();
  });

  /**
   * Still a quit, tray or not: hiding the overlay does NOT close it, so this
   * only fires on a real teardown (app.quit() destroying the windows, or the
   * first-run wizard being closed before completion). A "close to tray" app
   * would return here instead — MeetingCopilot deliberately has no window
   * close button that leaves the app running headless without a window.
   */
  app.on('window-all-closed', () => {
    app.quit();
  });
}
