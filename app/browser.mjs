import { chromium } from 'playwright-core';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export class BrowserError extends Error {}
function installedBrowser() {
  const env = process.env;
  const paths = process.platform === 'win32'
    ? [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)
      .flatMap(dir => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].map(p => path.join(dir,p)))
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome','/usr/bin/chromium'];
  return paths.find(p => existsSync(p));
}
export async function launchBrowser(dir, report, {headless = false} = {}) {
  let executablePath = installedBrowser();
  if (!executablePath) {
    // Reuse the existing browser installation, never its profile.
    const env = {...process.env, PLAYWRIGHT_BROWSERS_PATH:path.join(path.dirname(dir),'weread-web','browsers')};
    const cli = fileURLToPath(new URL('./node_modules/playwright-core/cli.js',import.meta.url));
    report('首次使用，正在准备浏览器');
    try {
      await promisify(execFile)(process.execPath,[cli,'install','chromium','--no-shell'],{env,windowsHide:true,timeout:300000});
      const {stdout} = await promisify(execFile)(process.execPath,['--input-type=module','-e',
        'import { chromium } from "playwright-core"; console.log(chromium.executablePath())'],
        {cwd:path.dirname(path.dirname(path.dirname(cli))),env,windowsHide:true});
      executablePath = stdout.trim();
    } catch { throw new BrowserError('无法自动准备浏览器，请检查网络或安装 Chrome、Edge。'); }
  }
  const profile = path.join(dir,'profile');
  await fs.mkdir(profile,{recursive:true,mode:0o700});
  const env = {...process.env};
  if (env.MEOW_BROWSER_HOME) {
    env.HOME = env.MEOW_BROWSER_HOME;
    if (process.platform==='win32') env.USERPROFILE = env.MEOW_BROWSER_HOME;
  }
  return chromium.launchPersistentContext(profile,{
    env,ignoreDefaultArgs:['--password-store=basic','--use-mock-keychain'],
    executablePath,headless,acceptDownloads:false,chromiumSandbox:true,viewport:null,
    args:['--no-first-run','--no-default-browser-check','--window-size=1080,820'],timeout:30000
  });
}
