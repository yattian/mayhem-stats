// `npm run build` — makes dist/MayhemStats.exe (a Node single executable app) and dist/MayhemStats.zip to share.
// Steps: bundle the JS into one CommonJS file → node --build-sea (embeds it and public/ in a copy of node.exe)
//        → set icon + name → switch the exe to the Windows GUI subsystem so no console window appears.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { rcedit } from 'rcedit';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const exe = path.join(dist, 'MayhemStats.exe');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const step = (msg) => console.log(`• ${msg}`);

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist);

step('Bundling');
await build({
  entryPoints: [path.join(root, 'main.js')],
  outfile: path.join(dist, 'bundle.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  define: { APP_VERSION: JSON.stringify(pkg.version), 'import.meta.url': 'undefined' },
  logLevel: 'warning',
});

step('Building executable');
const assets = Object.fromEntries(fs.readdirSync(path.join(root, 'public')).map((f) => [f, path.join(root, 'public', f)]));
fs.writeFileSync(path.join(dist, 'sea-config.json'), JSON.stringify({
  main: path.join(dist, 'bundle.cjs'),
  output: exe,
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  assets,
}, null, 2));
execFileSync(process.execPath, ['--build-sea', path.join(dist, 'sea-config.json')], { stdio: 'inherit' });

step('Setting icon and name');
await rcedit(exe, {
  icon: path.join(root, 'build', 'icon.ico'),
  'file-version': pkg.version,
  'product-version': pkg.version,
  'version-string': {
    ProductName: 'Mayhem Stats',
    FileDescription: 'Mayhem Stats',
    OriginalFilename: 'MayhemStats.exe',
    InternalName: 'MayhemStats',
    CompanyName: 'Mayhem Stats',
    LegalCopyright: '',
  },
});

step('Hiding console window');
// PE header: e_lfanew at 0x3C → "PE\0\0" + 20-byte COFF header + optional header, whose Subsystem field is at +68.
const fd = fs.openSync(exe, 'r+');
const buf = Buffer.alloc(4);
fs.readSync(fd, buf, 0, 4, 0x3c);
const subsystemAt = buf.readUInt32LE(0) + 4 + 20 + 68;
fs.writeSync(fd, Buffer.from([2, 0]), 0, 2, subsystemAt); // 2 = WINDOWS_GUI, 3 = WINDOWS_CUI (console)
fs.closeSync(fd);

step('Zipping');
fs.copyFileSync(path.join(root, 'FRIENDS-README.txt'), path.join(dist, 'READ ME.txt'));
execFileSync('powershell.exe', ['-NoProfile', '-Command',
  `Compress-Archive -Force -Path '${exe}','${path.join(dist, 'READ ME.txt')}' -DestinationPath '${path.join(dist, 'MayhemStats.zip')}'`]);
for (const f of ['bundle.cjs', 'sea-config.json']) fs.rmSync(path.join(dist, f));

const mb = (f) => (fs.statSync(path.join(dist, f)).size / 1e6).toFixed(0) + ' MB';
console.log(`\nDone: dist/MayhemStats.exe (${mb('MayhemStats.exe')}), dist/MayhemStats.zip (${mb('MayhemStats.zip')})`);
