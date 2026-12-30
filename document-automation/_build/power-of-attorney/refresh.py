#!/usr/bin/env python3
"""Rebuild document-automation/power-of-attorney.html after a change to page.src.html,
pwa-engine.js or corrections.py, without the precedents: the template data is the
page's own, taken out and put back.

    python3 refresh.py && (cd ../../../mcp-server && npm run sync-templates && npm test)

A change to the forms themselves needs the full build (README.md).
"""
import json, os, re
import corrections

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = os.path.join(HERE, '..', '..', 'power-of-attorney.html')
read = lambda p: open(p, encoding='utf8').read()

data = json.loads(re.search(r'<script id="pwa-data" type="application/json">([\s\S]*?)</script>', read(PAGE)).group(1))
corrections.apply(data['forms'])
blob = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
html = read(os.path.join(HERE, 'page.src.html')).replace('__PWA_DATA__', blob).replace('__PWA_ENGINE__', read(os.path.join(HERE, 'pwa-engine.js')))
if '__PWA_' in html: raise SystemExit('a placeholder was not filled')
open(PAGE, 'w', encoding='utf8').write(html)
print('wrote', os.path.normpath(PAGE), round(len(html.encode('utf8')) / 1024), 'KB')
