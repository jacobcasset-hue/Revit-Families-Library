// Patch type-parameter values into data/families_sync.json from sync/work/params/params_<id>.json
// (backfill for the blank-values extractor bug, 2026-12-08). Only params change; names, images, meshes untouched.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SHARD = path.join(ROOT, 'data', 'families_sync.json');
const DIR = path.join(__dirname, 'work', 'params');
const fams = JSON.parse(fs.readFileSync(SHARD, 'utf8'));
let famsPatched = 0, typesPatched = 0, typesMissing = [], noFile = [];
for (const fam of fams) {
  const f = path.join(DIR, 'params_' + fam.id + '.json');
  if (!fs.existsSync(f)) { noFile.push(fam.id); continue; }
  const got = JSON.parse(fs.readFileSync(f, 'utf8'));
  const byName = new Map(got.types.map(t => [t.name, t.params]));
  let any = false;
  for (const t of fam.types) {
    let p = byName.get(t.name);
    if (!p && fam.types.length === 1 && got.types.length === 1) p = got.types[0].params; // single type: names can differ only by encoding (e.g. a degree sign)
    if (!p) { typesMissing.push(fam.id + ':' + t.name); continue; }
    t.params = p; typesPatched++; any = true;
  }
  if (any) famsPatched++;
}
fs.writeFileSync(SHARD, JSON.stringify(fams));
let filled = 0, total = 0;
for (const fam of fams) for (const t of fam.types) for (const p of t.params) { total++; if (p[1] !== '') filled++; }
console.log('families patched', famsPatched, 'types patched', typesPatched, 'params filled', filled + '/' + total);
console.log('no params file:', noFile.join(' ') || 'none');
console.log('types not matched:', typesMissing.length, typesMissing.slice(0, 10).join(', '));
