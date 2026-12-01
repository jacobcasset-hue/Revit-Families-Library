// Shared helpers for the Revit Families Library sync tool.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const DATA = path.join(REPO, 'data');
const HTML = path.join(REPO, 'index.html');
const STATE_FILE = path.join(__dirname, 'state.json');
const RULES_FILE = path.join(__dirname, 'rules.json');

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return fallback; }
}
function writeJson(p, obj, pretty) {
  fs.writeFileSync(p, pretty ? JSON.stringify(obj, null, 1) : JSON.stringify(obj), 'utf8');
}

// Big per-family maps (meshes, plan images) are split over numbered files so each stays under the 16 MB
// artifact file limit: name.json, name_2.json ... name_<parts>.json. index.html loads every part.
const SPLIT_PARTS = { 'mesh_type_sync.json': 8, 'family_images_type_sync.json': 3 };
const SPLIT_MAX_BYTES = 12 * 1024 * 1024;
// Heavy meshes (manufacturer sinks, tanks) are thinned by vertex clustering instead of dropped: points are snapped
// to a grid, triangles that collapse are removed, and the grid grows until the mesh fits under maxVerts.
// Output keeps the page's format: one vertex per triangle corner (flat shading), {v: [x,y,z...], i: [0,1,2...]}.
function thinMesh(mesh, maxVerts) {
  const v = mesh.v;
  if (v.length / 3 <= maxVerts) return mesh;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < v.length; k++) { const a = k % 3; if (v[k] < lo[a]) lo[a] = v[k]; if (v[k] > hi[a]) hi[a] = v[k]; }
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  for (let cell = diag / 400; ; cell *= 1.25) {
    const ids = new Map(), sum = [];
    const cellOf = k => {
      const key = Math.floor((v[k] - lo[0]) / cell) + ',' + Math.floor((v[k + 1] - lo[1]) / cell) + ',' + Math.floor((v[k + 2] - lo[2]) / cell);
      let id = ids.get(key);
      if (id === undefined) { id = ids.size; ids.set(key, id); sum.push([0, 0, 0, 0]); }
      const s = sum[id]; s[0] += v[k]; s[1] += v[k + 1]; s[2] += v[k + 2]; s[3]++;
      return id;
    };
    const tris = [], seen = new Set();
    for (let k = 0; k < v.length; k += 9) {
      const a = cellOf(k), b = cellOf(k + 3), c = cellOf(k + 6);
      if (a === b || b === c || a === c) continue;
      const key = [a, b, c].sort((x, y) => x - y).join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      tris.push(a, b, c);
    }
    if (tris.length > maxVerts) continue;
    const out = [];
    tris.forEach(id => { const s = sum[id]; out.push(Math.round(s[0] / s[3]), Math.round(s[1] / s[3]), Math.round(s[2] / s[3])); });
    return { v: out, i: Array.from({ length: out.length / 3 }, (_, k) => k) };
  }
}

function splitPaths(p) {
  const n = SPLIT_PARTS[path.basename(p)] || 1;
  const out = [p];
  for (let k = 2; k <= n; k++) out.push(p.replace(/\.json$/, '_' + k + '.json'));
  return out;
}
function readSplit(p) {
  return Object.assign.apply(Object, [{}].concat(splitPaths(p).map(f => readJson(f, {}))));
}
function writeSplit(p, obj) {
  const files = splitPaths(p);
  const parts = files.map(() => ({}));
  const sizes = files.map(() => 0);
  let at = 0;
  Object.keys(obj).forEach(id => {
    const len = JSON.stringify(obj[id]).length + id.length + 4;
    if (sizes[at] && sizes[at] + len > SPLIT_MAX_BYTES && at < files.length - 1) at++;
    parts[at][id] = obj[id];
    sizes[at] += len;
  });
  if (sizes[files.length - 1] > SPLIT_MAX_BYTES) throw new Error(path.basename(p) + ' needs more than ' + files.length + ' parts - raise SPLIT_PARTS in sync/lib.js and add the file to index.html');
  files.forEach((f, k) => writeJson(f, parts[k]));
  return files;
}

const rules = readJson(RULES_FILE, null);
if (!rules) throw new Error('sync/rules.json is missing');
const ROOT = String(process.env.SYNC_ROOT || rules.root).replace(/\\/g, '/'); // e.g. X:/Systems/REVIT/Revit Families (SYNC_ROOT is for testing)

