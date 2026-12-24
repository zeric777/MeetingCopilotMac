import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnswerLang,
  AsrEvent,
  KbSlot,
  LlmAskPayload,
  PublicSettings,
  StoredSession,
} from '../shared/protocol';
import {
  appendSegment,
  nextSegmentId,
  percentile,
  reindexSegments,
  type TranscriptSegment,
} from '../shared/transcript';
import { isLikelyQuestion } from '../shared/textHeuristics';
import { captureKindForPlatform } from '../shared/platform';
import { answerProviders,needsAnswerTranslation } from '../shared/answerPresentation';
import { deriveServiceHealth } from '../shared/healthState';
import { LoopbackCapture } from './audio/loopbackCapture';
import { MicCapture, listMics } from './audio/micCapture';
import { TranscriptPanel } from './components/TranscriptPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { ServiceHealthPanel } from './components/ServiceHealthPanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { HelpPanel } from './components/HelpPanel';
import { ProjectMaterials } from './components/ProjectMaterials';
import { WindowSelect } from './components/WindowSelect';
import {selectHistoryTurns,recentProjectIds} from '../shared/history';
import {companyRelevant,routeProjectQuestion,mergeProjectDocuments,replaceProjectDocuments,type ProjectTopic,type ProjectPlan} from '../shared/projectContext';
import { StatusBar } from './components/StatusBar';
import { AnswerSession, type AnswerTurn } from './components/AnswerSession';
import { I18nProvider, getDict, type Dict } from './i18n';

export interface AsrUiState {
  phase: 'loading' | 'ready' | 'error';
  ep?: string;
  gpuSuspect?: boolean;
  workerState: 'loading' | 'listening' | 'speech' | 'transcribing' | 'stopped';
  lastError?: string;
}

export interface HudStats {
  lastE2eMs?: number;
  lastInferMs?: number;
  p50?: number;
  p95?: number;
  count: number;
}

const MAX_TURNS = 200;
// v2: only the last 8 turns ride along verbatim — the rolling memo carries
// older context, keeping per-request tokens flat as the interview runs long
const HISTORY_TURNS = 8;

let seq = 0;
const uid = (p: string) => `${p}-${++seq}-${Date.now()}`;

function newSession(name: string): StoredSession {
  return { id: uid('s'), name, createdAt: Date.now(), turns: [], segments: [] };
}

/** legacy single-slot KB → resume slot (dual-slot material, P0-2) */
function migrateKbSlots(s: StoredSession, fallbackName: string): StoredSession {
  if (!s.kbText || s.resumeText) return s;
  const { kbName, kbText, ...rest } = s;
  return { ...rest, resumeName: kbName ?? fallbackName, resumeText: kbText };
}

/** first-question topic → a short session title */
function deriveName(text: string, fallback: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return fallback;
  return t.length > 14 ? t.slice(0, 14) + '…' : t;
}

