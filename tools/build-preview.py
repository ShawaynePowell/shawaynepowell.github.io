# Build the simulated-prices preview (mock Deriv) from public/ into a target folder.
import sys, shutil, os
out = sys.argv[1]
os.makedirs(out, exist_ok=True)
shutil.copytree('public/js', f'{out}/js', dirs_exist_ok=True)
for f in ['styles.css', 'icon.svg']: shutil.copy(f'public/{f}', out)
shutil.copy('tests/mock-deriv.js', out)
h = open('public/index.html').read()
import re
m = re.search(r'<body[^>]*>', h)
body = h[m.end():h.index('</body>')]
banner = '<div class="preview-note" role="note"><b>Preview with simulated prices.</b> This page can’t reach Deriv, so prices and trades are fake. To try connecting, enter any App ID and the token <b>demo</b>.</div>'
body = body.replace('<header class="top">', banner + '\n<header class="top">', 1)
open(f'{out}/index.html', 'w').write(f'''<title>TickLab preview</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@500;600;700&family=Inter:wght@400;500;600&display=swap">
<link rel="stylesheet" href="styles.css">
<style>.preview-note{{background:#8FD3FF;color:#062433;font:500 14px/1.4 Inter,system-ui,sans-serif;padding:10px max(16px,env(safe-area-inset-left,0px));text-align:center}}:root{{color-scheme:dark}}body{{background:#0E1014}}</style>
<script>window.__mockConfig={{goodToken:'demo',tickMs:1000,settleMs:1500,timeScale:0.5}};</script>
<script src="mock-deriv.js"></script>
<script type="module" src="js/app.js"></script>
{body}''')
print('preview built in', out)
