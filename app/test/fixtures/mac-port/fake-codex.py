#!/usr/bin/python3
import json, os, sys, time, stat
assert 'CODEX_HOME' in os.environ and 'meeting-tests-' in os.environ['CODEX_HOME']
assert not any(k in os.environ for k in ['OPENAI_API_KEY', 'DEEPSEEK_API_KEY'])
def emit(data):
    line=(json.dumps(data,ensure_ascii=False)+'\n').encode()
    for i in range(0,len(line),7):
        sys.stdout.buffer.write(line[i:i+7]); sys.stdout.buffer.flush()
for line in sys.stdin:
    msg=json.loads(line); method=msg.get('method'); ident=msg.get('id')
    if method=='initialize': emit({'id':ident,'result':{}})
    elif method=='account/read': emit({'id':ident,'result':{'account':{'type':'chatgpt'}}})
    elif method=='model/list': emit({'id':ident,'result':{'data':[{'model':'fake-model','isDefault':True,'inputModalities':(['text'] if os.environ['CODEX_HOME'].endswith('text-only') else ['text','image']),'defaultReasoningEffort':'high','supportedReasoningEfforts':[{'reasoningEffort':'high'},{'reasoningEffort':'low'}]}]}})
    elif method=='thread/start':
        assert msg['params']['ephemeral'] and msg['params']['sandbox']=='read-only'
        emit({'id':ident,'result':{'thread':{'id':'thread-fixture'}}})
    elif method=='turn/start':
        assert msg['params']['effort']=='low'
        body=msg['params']['input'][0]['text']
        images=[x for x in msg['params']['input'] if x['type']=='localImage']
        if 'image-case' in body:
            assert len(images)==1 and 'data:image' not in body
            path=images[0]['path']
            assert open(path,'rb').read(8)==b'\x89PNG\r\n\x1a\n'
            assert stat.S_IMODE(os.stat(path).st_mode)==0o600
            with open(os.path.join(os.environ['CODEX_HOME'],'receipt.json'),'w') as out: json.dump({'path':path},out)
        if 'exit-case' in body: sys.exit(0)
        emit({'id':ident,'result':{'turn':{'id':'turn-fixture'}}})
        if 'cancel-case' in body: time.sleep(10); continue
        if 'tool-case' in body:
            emit({'method':'item/started','params':{'threadId':'thread-fixture','turnId':'turn-fixture','item':{'id':'x','type':'commandExecution'}}})
            continue
        emit({'method':'item/agentMessage/delta','params':{'threadId':'other-thread','itemId':'wrong','delta':'SHOULD_NOT_APPEAR'}})
        emit({'method':'item/agentMessage/delta','params':{'threadId':'thread-fixture','turnId':'turn-fixture','itemId':'a','delta':'初稿'}})
        emit({'method':'item/completed','params':{'threadId':'thread-fixture','turnId':'turn-fixture','item':{'id':'a','type':'agentMessage','text':'完整答复'}}})
        emit({'method':'turn/completed','params':{'threadId':'thread-fixture','turn':{'id':'turn-fixture','status':'completed'}}})
