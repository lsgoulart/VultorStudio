"""Offline kit integrity check. Standard library only."""
from pathlib import Path
import hashlib,json,re,sys
root=Path(__file__).resolve().parents[1]
def check(ok,msg):
 if not ok:raise SystemExit('ERROR '+str(msg))
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def read(rel):return json.loads((root/rel).read_bytes())
lines=(root/'MANIFEST.sha256').read_text(encoding='utf8').splitlines()
for line in lines:
 expected,name=line.split('  ',1)
 file=(root/name).resolve()
 check(root in file.parents and file.is_file() and digest(file)==expected,name)
entries=list((root/'prototype').glob('*.html'))
check(len(entries)==6,'html')
for f in entries:
 for t in re.findall(r'(?:src|href)="([^"]+)"',f.read_text(encoding='utf8')):
  check((f.parent/t).is_file(),t)
for f in [*root.glob('*.md'),*root.glob('docs/*.md'),root/'evidence/README.md']:
 for link in re.findall(r'\]\(([^)]+)\)',f.read_text(encoding='utf8')):
  if link.startswith(('https:','http:','#')):continue
  check((f.parent/link).is_file(),link)
h=read('examples/handoff.json')
check(digest(root/h['source']['path'])==h['source']['sha256'],'concept')
for k,verdict,delta in [('good','pass',0),('bad','fail',8)]:
 q=read('evidence/'+k+'/qa.json')
 check(q['verdict']==verdict and abs(q['anchor_error_mm']-delta)<.01 and abs(q['height_mm']-144)<.01,k)
 check((root/'evidence'/k/'prop.glb').read_bytes()[:4]==b'glTF','GLB')
print('OK',len(lines),'files checked, 6 HTML entry points, concept digest and QA evidence.')
