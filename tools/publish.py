# Copy public/ to a hosting folder with every CSS/JS URL version-stamped, so browsers never mix
# a new page with cached old scripts. Usage: python3 tools/publish.py <target-folder>
import sys, shutil, os, re, hashlib, glob
src, out = 'public', sys.argv[1]
h = hashlib.sha1()
for f in sorted(glob.glob(f'{src}/**/*', recursive=True)):
    if os.path.isfile(f): h.update(open(f, 'rb').read())
v = h.hexdigest()[:10]
if os.path.exists(out): shutil.rmtree(out)
shutil.copytree(src, out, ignore=shutil.ignore_patterns('_headers'))
stamp = lambda m: f"{m.group(1)}{m.group(2)}?v={v}{m.group(3)}"
for f in glob.glob(f'{out}/js/*.js'):
    s = open(f).read()
    s = re.sub(r"""(from\s+['"])(\./[\w.-]+\.js)(['"])""", stamp, s)
    open(f, 'w').write(s)
p = f'{out}/index.html'
s = open(p).read()
s = re.sub(r'''((?:src|href)=")((?:js/[\w.-]+\.js)|styles\.css)(")''', stamp, s)
open(p, 'w').write(s)
print('published version', v, 'to', out)
