/**
 * Offline Static Asset Preparation Script for CAD Studio
 *
 * Stages 100% locally served Web Workers, unmodified WASM binaries, and permissive
 * open-source TTF fonts into apps/web/public/ so CAD Studio operates offline in
 * enterprise / government intranet environments with zero external CDN requests.
 *
 * License compliance:
 * - mtext-renderer-worker.js: MIT (@mlightcad/mtext-renderer)
 * - occt-import-js.{js,wasm} & worker: LGPL-2.1 (loaded dynamically unmodified in isolated Web Worker)
 * - web-ifc*.wasm: MPL-2.0 (unmodified binary)
 * - DejaVuSans.ttf: Bitstream Vera / Arev permissive license
 * - DroidSansFallbackFull.ttf: Apache-2.0 license
 * - ZERO GPL-3.0 LibreDWG / CAD-Lab binaries or cad-data non-redistributable fonts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const publicDir = path.join(repoRoot, 'apps', 'web', 'public');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function resolvePkgDir(pkgName, searchRoots) {
  for (const root of searchRoots) {
    const candidate = path.join(root, 'node_modules', ...pkgName.split('/'));
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return fs.realpathSync(candidate);
    }
  }
  throw new Error(`Cannot resolve package "${pkgName}". Did you run pnpm install?`);
}

function copyFileLogged(src, dest, label) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  const sizeKb = (fs.statSync(dest).size / 1024).toFixed(1);
  console.log(`[prepare-assets] ${label}: ${path.relative(repoRoot, dest)} (${sizeKb} KB)`);
}

const searchRoots = [
  path.join(repoRoot, 'packages', 'cad-engine'),
  path.join(repoRoot, 'packages', 'model-engine'),
  path.join(repoRoot, 'apps', 'web'),
  repoRoot,
];

// 1. MLightCAD MTEXT Web Worker (MIT — rewrite default CDN font base URL to local /cad-data/fonts/ for 100% air-gapped intranet operation)
const mtextDir = resolvePkgDir('@mlightcad/mtext-renderer', searchRoots);
const mtextWorkerSrc = path.join(mtextDir, 'dist', 'mtext-renderer-worker.js');
const mtextWorkerDest = path.join(publicDir, 'workers', 'mtext-renderer-worker.js');
ensureDir(path.dirname(mtextWorkerDest));
const mtextWorkerCode = fs
  .readFileSync(mtextWorkerSrc, 'utf8')
  .replaceAll('https://cdn.jsdelivr.net/gh/mlightcad/cad-data/fonts/', '/cad-data/fonts/');
fs.writeFileSync(mtextWorkerDest, mtextWorkerCode, 'utf8');
console.log(
  `[prepare-assets] MTEXT Worker (MIT, offline font URL): ${path.relative(repoRoot, mtextWorkerDest)} (${(fs.statSync(mtextWorkerDest).size / 1024).toFixed(1)} KB)`
);

// 2. OCCT STEP/IGES/BREP Worker + WASM (LGPL-2.1, unmodified dynamic Worker load)
const occtDir = resolvePkgDir('occt-import-js', searchRoots);
for (const file of ['occt-import-js.js', 'occt-import-js-worker.js', 'occt-import-js.wasm']) {
  copyFileLogged(
    path.join(occtDir, 'dist', file),
    path.join(publicDir, 'libs', 'occt', file),
    `OCCT ${file} (LGPL-2.1 unmodified)`
  );
}

// 3. WebIFC BIM WASM binaries (MPL-2.0, unmodified)
const webIfcDir = resolvePkgDir('web-ifc', searchRoots);
for (const file of ['web-ifc.wasm', 'web-ifc-mt.wasm']) {
  const candidate = path.join(webIfcDir, file);
  if (fs.existsSync(candidate)) {
    copyFileLogged(
      candidate,
      path.join(publicDir, 'libs', 'web-ifc', file),
      `WebIFC ${file} (MPL-2.0 unmodified)`
    );
  }
}

// 4. Open-source CAD fallback fonts (Bitstream Vera + Apache-2.0)
const fontsDestDir = path.join(publicDir, 'cad-data', 'fonts');
ensureDir(fontsDestDir);

const latinCandidates = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
];
const cjkCandidates = [
  '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
  '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
];

const latinSrc = latinCandidates.find((p) => fs.existsSync(p));
const cjkSrc = cjkCandidates.find((p) => fs.existsSync(p)) ?? latinSrc;

const fontCatalog = [];

if (latinSrc) {
  copyFileLogged(latinSrc, path.join(fontsDestDir, 'DejaVuSans.ttf'), 'Latin CAD Font (Permissive)');
  fontCatalog.push({
    name: [
      'DejaVuSans',
      'txt',
      'simplex',
      'romans',
      'romand',
      'romanc',
      'isocp',
      'isoct',
      'arial',
      'tahoma',
      'verdana',
      'times',
      'times new roman',
      'courier new',
      'gdt',
      'amgdt',
      'standard',
    ],
    file: 'DejaVuSans.ttf',
    type: 'mesh',
  });
}

if (cjkSrc) {
  const cjkFileName = 'DroidSansFallbackFull.ttf';
  copyFileLogged(cjkSrc, path.join(fontsDestDir, cjkFileName), 'CJK CAD Font (Apache-2.0)');
  fontCatalog.push({
    name: [
      'DroidSansFallbackFull',
      'simsun',
      'nsimsun',
      '宋体',
      '新宋体',
      'simhei',
      '黑体',
      'msyh',
      '微软雅黑',
      'fangsong',
      '仿宋',
      'kaiti',
      '楷体',
      'hztxt',
      'gbcbig',
      'chineset',
      'china',
      'tssdeng',
      'tssdchn',
    ],
    file: cjkFileName,
    type: 'mesh',
  });
}

fs.writeFileSync(path.join(fontsDestDir, 'fonts.json'), JSON.stringify(fontCatalog, null, 2), 'utf8');
console.log(`[prepare-assets] Font catalog written: apps/web/public/cad-data/fonts/fonts.json (${fontCatalog.length} font families)`);

// 5. Minimal clean-room ISO DXF template for AcApDocManager newDocument fallback
const templatesDir = path.join(publicDir, 'cad-data', 'templates');
ensureDir(templatesDir);
const minimalIsoDxf = [
  '0', 'SECTION',
  '2', 'HEADER',
  '9', '$ACADVER', '1', 'AC1015',
  '9', '$INSUNITS', '70', '4',
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'ENTITIES',
  '0', 'ENDSEC',
  '0', 'EOF',
  '',
].join('\n');
fs.writeFileSync(path.join(templatesDir, 'acadiso.dxf'), minimalIsoDxf, 'utf8');
console.log('[prepare-assets] Minimal template written: apps/web/public/cad-data/templates/acadiso.dxf');
