"""Run from any directory with Python 3.9+. No third-party Python dependencies."""
import sys,os,shutil,subprocess,hashlib,pathlib,json,tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
bin=os.environ.get('BLENDER_BIN') or shutil.which('blender')
if not bin:sys.exit('BLENDER_BIN must point at Blender executable')
base=Path(tempfile.mkdtemp(prefix='Vultor Studio ')) if len(sys.argv)<2 else Path(sys.argv[1]).resolve()
if len(sys.argv)>1:base.mkdir(parents=True,exist_ok=False)
print('Evidence:',base,flush=True)
def run(name,*args):
 command=[str(bin),'--background','--factory-startup','--disable-autoexec','--threads','4','--python-exit-code','41','--python',str(ROOT/'reference'/'blender'/(name+'.py')),'--',str(base),*args]
 log=base/(name+'_'+''.join(args)+'.log')
 with open(log,'w',encoding='utf8') as f:
  r=subprocess.run(command,stdout=f,stderr=subprocess.STDOUT,timeout=240,stdin=subprocess.DEVNULL)
 if r.returncode:raise RuntimeError(str(log)+'\n'+log.read_text(errors='replace')[-1600:])
def check(test,reason):
 if not test:raise ValueError(reason)
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
run('create_fixture')
ori=sha(base/'source.blend')
for case in ('good','bad'):
 run('edit_fixture',case);run('qa_fixture',case)
 q=json.loads((base/case/'qa.json').read_bytes())
 check(sha(base/'source.blend')==ori,'source changed')
 check(q['verdict']==('pass' if case=='good' else 'fail'),'wrong verdict')
 check(q['checks']['scale'] and q['checks']['roundtrip'],'scale or roundtrip')
 check(q['checks']['grip']==(case=='good'),'anchor')
 check(all(q['checks'][k] for k in ('mesh','protected','materials')),'unexpected collateral changes')
 check((base/case/'after.png').read_bytes()[:8]==bytes.fromhex('89504e470d0a1a0a'),'image')
 print(case,q,flush=True)
print('PASS: valid asset accepted, bad anchor rejected, source unchanged')

