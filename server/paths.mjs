import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const web = path.join(root, 'public');
// Only the desktop owner can configure this directory. Nothing under it is served by HTTP.
export const personal = path.resolve(process.env.FANPIAO_DATA || path.join(root, '.local'));
export const assistant = path.join(personal, 'assistant');
export const scripts = path.join(assistant, 'scripts');
export const cli = path.join(scripts, 'run.js');
export const profile = path.join(personal, 'profile');
export const stamp = path.join(personal, 'ready.json');
export const digest = '6243928ac9c6b043eb1d9178568533dd64097d9a3104d7573e629df33b8a1734';
export const source =
  'https://acc-1258344699.cos.accelerate.myqcloud.com/workbuddy/expert-marketplace/bundles/meituan-living-assistant.tar.gz';

if (personal === web || personal.startsWith(web + path.sep))
  throw Error('个人数据目录必须位于 public 目录外。');

let shortCli;
// Upstream launches its own .bin helper through the shell. Preserve a safe file-system alias
// for the entry point when a parent directory contains spaces. Never rewrite the package.
export function commandArgs(action) {
  if (!/[\s&|^%<>!"'()$\x00-\x1f]/.test(cli)) return [cli, action];
  if (!shortCli) {
    const invalid = () =>
      new Error('组件目录含空格或特殊字符，系统无法提供短路径。请移至没有空格的目录后重试。');
    if (process.platform !== 'win32') throw invalid();
    try {
      const script =
        '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (New-Object -ComObject Scripting.FileSystemObject).GetFile($env:FP_ENTRY).ShortPath';
      const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        env: { ...isolatedEnv(), FP_ENTRY: cli },
        timeout: 8000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (!path.isAbsolute(output) || /[\s&|^%<>!"'()$\x00-\x1f]/.test(output)) throw invalid();
      shortCli = output;
    } catch {
      throw invalid();
    }
  }
  return ['--preserve-symlinks-main', shortCli, action];
}

export async function makeHome(home = profile) {
  const profile = home;
  for (const dir of [profile, 'local', 'roaming', 'tmp', '.cache', '.config', '.npm']) {
    const dest = path.isAbsolute(dir) ? dir : path.join(profile, dir);
    await mkdir(dest, { recursive: true, mode: 0o700 });
  }
  await writeFile(
    path.join(profile, '.npmrc'),
    'audit=false\nfund=false\nignore-scripts=true\noffline=true\n',
    { mode: 0o600 }
  );
}

// Keep the assistant's own account state separate from other applications on the device.
// Do not inherit application API keys, debugging flags or NODE_OPTIONS.
export function isolatedEnv(home = profile) {
  const profile = home;
  const allowed =
    /^(path|systemroot|windir|comspec|pathext|programfiles(?:\(x86\))?|programdata|os|lang|lc_all|number_of_processors|processor_architecture|https?_proxy|no_proxy|ssl_cert_file|requests_ca_bundle|node_extra_ca_certs)$/i;
  const copy = Object.fromEntries(Object.entries(process.env).filter(([k]) => allowed.test(k)));
  return {
    ...copy,
    HOME: profile,
    USERPROFILE: profile,
    APPDATA: path.join(profile, 'roaming'),
    LOCALAPPDATA: path.join(profile, 'local'),
    XDG_CONFIG_HOME: path.join(profile, '.config'),
    XDG_CACHE_HOME: path.join(profile, '.cache'),
    TEMP: path.join(profile, 'tmp'),
    TMP: path.join(profile, 'tmp'),
    TMPDIR: path.join(profile, 'tmp'),
    npm_config_userconfig: path.join(profile, '.npmrc'),
    npm_config_ignore_scripts: 'true',
    npm_config_cache: path.join(profile, '.npm'),
    npm_config_offline: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    CODEBUDDY_PLUGIN_ROOT: assistant,
  };
}
