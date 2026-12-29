'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const targets = ['electron', 'src', 'renderer/js', 'scripts', 'test'];
let checked = 0;
let errors = 0;

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) {
      checked++;
      try {
        new vm.Script(fs.readFileSync(full, 'utf8'), { filename: full });
      } catch (err) {
        errors++;
        console.error(`SYNTAX ERROR: ${full}: ${err.message}`);
      }
    }
  }
}

for (const rel of targets) walk(path.join(root, rel));
console.log(`Checked ${checked} file(s); ${errors} error(s).`);
if (errors > 0) process.exitCode = 1;
