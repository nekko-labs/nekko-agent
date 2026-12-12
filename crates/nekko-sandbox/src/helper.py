
import os,sys,json,base64,hashlib,stat
q=json.loads(sys.argv[1]); root='/workspace'; limit=q['limits']; op=q['op']
def safe(p):
 if not isinstance(p,str) or not p or p.startswith('/') or '\\' in p or ':' in p or any(x in ('','.', '..','.git','node_modules') or x=='.env' or x.startswith('.env.') for x in p.split('/')): raise Exception('unsafe path')
 full=root+'/'+p; current=root
 for part in p.split('/'):
  current+='/'+part
  if os.path.lexists(current):
   s=os.lstat(current)
   if stat.S_ISLNK(s.st_mode) or not (stat.S_ISREG(s.st_mode) or stat.S_ISDIR(s.st_mode)) or (stat.S_ISREG(s.st_mode) and s.st_nlink!=1): raise Exception('link/special file')
 return full
def read(p):
 f=os.open(safe(p),os.O_RDONLY|os.O_NOFOLLOW)
 try:
  s=os.fstat(f)
  if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_size>limit['bytes']: raise Exception('invalid file')
  with os.fdopen(f,'rb',closefd=False) as h: return h.read(limit['bytes']+1)
 finally: os.close(f)
def snapshot():
 out=[]; size=0
 for directory,dirs,files in os.walk(root,followlinks=False):
  for name in dirs+files: safe(os.path.relpath(directory+'/'+name,root))
  for name in files:
   p=os.path.relpath(directory+'/'+name,root); b=read(p); size+=len(b)
   if size>limit['bytes'] or len(out)>=limit['files']: raise Exception('workspace limit exceeded')
   out.append({'path':p,'base64':base64.b64encode(b).decode(),'hash':hashlib.sha256(b).hexdigest()})
 return out
class Full(Exception): pass
IGNORE=('.gitignore','.ignore')
def named(p):
 try: p.encode('utf-8')
 except UnicodeEncodeError: return False
 return '\\' not in p
