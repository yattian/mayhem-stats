// 1-click self-updater: pulls updated source files from GitHub without touching node.exe or user data.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PACKAGED, LOCAL, ROOT } from './store.js';

export const UPDATE_REPO = 'yattian/mayhem-stats';
export const UPDATE_BRANCH = 'main';

const VERSION_FILE = path.join(ROOT, '.version.json');
const CONHOST = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe');
const CHECK_TTL_MS = 5 * 60 * 1000;

// Only update runtime app files — never touch node.exe, data/, .env, settings.json, or log.txt.
const ROOT_FILES = new Set([
  'main.js', 'server.js', 'lcu.js', 'store.js', 'startup.js',
  'tray.js', 'watch.js', 'updater.js', 'import.js', 'package.json',
  'MayhemStats.cmd', 'local.cmd', 'READ ME.txt',
]);

function isAllowedPath(rel) {
  if (!rel || rel.includes('..') || rel.startsWith('/')) return false;
  if (ROOT_FILES.has(rel)) return true;
  if (rel.startsWith('public/') && !rel.endsWith('/')) return true;
  if (rel.startsWith('build/') && !rel.endsWith('/')) return true;
  return false;
}

export function isGitRepo() {
  return fs.existsSync(path.join(ROOT, '.git'));
}

export function canSelfUpdate() {
  return !PACKAGED && !isGitRepo();
}

export function readLocalVersion() {
  try {
    return JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'));
  } catch {
    return { sha: null, date: null, message: null };
  }
}

let cachedCheck = null;
let cachedAt = 0;

async function ghJson(url) {
  const res = await fetch(url, {
    headers: {
      'Accept': 'application/vnd.github+json',
      'User-Agent': 'MayhemStats-Updater',
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
  return res.json();
}

export async function checkForUpdate({ force = false } = {}) {
  const local = readLocalVersion();
  const supported = canSelfUpdate();
  const base = {
    supported,
    isGitRepo: isGitRepo(),
    repo: UPDATE_REPO,
    currentSha: local.sha ? local.sha.slice(0, 7) : null,
    currentFullSha: local.sha || null,
  };

  if (!force && cachedCheck && Date.now() - cachedAt < CHECK_TTL_MS) {
    return { ...cachedCheck, ...base, upToDate: Boolean(local.sha && cachedCheck.latestFullSha === local.sha) };
  }

  const commit = await ghJson(`https://api.github.com/repos/${UPDATE_REPO}/commits/${UPDATE_BRANCH}`);
  const latestFullSha = commit.sha;
  const latestSha = latestFullSha.slice(0, 7);
  const latestMessage = (commit.commit?.message || '').split('\n')[0].trim();
  const latestDate = commit.commit?.committer?.date || commit.commit?.author?.date || null;
  const upToDate = Boolean(local.sha && local.sha === latestFullSha);

  cachedCheck = {
    ...base,
    upToDate,
    latestSha,
    latestFullSha,
    latestMessage,
    latestDate,
  };
  cachedAt = Date.now();
  return cachedCheck;
}

let updating = false;

export async function applyUpdate({ onRestart }) {
  if (!canSelfUpdate()) {
    throw new Error(isGitRepo() ? 'Running from a git repo — pull with git instead.' : 'Self-update requires the portable version.');
  }
  if (updating) throw new Error('An update is already in progress.');
  updating = true;

  try {
    const info = await checkForUpdate({ force: true });
    const sha = info.latestFullSha;
    if (!sha) throw new Error('Could not determine latest version.');

    // Fetch file tree for this exact commit so every download is pinned to the same snapshot.
    const treeData = await ghJson(`https://api.github.com/repos/${UPDATE_REPO}/git/trees/${sha}?recursive=1`);
    const files = (treeData.tree || [])
      .filter((entry) => entry.type === 'blob' && isAllowedPath(entry.path))
      .map((entry) => entry.path);

    if (!files.includes('main.js') || !files.includes('public/index.html')) {
      throw new Error('Update snapshot is missing required app files.');
    }

    // Download all files into memory first so a network hiccup never leaves a half-updated install.
    const downloads = await Promise.all(files.map(async (rel) => {
      const url = `https://raw.githubusercontent.com/${UPDATE_REPO}/${sha}/${rel.split('/').map(encodeURIComponent).join('/')}`;
      const res = await fetch(url, { headers: { 'User-Agent': 'MayhemStats-Updater' }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`Failed to download ${rel} (${res.status})`);
      return { rel, buf: Buffer.from(await res.arrayBuffer()) };
    }));

    // Write files to ROOT.
    for (const { rel, buf } of downloads) {
      const dest = path.join(ROOT, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    }

    fs.writeFileSync(VERSION_FILE, JSON.stringify({
      sha,
      date: info.latestDate,
      message: info.latestMessage,
      updatedAt: Date.now(),
    }, null, 2));

    cachedCheck = { ...info, currentSha: sha.slice(0, 7), currentFullSha: sha, upToDate: true };
    cachedAt = Date.now();

    // Schedule clean self-restart via signed conhost.exe + signed node.exe.
    setTimeout(() => {
      const nodeArgs = [path.join(ROOT, 'main.js')];
      if (LOCAL) nodeArgs.push('--local');
      nodeArgs.push('--restart');
      spawn(CONHOST, ['--headless', process.execPath, ...nodeArgs], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
      onRestart?.();
    }, 250);

    return { ok: true, sha: sha.slice(0, 7), files: downloads.length, restarting: true };
  } finally {
    updating = false;
  }
}
