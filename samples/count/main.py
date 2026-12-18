import sys
import json

for line in sys.stdin:
    r = json.loads(line)
    if 'id' not in r:
        continue
    method = r['method']
    result = {}
    if method == 'initialize':
        result = {'protocolVersion': '2025-11-25', 'capabilities': {'tools': {}}, 'serverInfo': {'name':'text-counter','version':'1.0.0'}}
    elif method == 'tools/list':
        result = {'tools':[{'name':'count','description':'统计文字的字符数、非空白字符数与行数。',
                   'inputSchema': {'type':'object','properties':{'text':{'type':'string','maxLength':65536}},'required':['text'],'additionalProperties':False}}]}
    elif method == 'tools/call' and r['params']['name']=='count':
        text = r['params']['arguments']['text']
        counts = {'characters':len(text),'nonSpace':len(''.join(text.split())),'lines':len(text.splitlines())}
        result = {'content':[{'type':'text','text':json.dumps(counts)}]}
    elif method != 'ping':
        print(json.dumps({'jsonrpc':'2.0','id':r['id'],'error':{'code':-32601,'message':'Method not found'}}),flush=True)
        continue
    print(json.dumps({'jsonrpc':'2.0','id':r['id'],'result':result}),flush=True)