def pruned(at,d,skip): return d in skip or os.path.islink(at) or os.path.lexists(at+'/.git') or os.path.lexists(at+'/CACHEDIR.TAG')
def tree():
 # grep/glob: the files under path, searched by the host's own code. Pruned
 # here only where that walk always prunes; a file over maxFile as its head.
 base=q.get('path') or ''; skip=set(q['skip']); cap=q['maxFile']; out=[]; used=[0]
 def add(entry,n):
  used[0]+=n
  if used[0]>limit['bytes'] or len(out)>=limit['files']: raise Full()
  out.append(entry)
 def take(p,whole):
  try: f=os.open(root+'/'+p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
  except OSError: return
  try:
   s=os.fstat(f)
   if not stat.S_ISREG(s.st_mode): return
   n=s.st_size if whole or s.st_size<=cap else q['sniff']
   if q.get('names') and p.rsplit('/',1)[-1] not in IGNORE: n=0
   if used[0]+n>limit['bytes']: raise Full()
   with os.fdopen(f,'rb',closefd=False) as h: b=h.read(n)
  finally: os.close(f)
  add({'path':p,'size':s.st_size,'base64':base64.b64encode(b).decode()},len(b))
 def link(p): add({'path':p,'size':0,'base64':'','link':True},0)
 full=safe(base) if base else root
 if not os.path.lexists(full): return {'kind':'missing'}
 mode=os.lstat(full).st_mode
 try:
  if stat.S_ISREG(mode):
   take(base,True); return {'kind':'file','files':out}
  if not stat.S_ISDIR(mode): return {'kind':'missing'}
  parts=base.split('/') if base else []
  for i in range(len(parts)):
   for n in IGNORE: take('/'.join(parts[:i]+[n]),True)
  for directory,dirs,files in os.walk(full,followlinks=False):
   rel=directory[len(root)+1:]; kept=[]
   for d in sorted(dirs):
    p=rel+'/'+d if rel else d; at=root+'/'+p
    if not named(p): continue
    if os.path.islink(at): link(p)
    elif d not in skip and not os.path.lexists(at+'/.git') and not os.path.lexists(at+'/CACHEDIR.TAG'): kept.append(d)
   dirs[:]=kept
   for n in sorted(files):
    p=rel+'/'+n if rel else n
    if not named(p): continue
    if os.path.islink(root+'/'+p): link(p)
    else: take(p,n in IGNORE)
 except Full: return {'kind':'full'}
 return {'kind':'dir','files':out}
def scan():
 # Past tree's limits: search here, with pattern and path only, at most
 # q['most'] results and q['budget'] seconds, skipping what the walk skips.
 import time,re,fnmatch
 base=q.get('path') or ''; skip=set(q['skip']); until=time.time()+q['budget']; grep=op=='grep'
 full=safe(base) if base else root
 if not os.path.lexists(full): return {'kind':'missing'}
 if grep:
  try: rx=re.compile(q['pattern'])
  except Exception as e: return {'error':'Invalid regex %r: %s'%(q['pattern'],e)}
 found=[]; more=False; big=0; stopped=False
 def files():
  if stat.S_ISREG(os.lstat(full).st_mode):
   yield base,base.rsplit('/',1)[-1]; return
  for directory,dirs,names in os.walk(full,followlinks=False):
   dirs[:]=[d for d in sorted(dirs) if not pruned(directory+'/'+d,d,skip)]
   rel=directory[len(root)+1:]
   for n in sorted(names):
    p=rel+'/'+n if rel else n
    if named(p): yield p,(p[len(base)+1:] if base else p)
 for p,shown in files():
  if time.time()>until:
   stopped=True; break
  if not grep:
   if fnmatch.fnmatchcase(shown,q['pattern']):
    if len(found)>=q['most']:
     more=True; break
    found.append(shown)
   continue
  try: f=os.open(root+'/'+p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
  except OSError: continue
  try:
   s=os.fstat(f)
   if not stat.S_ISREG(s.st_mode): continue
   if s.st_size>q['maxFile'] and p!=base:
    big+=1; continue
   with os.fdopen(f,'rb',closefd=False) as h: b=h.read()
  finally: os.close(f)
  if b'\0' in b[:q['sniff']]: continue
  for i,line in enumerate(b.decode('utf8',errors='replace').splitlines(),1):
   if rx.search(line):
    if len(found)>=q['most']:
     more=True; break
    found.append([shown,i,line])
  if more: break
 return {'kind':'scan','found':found,'more':more,'big':big,'stopped':stopped}
if op=='snapshot': result=snapshot()
elif op in ('write','append'):
 p=q['path']; b=base64.b64decode(q['base64'],validate=True)
 if len(b)>limit['bytes']: raise Exception('file too large')
 full=safe(p); os.makedirs(os.path.dirname(full),exist_ok=True); safe(p)
 f=os.open(full,os.O_WRONLY|os.O_CREAT|(os.O_APPEND if op=='append' else os.O_TRUNC)|os.O_NOFOLLOW,0o600)
 try: os.write(f,b)
 finally: os.close(f)
 result={'written':p}
elif op=='read': result={'base64':base64.b64encode(read(q['path'])).decode()}
elif op=='edit':
 p=q['path']; text=read(p).decode()
 if 'edits' in q:
  if 'old_string' in q or 'new_string' in q: raise Exception('Use either edits or old_string/new_string, not both.')
  edits=q['edits']; max_bytes=8*1024*1024; used=0
  if not isinstance(edits,list) or not 1<=len(edits)<=100: raise Exception('edits must be an array of 1 to 100 replacements.')
  if len(text.encode())>max_bytes: raise Exception('Batch edit exceeds the 8 MiB text limit.')
  for i,e in enumerate(edits,1):
   if not isinstance(e,dict) or not isinstance(e.get('old_string'),str) or not e['old_string']: raise Exception(f'Edit {i}: old_string must be a non-empty string.')
   if not isinstance(e.get('new_string'),str): raise Exception(f'Edit {i}: new_string must be a string.')
   old=e['old_string']; new=e['new_string']; used+=len(old.encode())+len(new.encode())
   if used>max_bytes: raise Exception('Batch edit exceeds the 8 MiB replacement limit.')
   if text.count(old)!=1: raise Exception(f'Edit {i}: requires one exact match; no edits applied.')
   if len(text.encode())-len(old.encode())+len(new.encode())>max_bytes: raise Exception('Batch edit exceeds the 8 MiB result limit.')
   text=text.replace(old,new,1)
 else:
  old=q['old_string']
  if not old or text.count(old)!=1: raise Exception('edit requires one exact match')
  text=text.replace(old,q['new_string'])
 b=text.encode()
 if len(b)>limit['bytes']: raise Exception('file too large')
 f=os.open(safe(p),os.O_WRONLY|os.O_TRUNC|os.O_NOFOLLOW)
 try: os.write(f,b)
 finally: os.close(f)
 result={'edited':p}
elif op=='list':
 prefix=q.get('path','')
 result=[e['path'] for e in snapshot() if not prefix or e['path']==prefix or e['path'].startswith(prefix+'/')]
elif op=='tree': result=tree()
elif op in ('grep','glob'): result=scan()
else: raise Exception('unsupported operation')
print(json.dumps(result,separators=(',',':')))