function norm(p) { return String(p || '').replace(/\\/g, '/'); }
function relPath(full) {
  const n = norm(full);
  return n.toLowerCase().startsWith(ROOT.toLowerCase() + '/') ? n.slice(ROOT.length + 1) : n;
}
function toWindows(full) { return norm(full).replace(/\//g, '\\'); }

// Every .rfa under the library root, minus Revit backups (Name.0001.rfa) and ignored folders.
function scanDisk() {
  if (!fs.existsSync(ROOT)) throw new Error('Library folder not reachable: ' + ROOT + ' (is the X: drive mapped?)');
  const ignore = (rules.ignore || []).map(s => s.toLowerCase());
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.rfa$/i.test(e.name)) continue;
      if (/\.\d{4}\.rfa$/i.test(e.name)) continue; // Revit backup file
      const full = norm(p);
      const rel = '/' + relPath(full).toLowerCase(); // leading / so "/superseded/" also matches a top-level folder
      if (ignore.some(s => rel.indexOf(s) >= 0)) continue;
      const st = fs.statSync(p);
      out.push({ full: full, rel: relPath(full), mtime: Math.floor(st.mtimeMs), size: st.size });
    }
  })(ROOT);
  return out;
}

// Families already in the library: the ones baked into index.html plus those sync added to data/families_sync.json.
function libraryFamilies() {
  const h = fs.readFileSync(HTML, 'utf8');
  const STR = '"(?:[^"\\\\]|\\\\.)*"';
  const reJson = new RegExp('"id":"([^"]+)","name":(' + STR + '),"cat":"([^"]*)","sub":(null|' + STR + '),"realPath":(' + STR + '|null)', 'g');
  const reJs = new RegExp('id: "([^"]+)", name: (' + STR + '), cat: "([^"]*)", sub: (null|' + STR + '),\\s*realPath: (' + STR + '|null)', 'g');
  const fams = [];
  for (const re of [reJson, reJs]) {
    let m;
    while ((m = re.exec(h))) {
      fams.push({ id: m[1], name: JSON.parse(m[2]), cat: m[3], sub: m[4] === 'null' ? null : JSON.parse(m[4]), realPath: m[5] === 'null' ? null : JSON.parse(m[5]), source: 'html' });
    }
  }
  // families_sync.json replaces/extends the baked-in list; sync_overrides.json patches path/category of moved ones
  const byId = {};
  fams.forEach(f => { byId[f.id] = f; });
  readJson(path.join(DATA, 'families_sync.json'), []).forEach(f => {
    byId[f.id] = { id: f.id, name: f.name, cat: f.cat, sub: f.sub, realPath: f.realPath, source: 'sync' };
  });
  const overrides = readJson(path.join(DATA, 'sync_overrides.json'), {});
  Object.keys(overrides).forEach(id => { if (byId[id]) Object.assign(byId[id], overrides[id]); });
  return Object.keys(byId).map(id => byId[id]).filter(f => !f.removed);
}

function nextId(fams) {
  let max = 0;
  fams.forEach(f => { const m = /^nf(\d+)$/.exec(f.id); if (m) max = Math.max(max, parseInt(m[1], 10)); });
  return function () { max += 1; return 'nf' + String(max).padStart(3, '0'); };
}

// Work out category / sub-category for a file from its folder, using rules.json.
// Top folder = category; "<Brand> Spec Families/<Level>" = "Brand - Level"; Doors/Windows are flat.
// Returns { cat, sub, note } or null when the file sits directly in the root.
function classify(rel) {
  const dirs = rel.split('/').slice(0, -1);
  if (!dirs.length) return null;
  let cat = dirs[0];
  if ((rules.catAliases || {})[cat]) cat = rules.catAliases[cat];
  let sub = null, note = null;
  if (!(rules.flatCategories || []).includes(cat) && dirs.length >= 2) {
    const seg = dirs[1];
    const brand = (rules.brandFolders || []).find(b => new RegExp(b.match, 'i').test(seg));
    const fixed = (rules.subFolders || {})[dirs[0] + '/' + seg];
    if (brand) sub = dirs[2] ? brand.brand + ' - ' + dirs[2] : brand.brand;
    else if (fixed) sub = fixed;
    else note = 'sub-folder "' + seg + '" has no rule, filed under ' + cat + ' only';
  }
  return { cat: cat, sub: sub, note: note };
}

function displayName(file) {
  return path.basename(file).replace(/\.rfa$/i, '');
}

module.exports = { REPO, DATA, HTML, STATE_FILE, RULES_FILE, ROOT, readJson, writeJson, thinMesh, splitPaths, readSplit, writeSplit, rules, norm, relPath, toWindows, scanDisk, libraryFamilies, nextId, classify, displayName };
