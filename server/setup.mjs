import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  personal,
  assistant,
  scripts,
  commandArgs,
  digest,
  stamp,
  source,
  isolatedEnv,
  makeHome,
} from './paths.mjs';

const run = promisify(execFile);
const hash = (data) => createHash('sha256').update(data).digest('hex');
const archive = path.join(personal, 'workbuddy-assistant.tgz');
const bin = path.join(
  scripts,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'pt-passport.cmd' : 'pt-passport'
);
const core = [
  'scripts/run.js',
  'scripts/auth.py',
  'scripts/mtuser-pt-passport-0.1.4.tgz',
  'scripts/config.json',
  'scripts/node_modules/@mtuser/pt-passport/dist/index.js',
  'scripts/node_modules/@mtuser/pt-passport/package.json',
  path.relative(assistant, bin),
];
const env = () => ({
  windowsHide: true,
  cwd: personal,
  timeout: 70000,
  maxBuffer: 2 ** 20,
  env: isolatedEnv(),
});

export async function ready() {
  try {
    const data = JSON.parse(await readFile(stamp, 'utf8'));
    await access(bin);
    if (data.version !== digest) return false;
    for (const f of core) if (hash(await readFile(path.join(assistant, f))) !== data.files[f]) return false;
    return true;
  } catch {
    return false;
  }
}

async function getArchive() {
  try {
    if (hash(await readFile(archive)) === digest) return;
  } catch {}
  console.log('正在获取腾讯 WorkBuddy 发布的美团生活助手组件…');
  let body;
  try {
    const res = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(16000) });
    if (!res.ok || Number(res.headers.get('content-length')) > 2000000) throw Error();
    body = Buffer.from(await res.arrayBuffer());
  } catch {
    try {
      const opts = { ...env(), maxBuffer: 2000000, encoding: 'buffer' };
      body = (
        await run(
          process.platform === 'win32' ? 'curl.exe' : 'curl',
          ['-q', '-fsS', '--max-time', '35', '--max-filesize', '2000000', '--proto', '=https', source],
          opts
        )
      ).stdout;
    } catch {
      throw Error('下载组件失败，请检查网络连接。不会退回到演示模式。');
    }
  }
  if (hash(body) !== digest) throw Error('上游组件版本已变化。请先审核新版本，未安装未验证的软件。');
  await writeFile(archive, body, { mode: 0o600 });
}

export async function setup() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 20 || (major === 20 && minor < 12)) throw Error('需要 Node.js 20.12 或更高版本。');
  if (await ready()) {
    commandArgs('init');
    return;
  }
  if (process.platform === 'win32' && /[&|^%<>!"\r\n]/.test(assistant))
    throw Error('目录名包含不适用于组件的特殊字符，请换用简单路径。');
  await makeHome();
  await getArchive();
  await mkdir(assistant, { recursive: true, mode: 0o700 });
  // Only an exact, pinned distribution is extracted. No third-party install or postinstall scripts run.
  try {
    await run('tar', ['-xzf', archive, '-C', assistant], env());
  } catch {
    throw Error('无法解包，请检查系统 tar 命令和目录权限。');
  }
  let output;
  const init = commandArgs('init');
  try {
    output = (await run(process.execPath, init, { ...env(), cwd: scripts })).stdout;
  } catch (e) {
    output = e.stdout || '';
  }
  let report;
  try {
    report = JSON.parse(output.trim());
  } catch {}
  if (!report?.ok) {
    const code = String(report?.error || 'INIT_FAILED').match(/^[A-Z_0-9]{1,60}$/)?.[0] || 'INIT_FAILED';
    throw Error('美团组件初始化未完成（' + code + '），请核对 Node.js、npm、Python 3 和安装目录。');
  }
  await access(bin);
  const files = {};
  for (const name of core) files[name] = hash(await readFile(path.join(assistant, name)));
  await writeFile(stamp, JSON.stringify({ version: digest, files }), { mode: 0o600 });
  console.log('美团生活助手组件已初始化。');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await setup();
    console.log('本机领券环境就绪。');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
