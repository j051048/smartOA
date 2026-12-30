import {execFileSync} from 'node:child_process'

// Validate POST payloads and GET/POST responses from the isolated pilots without logging sample data.
export function validate(samples){
  const code=`
import sys,json,jsonschema
with open('contracts/campus-api.openapi.json',encoding='utf8') as f: doc=json.load(f)
for path,body,row in json.load(sys.stdin.buffer):
    op=doc['paths']['/api/v1/'+path]['get' if body is None else 'post']
    for spec,data in [(op['responses']['200'],row),(op.get('requestBody'),body)]:
        if data is None: continue
        schema={'components':doc['components'],**spec['content']['application/json']['schema']}
        for issue in jsonschema.Draft202012Validator(schema).iter_errors(data):
            raise AssertionError((path,issue.json_path,issue.validator))
`
  execFileSync('python',['-B','-c',code],{input:JSON.stringify(samples),windowsHide:true,stdio:['pipe','inherit','inherit']})
}
