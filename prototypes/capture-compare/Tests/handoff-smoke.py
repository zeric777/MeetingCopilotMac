#!/usr/bin/env python3
"""No-launch/clipboard-only while closed; one fake dual answer only while receiver is running."""
import json,os,plistlib,shutil,subprocess,tempfile,time
from pathlib import Path
root=Path(__file__).resolve().parents[3]
out=root/'build/capture-compare/handoff-results';out.mkdir(parents=True,exist_ok=True)
work=Path(tempfile.mkdtemp(prefix='mc-capture-no-launch-'))
receiver=work/'MeetingCopilot.Tests.app';profile=work/'profile';profile.mkdir(mode=0o700)
bridge=profile/'CaptureBridge';main_out=work/'receiver-output';main_out.mkdir()
receiver_process=None
try:
    subprocess.run(['cp','-cR',str(root/'app/release/mac-arm64/MeetingCopilot.app'),str(receiver)],check=True)
    info=receiver/'Contents/Info.plist';value=plistlib.loads(info.read_bytes());value['CFBundleIdentifier']='dev.meetingcopilot.mac.port.Tests';info.write_bytes(plistlib.dumps(value))
    subprocess.run(['codesign','--force','--deep','--sign','-',str(receiver)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    settings={'version':2,'onboarding':{'schemaVersion':1,'completed':True},'ui':{'lang':'zh','theme':'dark','dualAnswers':True,'stealth':False,'opacity':1},'asr':{'backend':'apple-speech','language':'chinese'}}
    (profile/'settings.json').write_text(json.dumps(settings))
    (profile/'sessions.json').write_text(json.dumps({'currentId':'capture-fixture','sessions':[{'id':'capture-fixture','name':'虚构截图交接','createdAt':0,'turns':[],'segments':[]}]}))
    env={k:v for k,v in os.environ.items() if not any(secret in k for secret in ['API_KEY','TOKEN','AUTH'])}
    env.update(MC_CAPTURE_ROOT=str(bridge),MC_CAPTURE_APP=str(receiver),MC_USERDATA=str(profile),MC_MAC_SMOKE=str(main_out),MC_SMOKE_INBOX='1',MC_SMOKE_INBOX_EXTERNAL='1')
    helper=root/'build/capture-compare/CaptureCompare.Tests.app/Contents/MacOS/CaptureCompare'
    def run_helper(name):
        with (out/(name+'.log')).open('w') as log:
            result=subprocess.run([str(helper),'--smoke','--test-handoff'],env=env,stdout=log,stderr=log,timeout=60,check=True)
        result=json.loads((bridge/'smoke.json').read_text())
        (out/(name+'.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2))
        assert result['screenAllowed'] and result['privateClipboardPNG'] and result['unprotected']['nonDark']>0,result
        return result
    closed=run_helper('receiver-closed')
    assert closed['handoffPID']==0 and '本图不发送' in closed['handoffStatus'],closed
    assert not list(bridge.glob('*.mccapture')), 'closed assistant must not leave an image queue'
    assert not (main_out/'capture-ready.json').exists(), 'helper unexpectedly launched the assistant'
    # Start the receiver explicitly from the TEST, never from the screenshot tool.
    with (out/'receiver.log').open('w') as log:
        receiver_process=subprocess.Popen([str(receiver/'Contents/MacOS/MeetingCopilot'),'--smoke'],env=env,stdout=log,stderr=log)
        deadline=time.monotonic()+15
        while not (main_out/'capture-ready.json').exists() and time.monotonic()<deadline:
            assert receiver_process.poll() is None, 'test receiver exited during startup'
            time.sleep(.1)
        ready=json.loads((main_out/'capture-ready.json').read_text())
        assert ready['requests']==0, 'opening assistant replayed a previous screenshot'
        opened=run_helper('receiver-running')
        assert opened['handoffPID']==receiver_process.pid and '已受理' in opened['handoffStatus'],opened
        code=receiver_process.wait(timeout=25)
    assert code==0,('receiver exit',code)
    receiver_result=json.loads((main_out/'smoke.json').read_text())
    assert all(receiver_result['inbox'].values()),receiver_result['inbox']
    assert not list(bridge.glob('*.mccapture')), 'ticket image remained after consumption'
    assert closed['realModelRequests']==opened['realModelRequests']==0
    final={'helperExited':True,'receiverExited':True,'closedOnlyCopies':True,'noAutoLaunch':True,'noPendingWhenClosed':True,'noReplayOnLaterOpen':True,'alreadyRunningPair':all(receiver_result['inbox'].values()),'imageTicketsRemaining':0,'realModels':False,'source':'synthetic-own-window','closed':closed,'running':opened}
    (out/'summary.json').write_text(json.dumps(final,ensure_ascii=False,indent=2))
    shutil.copy2(main_out/'inbox-pair.png',out/'inbox-pair.png')
    print('PASS closed assistant: copy only, no launch/ticket; later open: no replay; already running: one fake dual-answer pair')
finally:
    if receiver_process and receiver_process.poll() is None:
        receiver_process.terminate();receiver_process.wait(timeout=10)
    shutil.rmtree(work)
