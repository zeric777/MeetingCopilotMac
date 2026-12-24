#!/usr/bin/env python3
import json,os,subprocess,tempfile,shutil,time,plistlib
from pathlib import Path
root=Path(__file__).resolve().parents[2]
source=root/'release/mac-arm64/MeetingCopilot.app'
work=Path(tempfile.mkdtemp(prefix='meeting-port-ui-'))
app=work/'MeetingCopilot.Tests.app'
results=root.parent/'build/port-ui'
results.mkdir(exist_ok=True)
try:
    subprocess.run(['cp','-cR',str(source),str(app)],check=True)
    info=app/'Contents/Info.plist'
    data=plistlib.loads(info.read_bytes());data['CFBundleIdentifier']='dev.meetingcopilot.mac.port.Tests';info.write_bytes(plistlib.dumps(data))
    subprocess.run(['codesign','--force','--deep','--sign','-',str(app)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    executable=app/'Contents/MacOS/MeetingCopilot'
    # Test copies must not open user data or windows without an explicit mode.
    subprocess.run([str(executable),'--use-mock-keychain'],check=True,timeout=8,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    summaries=[]
    for name,theme,step in [('main-dark','dark',None),('main-light','light',None),('main-dual-dark','dark',None),('main-dual-light','light',None),('main-actions','dark',None),('main-inbox','dark',None),('main-controls','dark',None),('main-controls-light','light',None),('main-pinyin','dark',None),('main-pinyin-light','light',None),('main-projects','dark',None),('main-projects-light','light',None),('wizard-1','dark',1),('wizard-2','dark',2),('wizard-3','dark',3),('wizard-4','dark',4),('wizard-5','dark',5)]:
        if os.environ.get('MC_ONLY_SCENARIOS') and name not in os.environ['MC_ONLY_SCENARIOS'].split(','):continue
        profile=work/name
        profile.mkdir()
        out=results/name
        if out.exists():shutil.rmtree(out)
        out.mkdir(exist_ok=True)
        settings={'version':2,'onboarding':{'schemaVersion':1,'completed':step is None},'ui':{'lang':'zh','theme':theme,'stealth':False,'opacity':1},'asr':{'backend':'apple-speech','language':'auto'}}
        (profile/'settings.json').write_text(json.dumps(settings))
        if name.startswith('main-dual'):
            settings['ui']['dualAnswers']=True
            (profile/'settings.json').write_text(json.dumps(settings))
            turns=[{'id':f'{g}-{p}','groupId':g,'provider':p,'kind':'vision','label':'虚构截图 '+g,'status':'done','text':('只用于离线布局验证的虚构答案。请先明确问题，再给出具体步骤和判断依据。\n'*60)} for g in ['old','latest'] for p in ['deepseek','codex']]
            (profile/'sessions.json').write_text(json.dumps({'currentId':'synthetic','sessions':[{'id':'synthetic','name':'虚构双答测试','createdAt':0,'turns':turns,'segments':[]}]}))

        if name=='main-actions':
            settings['ui']['dualAnswers']=True
            (profile/'settings.json').write_text(json.dumps(settings))
            segments=[{'id':1,'speaker':'them','text':'虚构对方问题','startTs':1,'endTs':2},{'id':2,'speaker':'me','text':'虚构本人问题','startTs':4,'endTs':5}]
            (profile/'sessions.json').write_text(json.dumps({'currentId':'actions','sessions':[{'id':'actions','name':'虚构交互测试','createdAt':0,'turns':[],'segments':segments}]}))
        if name.startswith('main-projects'):
            settings['ui']['dualAnswers']=True
            (profile/'settings.json').write_text(json.dumps(settings))
            (profile/'synthetic-project.md').write_text('# 虚构果园分割\n别名：果园项目 | COMP0000\n## 职责与事实边界\n本人负责SVM，队友负责神经网络；StandardScaler仅计划。\n## 原版全文\n'+('完整原版细节。'*700)+'\n团队另外两类方法为传统segmentation与深度学习。ORIGINAL_END_MARKER')
            segments=[{'id':1,'speaker':'them','text':'什么是SVM？','startTs':1,'endTs':2},{'id':2,'speaker':'me','text':'你在果园项目里为什么选SVM？','startTs':4,'endTs':5}]
            turns=[{'id':'legacy','kind':'segment','provider':'deepseek','label':'旧私人经历','text':'PRIVATE_LEGACY_MARKER','status':'done'}]
            (profile/'sessions.json').write_text(json.dumps({'currentId':'project-actions','sessions':[{'id':'project-actions','name':'虚构项目测试','createdAt':0,'turns':turns,'segments':segments,'resumeText':'PRIVATE_RESUME_MARKER','resumeName':'虚构简历.md','jdText':'PRIVATE_JOB_MARKER','memo':'PRIVATE_MEMO_MARKER'}]}))
        if name.startswith('main-controls'):
            settings['ui']['stealth']=True
            (profile/'settings.json').write_text(json.dumps(settings))
        if name=='main-inbox':
            bridge=profile/'CaptureBridge';bridge.mkdir(mode=0o700)
            import base64
            ticket={'version':1,'id':'11111111-1111-4111-8111-111111111111','source':'sck-window','createdAt':time.time()*1000,'png':base64.b64encode((root/'resources/test-image.png').read_bytes()).decode()}
            path=bridge/(ticket['id']+'.mccapture')
        env={k:v for k,v in os.environ.items() if not any(secret in k for secret in ['API_KEY','TOKEN','AUTH'])}
        env.update(MC_USERDATA=str(profile),MC_MAC_SMOKE=str(out),ELECTRON_ENABLE_LOGGING='1')
        if name=='main-actions':env['MC_SMOKE_ACTIONS']='1'
        if name=='main-inbox':env['MC_SMOKE_INBOX']='1'
        if name.startswith('main-projects'):env['MC_SMOKE_PROJECTS']='1'
        if name.startswith('main-controls'):env['MC_SMOKE_CONTROLS']='1'
        if name.startswith('main-pinyin'):env['MC_SMOKE_PINYIN']='1'
        if step:env['MC_SETUP_STEP']=str(step)
        with (out/'process.log').open('w') as log:
            process=subprocess.Popen([str(executable),'--smoke'],env=env,stdout=log,stderr=log)
            if name=='main-inbox':
                ticket['recipientPID']=process.pid;ticket['createdAt']=time.time()*1000
                path.write_text(json.dumps(ticket));path.chmod(0o600)
            try:code=process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                process.kill();process.wait();raise RuntimeError('timeout '+name)
        assert code==0,(name,code,(out/'process.log').read_text()[-1000:])
        value=json.loads((out/'smoke.json').read_text())
        assert value['synthetic'] and value['capturing'] is False
        if step:assert value['wizard']['hasBridge'] and (out/'wizard.png').stat().st_size>10000
        else:
            assert value['main']['titlebar'] and 'MeetingCopilot' in value['main']['text']
            assert value['settings']['apple'] and value['settings']['codex']
            assert value['recovery']['hidden'] and value['recovery']['minimized']
            if name=='main-inbox':
                assert all(value['inbox'].values()),value['inbox']
                assert (out/'inbox-pair.png').stat().st_size>10000
            if name=='main-actions':
                assert all(value['actions'][k] for k in ['bothThem','bothMe','english','restored','backChinese','cached','changedQuestion','cachedQuestion','sourceScoped']),value['actions']
                assert value['actions']['buttons']['them']==value['actions']['buttons']['me']
                assert (out/'translated.png').stat().st_size>10000
            if name.startswith('main-controls'):
                assert all(value['controls'].values()),value['controls']
                assert (out/'audio-menu.png').stat().st_size>10000 and (out/'language-menu.png').stat().st_size>10000 and (out/'controls-narrow.png').stat().st_size>10000
            if name.startswith('main-pinyin'):
                assert all(value['pinyin'].values()),value['pinyin']
                assert (out/'pinyin.png').stat().st_size>10000 and (out/'pinyin-narrow.png').stat().st_size>10000
            if name.startswith('main-projects'):
                assert all(value['projects'].values()),value['projects']
                assert (out/'projects.png').stat().st_size>10000
            if name.startswith('main-dual'):
                assert value['dual']['columns']==2 and value['dual']['independentScroll'] and value['dual']['fixedHeader'] and value['dual']['noOverflow'] and value['dual']['questionSelection'] and value['dual']['narrowNoOverflow']
                assert (out/'dual-narrow.png').stat().st_size>10000
            assert (out/'main.png').stat().st_size>10000 and (out/'settings.png').stat().st_size>10000
        log=(out/'process.log').read_text()
        assert not any(x in log for x in ['Cannot find module','Unable to load preload','[prewarm]','[main] capture started','[llm] done'])
        summaries.append({'scenario':name,'pid':process.pid,'exited':True,'isolatedProfile':True,'realAudio':False,'realModel':False})
        print('PASS packaged original UI:',name,flush=True)
    (results/'summary.json').write_text(json.dumps(summaries,indent=2))
finally:
    shutil.rmtree(work)
