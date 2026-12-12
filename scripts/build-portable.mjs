// `npm run build-portable` — builds dist/MayhemStats-portable.zip containing:
//   - an untouched, officially signed node.exe (passes Windows Smart App Control & SmartScreen)
//   - all JS/HTML/CSS runtime files + build/icon.ico
//   - MayhemStats.cmd (launches hidden in the tray with zero console window)
//   - .version.json stamped with the current git commit SHA for 1-click GitHub updates
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const stage = path.join(dist, 'MayhemStats');
const zipPath = path.join(dist, 'MayhemStats-portable.zip');

const RUNTIME_FILES = [
  'main.js', 'server.js', 'lcu.js', 'store.js', 'startup.js',
  'tray.js', 'watch.js', 'updater.js', 'import.js', 'package.json',
  'MayhemStats.cmd',
];

function git(args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

console.log('• Preparing dist/MayhemStats');
fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(stage, { recursive: true });

console.log('• Copying signed node.exe');
fs.copyFileSync(process.execPath, path.join(stage, 'node.exe'));

console.log('• Copying app files');
for (const f of RUNTIME_FILES) {
  fs.copyFileSync(path.join(root, f), path.join(stage, f));
}
fs.cpSync(path.join(root, 'public'), path.join(stage, 'public'), { recursive: true });
fs.mkdirSync(path.join(stage, 'build'), { recursive: true });
fs.copyFileSync(path.join(root, 'build', 'icon.ico'), path.join(stage, 'build', 'icon.ico'));
fs.copyFileSync(path.join(root, 'FRIENDS-README.txt'), path.join(stage, 'READ ME.txt'));

const sha = git(['rev-parse', 'HEAD']);
const date = git(['show', '-s', '--format=%cI', 'HEAD']);
const message = git(['show', '-s', '--format=%s', 'HEAD']);
fs.writeFileSync(path.join(stage, '.version.json'), JSON.stringify({ sha, date, message }, null, 2));
console.log(`• Stamped version: ${sha ? sha.slice(0, 7) : 'unknown'}`);

console.log('• Zipping dist/MayhemStats-portable.zip');
execFileSync('powershell.exe', [
  '-NoProfile', '-Command',
  `Compress-Archive -Force -Path '${stage}' -DestinationPath '${zipPath}'`,
], { stdio: 'inherit' });

const mb = (fs.statSync(zipPath).size / 1e6).toFixed(1);
console.log(`\nDone: dist/MayhemStats-portable.zip (${mb} MB)`);
