#!/usr/bin/python3
import sys,json,base64
capture='--capture-only' in sys.argv
if '--corrupt' in sys.argv:
    print('not-json',flush=True)
else:
    print(json.dumps({'kind':'ready','loadMs':0,'warmMs':0,'ep':'FAKE','gpuSuspect':False}),flush=True)
for line in sys.stdin:
    msg=json.loads(line)
    if msg['type']=='start' and capture:
        print(json.dumps({'kind':'capture-started'}),flush=True)
        print(json.dumps({'kind':'pcm','pcm':base64.b64encode(b'\0'*640).decode(),'captureTs':123}),flush=True)
    elif msg['type']=='pcm':
        assert len(base64.b64decode(msg['pcm']))%4==0
        print(json.dumps({'kind':'partial','speaker':msg['channel'],'text':'fictional text'}),flush=True)
    elif msg['type']=='flush':print(json.dumps({'kind':'partial','speaker':'them','text':''}),flush=True)
    elif msg['type']=='shutdown':break
