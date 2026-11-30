#!/usr/bin/env node
/* Inlines the engine, cases, phrases, app and styles into one index.html with no build dependencies. */
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, 'src', f), 'utf8');
const safe = (js) => js.replace(/<\/script/gi, '<\\/script');
let html = read('template.html');
const parts = { CSS: read('app.css'), ENGINE: safe(read('engine.js')), CASES: safe(read('cases.js')), PHRASES: safe(read('phrases.js')), APP: safe(read('app.js')) };
for (const [k, v] of Object.entries(parts)) {
  const marker = `/*__${k}__*/`;
  if (!html.includes(marker)) throw new Error('missing marker ' + marker);
  html = html.split(marker).join(v);
}
fs.writeFileSync(path.join(root, 'index.html'), html);
console.log(`index.html written: ${(html.length / 1024).toFixed(1)} KB`);