export function App() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [asr, setAsr] = useState<AsrUiState>({ phase: 'loading', workerState: 'loading' });
  const [capturing, setCapturing] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showProjects,setShowProjects]=useState(false);
  const projectTopics=useRef(new Map<string,ProjectTopic>());
  const [screenshotNotice,setScreenshotNotice]=useState('');
  const [languageError,setLanguageError]=useState('');
  const [showHealth, setShowHealth] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showHud, setShowHud] = useState(true);
  const [hud, setHud] = useState<HudStats>({ count: 0 });
  const [continuous, setContinuous] = useState(false);
  const [mics, setMics] = useState<{ deviceId: string; label: string }[]>([]);
  const [micActive, setMicActive] = useState(false);
  useEffect(()=>{
    if(window.mc.platform!=='darwin'||!navigator.mediaDevices)return;
    let live=true;const refresh=()=>{void listMics().then(items=>{if(live)setMics(items);}).catch(()=>undefined);};
    refresh();navigator.mediaDevices.addEventListener('devicechange',refresh);
    return()=>{live=false;navigator.mediaDevices.removeEventListener('devicechange',refresh);};
  },[]);

  const [partials, setPartials] = useState<{ them?: string; me?: string }>({});
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [currentId, setCurrentId] = useState<string>('');
  const [kbNotice, setKbNotice] = useState<string | null>(null);

  const loopbackRef = useRef<LoopbackCapture | null>(null);
  const themInputRef = useRef<MicCapture | null>(null);
  const micRef = useRef<MicCapture | null>(null);
  const settingsRef = useRef<PublicSettings | null>(null);
  const e2eSamples = useRef<number[]>([]);
  const sessionsRef = useRef<StoredSession[]>([]);
  const currentIdRef = useRef<string>('');
  const answerLangRef = useRef<AnswerLang>('chinese');
  const loaded = useRef(false);
  const visibleAnswers=useRef<string[]>([]);
  const translateEnabled=useRef(false);
  const translationJobs=useRef(new Map<string,{requestId:string;sessionId:string;turnId:string;source:string;language:AnswerLang}>());

  // UI language: settings-driven; ref mirror so stable callbacks stay fresh
  const t = getDict(settings?.ui.lang);
  const tRef = useRef<Dict>(t);
  tRef.current = t;

  if (!loopbackRef.current) loopbackRef.current = new LoopbackCapture();
  if (!themInputRef.current) themInputRef.current = new MicCapture();
  if (!micRef.current) micRef.current = new MicCapture();
  settingsRef.current = settings;
  sessionsRef.current = sessions;
  currentIdRef.current = currentId;

  const current = useMemo(
    () => sessions.find((s) => s.id === currentId) ?? null,
    [sessions, currentId],
  );
  const segments = current?.segments ?? [];

  const patchSession = useCallback((id: string, fn: (s: StoredSession) => StoredSession) => {
    setSessions((list) => list.map((s) => (s.id === id ? fn(s) : s)));
  }, []);

  const translateAnswers=useCallback((ids:string[],language:AnswerLang)=>{
    const sid=currentIdRef.current;const session=sessionsRef.current.find(x=>x.id===sid);
    for(const turn of session?.turns.filter(x=>ids.includes(x.id))??[]){
      if(!needsAnswerTranslation(turn,language)||turn.translationError)continue;
      const key=sid+':'+turn.id+':'+language;if(translationJobs.current.has(key))continue;
      if(!turn.provider){patchSession(sid,s=>({...s,turns:s.turns.map(t=>t.id===turn.id?{...t,translationError:'历史回答未记录来源，无法自动选择翻译后端；原文保留。'}:t)}));continue;}
      const requestId=uid('answer-translation');const source=turn.text;
      translationJobs.current.set(key,{requestId,sessionId:sid,turnId:turn.id,source,language});
      patchSession(sid,s=>({...s,turns:s.turns.map(t=>t.id===turn.id?{...t,translatingTo:language,translationError:undefined}:t)}));
      void window.mc.translateAnswer({requestId,provider:turn.provider,language,text:source}).then(text=>{
        patchSession(sid,s=>({...s,turns:s.turns.map(t=>t.id===turn.id&&t.text===source?{...t,translatingTo:undefined,translationError:undefined,translationSource:source,translations:{...(t.translationSource===source?t.translations:{}),[language]:text}}:t)}));
      }).catch(()=>{
        patchSession(sid,s=>({...s,turns:s.turns.map(t=>t.id===turn.id&&t.text===source?{...t,translatingTo:undefined,translationError:'翻译未完成，原文保留。切换语言可重试。'}:t)}));
      });
    }
  },[patchSession]);
  const visibleAnswersChanged=useCallback((ids:string[])=>{visibleAnswers.current=ids;if(translateEnabled.current)translateAnswers(ids,answerLangRef.current);},[translateAnswers]);
  useEffect(()=>{
    // Keep the request reserved until React has committed its result/error.
    // A resolved promise can otherwise precede the next render and submit twice.
    for(const [key,job] of translationJobs.current){
      const turn=sessions.find(s=>s.id===job.sessionId)?.turns.find(t=>t.id===job.turnId);
      if(!turn||turn.text!==job.source){window.mc.llmCancel(job.requestId);translationJobs.current.delete(key);}
      else if(turn.translationError||(turn.translationSource===job.source&&turn.translations?.[job.language]))translationJobs.current.delete(key);
    }
    if(translateEnabled.current)translateAnswers(visibleAnswers.current,answerLangRef.current);
  },[sessions,currentId,settings?.llm.answerLang,translateAnswers]);
  useEffect(()=>()=>{for(const job of translationJobs.current.values())window.mc.llmCancel(job.requestId);translationJobs.current.clear();},[]);

  const appendTurn = useCallback(
    (sessionId: string, turn: AnswerTurn) => {
      patchSession(sessionId, (s) => {
        const turns = [...s.turns, turn];
        return { ...s, turns: turns.length > MAX_TURNS ? turns.slice(turns.length - MAX_TURNS) : turns };
      });
    },
    [patchSession],
  );

  const buildHistory = useCallback((provider?:'deepseek'|'codex',plan?:ProjectPlan): { role: 'user' | 'assistant'; content: string }[] => {
    const s = sessionsRef.current.find((x) => x.id === currentIdRef.current);
    if (!s) return [];
    const done = selectHistoryTurns(s.turns,provider,plan,HISTORY_TURNS);
    return done.flatMap((t) => [
      { role: 'user' as const, content: t.label },
      { role: 'assistant' as const, content: t.text },
    ]);
  }, []);

  /** current session's dual-slot material (resume / JD / rolling memo) */
  const currentMaterial = useCallback((): { resume?: string; jd?: string; memo?: string } => {
    const s = sessionsRef.current.find((x) => x.id === currentIdRef.current);
    return {
      resume: s?.resumeText || undefined,
      jd: s?.jdText || undefined,
      memo: s?.memo || undefined,
    };
  }, []);

  /** P1-6: ask main to warm the DeepSeek prefix cache for the current material */
  const prewarm = useCallback(
    (immediate: boolean) => {
      const active=sessionsRef.current.find(x=>x.id===currentIdRef.current);
      if(active?.projectContextEnabled!==undefined){window.mc.prewarm({disablePersonal:true});return;}
      const m = currentMaterial();
      window.mc.prewarm({ resume: m.resume, jd: m.jd, immediate });
    },
    [currentMaterial],
  );

  // P1-5: rolling memo — fold each finished Q&A in asynchronously, one update
  // at a time per session (promise chain), never on the answer critical path
  const memoChain = useRef(new Map<string, Promise<void>>());
  const enqueueMemoUpdate = useCallback(
    (sid: string, question: string, answer: string) => {
      if (!question.trim() || !answer.trim()) return;
      const prev = memoChain.current.get(sid) ?? Promise.resolve();
      const next = prev
        .then(async () => {
          const old = sessionsRef.current.find((x) => x.id === sid)?.memo ?? '';
          const memo = await window.mc.memoUpdate({ memo: old, question, answer });
          if (memo) patchSession(sid, (s) => ({ ...s, memo }));
        })
        .catch(() => {});
      memoChain.current.set(sid, next);
    },
    [patchSession],
  );

  /** auto-name a session from its first real question (once) */
  const maybeTitle = useCallback(
    (sid: string, text?: string) => {
      if (!text?.trim()) return;
      patchSession(sid, (s) =>
        s.titled ? s : { ...s, name: deriveName(text, tRef.current.app.newSession), titled: true },
      );
    },
    [patchSession],
  );

  const askLlm = useCallback(
    (mode: 'segment' | 'continuous' | 'free' | 'translate', text?: string) => {
      const sid = currentIdRef.current;
      if (!sid) return;
      const requestId = uid('req');
      const segs = sessionsRef.current.find((x) => x.id === sid)?.segments ?? [];
      // continuous: resolve the actual question NOW — the other party's latest
      // line — so the turn label (and thus session history) carries the real
      // question instead of a constant '对方最新发言' (v1 history-label bug)
      let question = text;
      if (mode === 'continuous') {
        for (let i = segs.length - 1; i >= 0; i--) {
          if ((segs[i].speaker ?? 'them') === 'them') {
            question = segs[i].text;
            break;
          }
        }
      }
      const label = question ?? (mode === 'continuous' ? tRef.current.app.latestRemark : '');
      const session=sessionsRef.current.find(s=>s.id===sid);
      let plan:ProjectPlan|undefined;
      if(session?.projectContextEnabled!==undefined&&mode!=='translate'){
        const index=mode==='segment'?segs.findLastIndex(s=>s.text===question):mode==='continuous'?segs.findLastIndex(s=>(s.speaker??'them')==='them'):-1;
        const currentSeg=index>=0?segs[index]:undefined;
        const before=currentSeg?segs.slice(0,index).filter(s=>(s.speaker??'them')===(currentSeg.speaker??'them')&&currentSeg.startTs-s.endTs>=0&&currentSeg.startTs-s.endTs<180000).slice(-3).map(s=>s.text):undefined;
        plan=routeProjectQuestion(question??'',session.projectContextEnabled?session.projectDocuments??[]:[],{topic:mode==='free'?projectTopics.current.get(sid):undefined,priorQuestions:before,fullText:session.projectReferenceMode==='full',recent:{ids:recentProjectIds(session.turns)}});
        if(plan.topic)projectTopics.current.set(sid,plan.topic);else projectTopics.current.delete(sid);
      }
      const company=mode!=='translate'&&session&&(session.companyBrief||session.targetRole||session.jdText)&&companyRelevant(question??'',session.companyName,session.targetRole)?{companyName:session.companyName,companyBrief:session.companyBrief,targetRole:session.targetRole,companyJd:session.jdText}:undefined;
      const webSearch=mode!=='translate'&&session?.webSearchEnabled!==false;
      const providers=answerProviders(!!settingsRef.current?.ui.dualAnswers,mode);
      const groupId=providers.length===2?requestId:undefined;
      for(const provider of providers)appendTurn(sid, { id: provider?requestId+'-'+provider:requestId, provider:provider??(settingsRef.current?.llm.backend==='codex'?'codex':'deepseek'),groupId,answerLang:answerLangRef.current,kind: mode, label,contextKind:plan?.kind,contextKey:plan?.key,projectIds:plan?.ids.length?plan.ids:undefined,referenceLabel:[plan?.label,company?'目标公司/岗位资料':''].filter(Boolean).join(' · ')||undefined, text: '', status: 'streaming' });
      if (mode === 'segment' || mode === 'free') maybeTitle(sid, text);
      const material = mode === 'translate'||(plan&&plan.kind!=='personal') ? {} : currentMaterial();
      if(plan?.ids.length&&!plan.example&&!/(自我介绍|介绍.{0,4}自己|tell me about yourself)/i.test(question??'')){material.resume=undefined;if(!/(岗位|职位|应聘|适合|JD)/i.test(question??''))material.jd=undefined;}
      const payload: LlmAskPayload = {
        requestId,
        mode,
        question: mode === 'free' ? undefined : question,
        freeQuestion: mode === 'free' ? text : undefined,
        recentTranscript: mode==='segment'?(question?[question]:[]):segs.slice(-30).map((s) => s.text),
        answerLang: answerLangRef.current,
        history: mode === 'translate' ? undefined : buildHistory(),
        ...material,
        ...(company??{}),
        ...(plan?{contextPolicy:plan.kind,projectReference:plan.reference,projectFullText:plan.fullText,projectExample:plan.example,memo:undefined,recentTranscript:[],background:undefined}:{}),
      };
      for(const provider of providers)window.mc.llmAsk({...payload,webSearch:webSearch&&provider!=='codex',requestId:provider?requestId+'-'+provider:requestId,provider,history:mode==='translate'?undefined:buildHistory(provider,plan)});
    },
    [appendTurn, buildHistory, currentMaterial, maybeTitle],
  );

  const askShot = useCallback(
    (question: string, imageDataUrl?: string) => {
      const sid = currentIdRef.current;
      if (!sid) return;
      const requestId = uid('shot');
      appendTurn(sid, {
        id: requestId,
        kind: 'vision',
        label: question || tRef.current.app.readShot,
        text: '',
        status: 'streaming',
      });
      maybeTitle(sid, question || tRef.current.app.shotQuestion);
      const m = currentMaterial();
      const background = [m.resume, m.jd].filter(Boolean).join('\n\n') || undefined;
      window.mc.shotAsk({ requestId, question, background, imageDataUrl });
    },
    [appendTurn, currentMaterial, maybeTitle],
  );

  /** region screenshot flow (📷 button or hotkey): drag a region, then ask */
  const doRegionShot = useCallback(async () => {
    const img = await window.mc.pickRegion();
    if (img) askShot('', img);
  }, [askShot]);

  // ---- boot: load settings + sessions ----
  useEffect(() => {
    void window.mc.getSettings().then((s) => {
      setSettings(s);
      answerLangRef.current = s.llm.answerLang;
    });
    void window.mc.loadSessions().then((f) => {
      if (f.sessions.length) {
        // heal legacy duplicate segment ids (worker counter used to reset per
        // engine rebuild — translations then landed on multiple bubbles)
        setSessions(
          f.sessions.map((s) =>
            migrateKbSlots(
              { ...s,turns:s.turns.map(t=>({...t,translatingTo:undefined,translationError:undefined})), segments: reindexSegments(s.segments ?? []) },
              tRef.current.app.legacyKbName,
            ),
          ),
        );
        setCurrentId(f.currentId && f.sessions.some((s) => s.id === f.currentId) ? f.currentId : f.sessions[0].id);
      } else {
        const s = newSession(tRef.current.app.sessionN(1));
        setSessions([s]);
        setCurrentId(s.id);
      }
      loaded.current = true;
    });

    const handleAsrEvent = (ev: AsrEvent) => {
      if (ev.kind === 'ready') {
        setAsr((s) => ({ ...s, phase: 'ready', ep: ev.ep, gpuSuspect: ev.gpuSuspect, workerState: 'listening' }));
      } else if (ev.kind === 'status') {
        setAsr((s) => ({ ...s, workerState: ev.state }));
      } else if (ev.kind === 'error') {
        setAsr((s) => ({ ...s, phase: ev.fatal ? 'error' : s.phase, lastError: ev.message }));
      } else if (ev.kind === 'partial') {
        setPartials((p) => ({ ...p, [ev.speaker]: ev.text }));
      } else if (ev.kind === 'segment') {
        setPartials((p) => ({ ...p, [ev.speaker]: undefined })); // final replaces the live partial
        const e2eMs = Date.now() - ev.timings.speechEndTs;
        const inferMs = ev.timings.inferEndTs - ev.timings.inferStartTs;
        e2eSamples.current.push(e2eMs);
        if (e2eSamples.current.length > 200) e2eSamples.current.shift();
        setHud({
          lastE2eMs: e2eMs,
          lastInferMs: inferMs,
          p50: percentile(e2eSamples.current, 50),
          p95: percentile(e2eSamples.current, 95),
          count: e2eSamples.current.length,
        });
        const sid = currentIdRef.current;
        setSessions((list) =>
          list.map((s) =>
            s.id === sid
              ? {
                  ...s,
                  segments: appendSegment(s.segments ?? [], {
                    // NOT ev.id: the worker counter resets per engine rebuild,
                    // duplicating ids inside a persisted session
                    id: nextSegmentId(s.segments ?? []),
                    text: ev.text,
                    lang: ev.lang,
                    speaker: ev.speaker,
                    startTs: ev.timings.speechStartTs,
                    endTs: ev.timings.speechEndTs,
                    e2eMs,
                    inferMs,
                  }),
                }
              : s,
          ),
        );
      }
    };
    const off = window.mc.onAsrEvent(handleAsrEvent);
    // instant-ready cloud engines emit ready/status BEFORE this subscription
    // exists — pull the last ones so the UI never sticks at "模型加载中"
    void window.mc.asrReplay().then(({ ready, status }) => {
      if (ready) handleAsrEvent(ready);
      if (status) handleAsrEvent(status);
    });

    const offLlm = window.mc.onLlmEvent((ev) => {
      setSessions((list) =>
        list.map((s) => ({
          ...s,
          turns: s.turns.map((t) => {
            if (t.id !== ev.requestId) return t;
            if (ev.kind === 'search') return { ...t, referenceLabel: [t.referenceLabel, '已联网搜索：' + ev.query].filter(Boolean).join(' · ') };
            if (ev.kind === 'delta') return { ...t, text: t.text + ev.text };
            if (ev.kind === 'done') return { ...t, text: ev.text || t.text, status: 'done' };
            return { ...t, status: 'error', error: ev.message };
          }),
        })),
      );
      // fold finished ANSWER turns into the session memo (async, off-path);
      // translate/vision turns are not interview Q&A
      if (ev.kind === 'done') {
        const s = sessionsRef.current.find((x) => x.turns.some((t) => t.id === ev.requestId));
        const t = s?.turns.find((x) => x.id === ev.requestId);
        if (s && t && !t.contextKind&&!t.groupId && (t.kind === 'segment' || t.kind === 'continuous' || t.kind === 'free')) {
          enqueueMemoUpdate(s.id, t.label, ev.text || t.text);
        }
      }
    });

    void window.mc.screenshotStatus().then(setScreenshotNotice);
    const offScreenshotStatus=window.mc.onScreenshotStatus(setScreenshotNotice);
    const offNative=window.mc.onNativeScreenshot((captureId,source)=>{
      const sid=currentIdRef.current;if(!sid)return;
      const requestId=uid('native-shot');
      for(const provider of ['deepseek','codex'] as const)appendTurn(sid,{id:requestId+'-'+provider,groupId:requestId,provider,answerLang:answerLangRef.current,kind:'vision',label:source?.startsWith('sck-')?'Control＋2 截图问答':'苹果截图问答',text:'',status:'streaming'});
      window.mc.nativeScreenshotAsk({captureId,requestId});
    });
    const offShot = window.mc.onShotHotkey(() => void doRegionShot());

    window.__mcAutoStart = () => void startCapture();
    // visual-QA hooks (MC_MAIN_SHOT in electron/main.ts): open a panel from the
    // main process so it can be screenshotted
    window.__mcOpenSettings = () => setShowSettings(true);
    window.__mcOpenHelp = () => setShowHelp(true);
    return () => {
      off();
      offLlm();
      offShot();offNative();offScreenshotStatus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(()=>{if(currentId)window.mc.nativeScreenshotReady();},[currentId]);

  // ---- persist sessions (debounced) ----
  useEffect(() => {
    if (!loaded.current) return;
    const t = setTimeout(() => window.mc.saveSessions({ sessions, currentId }), 400);
    return () => clearTimeout(t);
  }, [sessions, currentId]);

  // ---- apply UI theme + answer font scale to the document root ----
  useEffect(() => {
    const ui = settings?.ui;
    if (!ui) return;
    document.documentElement.dataset.fontScale = ui.fontScale ?? 'medium';
    const apply = () => {
      const mode = ui.theme ?? 'dark';
      const dark =
        mode === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : mode === 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    if ((ui.theme ?? 'dark') !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings]);

  // auto-dismiss the KB parse notice
  useEffect(() => {
    if (!kbNotice) return;
    const t = setTimeout(() => setKbNotice(null), 8000);
    return () => clearTimeout(t);
  }, [kbNotice]);

  // switching sessions swaps the material → prefix dirty (reheats if capturing)
  useEffect(() => {
    if (!loaded.current || !currentId) return;
    prewarm(false);
  }, [currentId,current?.projectContextEnabled, prewarm]);

  // continuous mode: only the OTHER party's questions trigger it (never my own
  // mic), question-gated + append, per current session.
  const lastSeg = segments.length ? segments[segments.length - 1] : null;
  useEffect(() => {
    if (!continuous || !lastSeg) return;
    if ((lastSeg.speaker ?? 'them') !== 'them') return; // ignore my own voice
    if (!isLikelyQuestion(lastSeg.text)) return;
    const timer = setTimeout(() => askLlm('continuous'), 1100);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continuous, lastSeg?.id, lastSeg?.endTs]);

  // Windows: Electron system loopback. macOS/Linux: selected ordinary input
  // (typically a virtual audio device for meeting/system audio).
  const startCapture = useCallback(async () => {
    const inputMode = captureKindForPlatform(window.mc.platform) === 'input';
    const cap = inputMode ? themInputRef.current! : loopbackRef.current!;
    if (cap.running) return;
    try {
      if (inputMode) {
        await themInputRef.current!.start(
          settingsRef.current?.audio.themDeviceId,
          (buf, ts) => window.mc.sendPcm(buf, ts, 'them'),
          { audioProcessing: false },
        );
        void listMics().then(setMics).catch(() => undefined);
      } else {
        await loopbackRef.current!.start((buf, ts) => window.mc.sendPcm(buf, ts, 'them'));
      }
      window.mc.captureStarted();
      setCapturing(true);
      prewarm(true); // ▶ = the meeting starts — build the KV prefix cache now
    } catch (e) {
      setAsr((s) => ({ ...s, lastError: tRef.current.app.captureStartFail((e as Error).message) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopCapture = useCallback(async () => {
    const cap =
      captureKindForPlatform(window.mc.platform) === 'input'
        ? themInputRef.current!
        : loopbackRef.current!;
    await cap.stop();
    window.mc.captureStopped();
    setCapturing(false);
  }, []);

  // 🎤 独立麦克风采集：只转麦克风(我)，与系统声音互不影响，按钮直接控制起停
  const toggleMicCapture = useCallback(async () => {
    const mic = micRef.current!;
    if (mic.running) {
      await mic.stop();
      setMicActive(false);
      return;
    }
    try {
      await mic.start(settings?.audio.micDeviceId, (buf, ts) => window.mc.sendPcm(buf, ts, 'me'));
      setMicActive(true);
      if (mics.length === 0) void listMics().then(setMics);
    } catch (e) {
      setAsr((s) => ({ ...s, lastError: tRef.current.app.micStartFail((e as Error).message) }));
    }
  }, [settings, mics]);

  const setSeg = useCallback(
    (segId: number, patch: Partial<TranscriptSegment>) => {
      const sid = currentIdRef.current;
      setSessions((list) =>
        list.map((s) =>
          s.id === sid
            ? { ...s, segments: (s.segments ?? []).map((g) => (g.id === segId ? { ...g, ...patch } : g)) }
            : s,
        ),
      );
    },
    [],
  );

  const translateSegment = useCallback(
    (seg: TranscriptSegment) => {
      if (seg.translating) return; // re-translating an already-translated bubble is allowed
      setSeg(seg.id, { translating: true });
      window.mc
        .translate(seg.text)
        .then((zh) => setSeg(seg.id, { translation: zh, translating: false }))
        .catch(() => setSeg(seg.id, { translation: tRef.current.app.translateFail, translating: false }));
    },
    [setSeg],
  );

  const toggleStealth = useCallback(async () => {
    if (!settings) return;
    const on = await window.mc.setStealth(!settings.ui.stealth);
    setSettings({ ...settings, ui: { ...settings.ui, stealth: on } });
  }, [settings]);

  const toggleAnswerLang = useCallback(async () => {
    const next:AnswerLang=answerLangRef.current==='chinese'?'english':'chinese';
    try{
      const updated=await window.mc.setSettings({llm:{answerLang:next}});answerLangRef.current=next;setSettings(updated);setLanguageError('');
      translateEnabled.current=true;
      patchSession(currentIdRef.current,s=>({...s,turns:s.turns.map(t=>({...t,translationError:undefined}))}));
      translateAnswers(visibleAnswers.current,next);
    }catch{setLanguageError('语言设置未保存，请重试。');}
  },[patchSession,translateAnswers]);

  const toggleAnswerModel = useCallback(async () => {
    if (!settings) return;
    const updated = await window.mc.setSettings({ llm: { answerWithVision: !settings.llm.answerWithVision } });
    setSettings(updated);
  }, [settings]);

  const selectMic = useCallback(
    async (deviceId: string) => {
      const updated = await window.mc.setSettings({ audio: { micDeviceId: deviceId || undefined } });
      setSettings(updated);
      // if the mic is currently on, restart it on the newly chosen device
      const mic = micRef.current!;
      if (mic.running) {
        await mic.stop();
        await mic
          .start(deviceId || undefined, (buf, ts) => window.mc.sendPcm(buf, ts, 'me'))
          .catch(() => setMicActive(false));
      }
    },
    [],
  );

  const selectThemInput = useCallback(async (deviceId: string) => {
    const updated = await window.mc.setSettings({ audio: { themDeviceId: deviceId || undefined } });
    setSettings(updated);
    settingsRef.current = updated;
    const input = themInputRef.current!;
    if (input.running) {
      await input.stop();
      await input
        .start(
          deviceId || undefined,
          (buf, ts) => window.mc.sendPcm(buf, ts, 'them'),
          { audioProcessing: false },
        )
        .catch((e) => {
          window.mc.captureStopped();
          setCapturing(false);
          setAsr((s) => ({ ...s, lastError: tRef.current.app.themInputSwitchFail((e as Error).message) }));
        });
    }
  }, []);

  const clearTranscript = useCallback(() => {
    patchSession(currentIdRef.current, (s) => ({ ...s, segments: [] }));
  }, [patchSession]);

  const cancelTurn = useCallback(
    (id: string) => {
      window.mc.llmCancel(id);
      patchSession(currentIdRef.current, (s) => ({
        ...s,
        turns: s.turns.map((t) => (t.id === id ? { ...t, status: 'error', error:'已停止' } : t)),
      }));
    },
    [patchSession],
  );

  const createSession = useCallback(() => {
    const s = newSession(tRef.current.app.sessionN(sessionsRef.current.length + 1));
    setSessions((list) => [...list, s]);
    setCurrentId(s.id);
  }, []);

  const deleteSession = useCallback((id: string) => {
    setSessions((list) => {
      const next = list.filter((s) => s.id !== id);
      if (next.length === 0) {
        const s = newSession(tRef.current.app.sessionN(1));
        setCurrentId(s.id);
        return [s];
      }
      setCurrentId((cur) => (cur === id ? next[0].id : cur));
      return next;
    });
  }, []);

  const renameSession = useCallback(
    (id: string, name: string) => {
      patchSession(id, (s) => ({ ...s, name: name.trim() || s.name, titled: true }));
    },
    [patchSession],
  );

  /** the overlays are mutually exclusive: one panel at a time, never stacked */
  const closePanels = useCallback(() => {
    setShowSettings(false);
    setShowHealth(false);
    setShowDiagnostics(false);
    setShowHelp(false);
  }, []);

  /**
   * Tray menu -> renderer (Phase 4 §A). Main only forwards what it cannot do
   * itself, and it has already made the window visible. 开始/停止转写
   * deliberately runs the SAME code path as the title-bar button, readiness
   * gate included, so the two can never disagree. Re-subscribed whenever that
   * state changes — cheaper and less error-prone than a fistful of refs.
   */
  useEffect(() => {
    return window.mc.onTrayCommand(({ command }) => {
      switch (command) {
        case 'toggle-capture':
          if (capturing) void stopCapture();
          else if (asr.phase === 'ready') void startCapture();
          return;
        case 'new-session':
          createSession();
          return;
        case 'open-settings':
          closePanels();
          setShowSettings(true);
          return;
        case 'open-health':
          closePanels();
          setShowHealth(true);
          return;
        case 'open-help':
          closePanels();
          setShowHelp(true);
          return;
      }
    });
  }, [capturing, asr.phase, startCapture, stopCapture, createSession, closePanels]);

  const pickKb = useCallback(
    async (slot: KbSlot) => {
      const r = await window.mc.pickKnowledge(slot);
      if (!r) return;
      if (!r.text.trim()) {
        // deterministic parsers return '' for scanned/image-only PDFs
        setKbNotice(tRef.current.app.kbNoText(r.name));
        return;
      }
      setKbNotice(null);
      patchSession(currentIdRef.current, (s) =>
        slot === 'resume'
          ? { ...s, resumeName: r.name, resumeText: r.text }
          : { ...s, jdName: r.name, jdText: r.text },
      );
      // material changed → reheat the prefix cache with the fresh bytes;
      // patchSession is async (React state), so pass the new slots directly
      window.mc.prewarm({
        disablePersonal:sessionsRef.current.find(s=>s.id===currentIdRef.current)?.projectContextEnabled!==undefined,
        resume: slot === 'resume' ? r.text : currentMaterial().resume,
        jd: slot === 'jd' ? r.text : currentMaterial().jd,
        immediate: true,
      });
    },
    [patchSession, currentMaterial],
  );

  const clearKb = useCallback(
    (slot: KbSlot) => {
      patchSession(currentIdRef.current, (s) =>
        slot === 'resume'
          ? { ...s, resumeName: undefined, resumeText: undefined }
          : { ...s, jdName: undefined, jdText: undefined },
      );
      // prefix went stale; reheats now if capturing, else at the next ▶
      window.mc.prewarm({
        disablePersonal:sessionsRef.current.find(s=>s.id===currentIdRef.current)?.projectContextEnabled!==undefined,
        resume: slot === 'resume' ? undefined : currentMaterial().resume,
        jd: slot === 'jd' ? undefined : currentMaterial().jd,
      });
    },
    [patchSession, currentMaterial],
  );

  /** the v1 -> v2 migration marks hand-configured profiles; show the notice
   * once until the user dismisses it (persisted in onboarding state) */
  const showUpgradeNotice =
    !!settings &&
    settings.version === 2 &&
    settings.onboarding.completed &&
    !!settings.onboarding.migratedFromV1 &&
    !settings.onboarding.dismissedUpgradePrompt;

  const dismissUpgradeNotice = async () => {
    const onboarding = await window.mc.saveOnboardingProgress({ dismissedUpgradePrompt: true });
    setSettings((s) => (s ? { ...s, onboarding } : s));
  };

  const visionReady =
    !!settings?.llm.answerWithVision &&
    !!settings?.vision.baseUrl &&
    !!settings?.vision.model &&
    !!settings?.vision.apiKeySet;

  /**
   * One derivation for the status chips, the health panel and the answer
   * gating (shared/healthState.ts). A missing LLM key disables the answer
   * buttons with an explanation instead of letting every click produce the
   * same main-process error turn — but it never blocks transcription.
   */
  const health = useMemo(
    () => (settings ? deriveServiceHealth({ settings, asr, capturing }) : null),
    [settings, asr, capturing],
  );
  const answersReady = health?.answersAvailable ?? true;

  return (
    <I18nProvider lang={settings?.ui.lang}>
    <div className="app">
      <header className="titlebar">
        <span className="brand">MeetingCopilot</span>
        <div className="titlebar-actions">
          <button
            className={capturing ? 'btn btn-live' : 'btn btn-primary'}
            onClick={() => (capturing ? void stopCapture() : void startCapture())}
            disabled={asr.phase !== 'ready'}
            title={
              captureKindForPlatform(window.mc.platform) === 'loopback'
                ? capturing
                  ? t.titlebar.stopTitle
                  : t.titlebar.startTitle
                : capturing
                  ? t.titlebar.stopInputTitle
                  : t.titlebar.startInputTitle
            }
          >
            {capturing ? t.titlebar.stop : t.titlebar.start}
          </button>
          {captureKindForPlatform(window.mc.platform) === 'input' && mics.length > 0 && (
            <WindowSelect className="mic-select" native={window.mc.platform!=='darwin'}
              value={settings?.audio.themDeviceId??''} onChange={value=>void selectThemInput(value)}
              label="对方音频输入" title={t.titlebar.themDeviceTitle}
              options={[{value:'',label:t.titlebar.themDeviceDefault},...mics.map(m=>({value:m.deviceId,label:m.label||t.titlebar.themDeviceDefault,shortLabel:(m.label||t.titlebar.themDeviceDefault).slice(0,14)}))]}/>

          )}
          {settings?.asr.backend==='apple-speech'&&<WindowSelect className="asr-language" native={window.mc.platform!=='darwin'} label="对方语音识别语言" title="对方主要说中文时选主要中文；主要说英文时选主要英文，可减少自动中英误选。" value={settings.asr.language} onChange={value=>{const language=value as 'auto'|'chinese'|'english';void window.mc.setSettings({asr:{language}}).then(setSettings).catch(()=>setLanguageError('识别语言未保存，请重试。'));}} options={[{value:'auto',label:'中英自动'},{value:'chinese',label:'主要中文'},{value:'english',label:'主要英文'}]}/>}

          <button
            className={continuous ? 'btn btn-on' : 'btn'}
            onClick={() => setContinuous((v) => !v)}
            title={t.titlebar.continuousTitle}
          >
            {t.titlebar.continuous}
          </button>
          <button
            className={settings?.llm.answerWithVision ? 'btn btn-on' : 'btn'}
            onClick={() => void toggleAnswerModel()}
            title={t.titlebar.modelTitle}
          >
            {settings?.llm.answerWithVision ? t.titlebar.vision : t.titlebar.textOnly}
          </button>
          <button className="btn" aria-label="切换答案语言" onClick={() => void toggleAnswerLang()} title="切换后续答案语言，并翻译当前所选问题的两份回答（各自服务商、各用额度；保留原文）">
            {t.titlebar.answerLang(settings?.llm.answerLang === 'english')}
          </button>
          <button
            className={micActive ? 'btn btn-live' : 'btn'}
            onClick={() => void toggleMicCapture()}
            title={t.titlebar.micTitle}
          >
            {micActive ? t.titlebar.micOn : t.titlebar.micOff}
          </button>
          {micActive && mics.length > 0 && (
            <WindowSelect className="mic-select" native={window.mc.platform!=='darwin'}
              value={settings?.audio.micDeviceId??''} onChange={value=>void selectMic(value)}
              label="本人麦克风输入" title={t.titlebar.micDeviceTitle}
              options={[{value:'',label:t.titlebar.micDefault},...mics.map(m=>({value:m.deviceId,label:m.label||t.titlebar.micDefault,shortLabel:(m.label||t.titlebar.micDefault).slice(0,10)}))]}/>

          )}
          <button
            className={settings?.ui.stealth ? 'btn btn-on' : 'btn'}
            onClick={() => void toggleStealth()}
            title={
              window.mc.platform === 'darwin'
                ? t.titlebar.stealthMacTitle
                : t.titlebar.stealthTitle
            }
          >
            {t.titlebar.stealth(!!settings?.ui.stealth)}
          </button>
          <button className="btn" onClick={() => setShowHud((v) => !v)} title={t.titlebar.hudTitle}>
            HUD
          </button>
          <button className="btn" onClick={() => setShowSettings((v) => !v)} title={t.titlebar.settingsTitle}>
            ⚙
          </button>
          <button className="btn" onClick={() => window.mc.hide()} title={t.titlebar.hideTitle}>
            —
          </button>
          <button className="btn btn-close" onClick={() => window.mc.quit()} title={t.titlebar.quitTitle}>
            ✕
          </button>
        </div>
      </header>

      {/* grandfathered users (settings.json predates the wizard) get one
          dismissible pointer at the new wizard; wizard-created profiles never
          carry onboarding.migratedFromV1, so they never see it */}
      {showUpgradeNotice && (
        <div className="upgrade-banner">
          <span>{t.app.upgradeNotice}</span>
          <button className="btn btn-sm btn-primary" onClick={() => void window.mc.rerunOnboarding()}>
            {t.app.upgradeCheck}
          </button>
          <button className="btn btn-sm" onClick={() => void dismissUpgradeNotice()}>
            {t.app.upgradeSkip}
          </button>
        </div>
      )}

      {showHealth && settings && health && (
        <ServiceHealthPanel
          settings={settings}
          health={health}
          onClose={() => setShowHealth(false)}
          onOpenSettings={() => {
            setShowHealth(false);
            setShowSettings(true);
          }}
          onOpenDiagnostics={() => {
            setShowHealth(false);
            setShowDiagnostics(true);
          }}
          onSettingsRefreshed={setSettings}
        />
      )}

      {showDiagnostics && <DiagnosticsPanel onClose={() => setShowDiagnostics(false)} />}

      {showHelp && (
        <HelpPanel
          onClose={() => setShowHelp(false)}
          onOpenSettings={() => {
            setShowHelp(false);
            setShowSettings(true);
          }}
          onOpenDiagnostics={() => {
            setShowHelp(false);
            setShowDiagnostics(true);
          }}
        />
      )}

      {showProjects&&current&&<ProjectMaterials key={currentId} documents={current.projectDocuments??[]} enabled={!!current.projectContextEnabled}
        mode={current.projectReferenceMode??'sections'} onMode={mode=>{projectTopics.current.delete(currentId);patchSession(currentId,s=>({...s,projectReferenceMode:mode}));window.mc.prewarm({disablePersonal:true});}}
        onEnabled={value=>{projectTopics.current.delete(currentId);patchSession(currentId,s=>({...s,projectContextEnabled:value}));window.mc.prewarm({disablePersonal:true});}}
        onImport={async(replace=false)=>{const sid=currentIdRef.current;const docs=await window.mc.pickProjectFiles();if(!docs.length)return;
          const live=sessionsRef.current.find(s=>s.id===sid);if(!live)return;const merged=replace?replaceProjectDocuments(live.projectDocuments??[],docs):mergeProjectDocuments(live.projectDocuments??[],docs);
          projectTopics.current.delete(sid);patchSession(sid,s=>({...s,projectDocuments:merged,projectContextEnabled:s.projectContextEnabled??true}));window.mc.prewarm({disablePersonal:true});}}
        onRemove={id=>{projectTopics.current.delete(currentId);patchSession(currentId,s=>({...s,projectDocuments:(s.projectDocuments??[]).filter(d=>d.id!==id)}));}}
        company={{name:current.companyName??'',role:current.targetRole??'',jdText:current.jdText??'',jdName:current.jdName,brief:current.companyBrief,at:current.companyBriefAt,sources:current.companySources}} webSearch={current.webSearchEnabled!==false}
        onSaveTarget={(name,role,jd)=>patchSession(currentId,s=>({...s,companyName:name||undefined,targetRole:role||undefined,...(jd!==undefined?{jdText:jd||undefined,jdName:jd?(role||name||'招聘信息')+'（粘贴）':undefined}:{})}))}
        onWebSearch={value=>patchSession(currentId,s=>({...s,webSearchEnabled:value}))}
        onResearch={async(name,role,jd)=>{const sid=currentIdRef.current;if(!sid)return;const r=await window.mc.researchCompany(name,{role,jd});patchSession(sid,s=>({...s,companyName:name,targetRole:role||undefined,companyBrief:r.brief,companyBriefAt:r.at,companySources:r.sources}));}}
        onClearCompany={()=>patchSession(currentId,s=>({...s,companyBrief:undefined,companyBriefAt:undefined,companySources:undefined}))}
        onClose={()=>setShowProjects(false)}/>}
      {showSettings && settings && (
        <SettingsPanel
          settings={settings}
          onSaved={(s) => {
            setSettings(s);
            answerLangRef.current = s.llm.answerLang;
            setShowSettings(false);
          }}
          onClose={() => setShowSettings(false)}
          onRerunWizard={() => {
            setShowSettings(false);
            void window.mc.rerunOnboarding();
          }}
          onOpenDiagnostics={() => {
            setShowSettings(false);
            setShowDiagnostics(true);
          }}
          onOpenHelp={() => {
            setShowSettings(false);
            setShowHelp(true);
          }}
        />
      )}

      <div className={window.mc.platform==='darwin' || settings?.ui.dualAnswers || current?.turns.some(turn=>turn.groupId) ? "panes panes-dual" : "panes"}>
        <TranscriptPanel
          segments={segments}
          partials={partials}
          answersReady={answersReady}
          answersHint={t.health.answersDisabled}
          onAsk={(text) => askLlm('segment', text)}
          onTranslate={translateSegment}
          onClear={clearTranscript}
        />
        <AnswerSession
          projectCount={current?.projectDocuments?.length??0}
          onProjects={()=>setShowProjects(true)}
          answerLanguage={settings?.llm.answerLang??'chinese'}
          onVisibleAnswers={visibleAnswersChanged}
          dualAnswers={window.mc.platform==='darwin'||!!settings?.ui.dualAnswers}
          sessions={sessions}
          currentId={currentId}
          turns={current?.turns ?? []}
          resumeName={current?.resumeName}
          resumeChars={current?.resumeText?.length ?? 0}
          jdName={current?.jdName}
          jdChars={current?.jdText?.length ?? 0}
          notice={kbNotice}
          visionReady={visionReady}
          answersReady={answersReady}
          answersHint={t.health.answersDisabled}
          onSwitch={setCurrentId}
          onNew={createSession}
          onDelete={deleteSession}
          onRename={renameSession}
          onPickKb={(slot) => void pickKb(slot)}
          onClearKb={clearKb}
          onCancel={cancelTurn}
          onClear={() => patchSession(currentIdRef.current, (s) => ({ ...s, turns: [] }))}
          onFreeAsk={(q) => askLlm('free', q)}
          onShotAsk={askShot}
        />
      </div>

      {window.mc.platform==='darwin'&&settings?.ui.nativeScreenshot&&<button className="native-shot-status" onClick={()=>setShowSettings(true)} title="打开设置检查截图权限">截图：{screenshotNotice||'正在检查权限…'}</button>}
      {languageError&&<div role="alert" className="kb-notice">{languageError}</div>}
      <StatusBar
        asr={asr}
        capturing={capturing}
        hud={showHud ? hud : undefined}
        health={health ?? undefined}
        onOpenHealth={() => setShowHealth((v) => !v)}
      />
    </div>
    </I18nProvider>
  );
}
