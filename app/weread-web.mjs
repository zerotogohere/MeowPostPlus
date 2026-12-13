import { chromium } from 'playwright-core';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const origin = 'https://weread.qq.com';
const uploadURL = origin + '/web/upload';
const shelfURL = origin + '/web/shelf';
const input = 'input.bookUpload_fileSelectPanel_file, .bookUpload_fileSelectPanel input[type=file]';
const uploadPage = page => page.url().split(/[?#]/)[0].replace(/\/$/, '') === uploadURL;
class WebError extends Error {}
function checkOpen(page) {
  if (page.isClosed()) throw new WebError('微信读书窗口已关闭。');
}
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
async function launch(dir, report) {
  let executablePath = installedBrowser();
  if (!executablePath) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(dir,'browsers');
    const cli = fileURLToPath(new URL('./node_modules/playwright-core/cli.js',import.meta.url));
    report('首次使用，正在准备传书浏览器');
    try {
      await promisify(execFile)(process.execPath,[cli,'install','chromium','--no-shell'],{windowsHide:true,timeout:300000});
      const {stdout} = await promisify(execFile)(process.execPath,['--input-type=module','-e',
        'import { chromium } from "playwright-core"; console.log(chromium.executablePath())'],
        {cwd:path.dirname(path.dirname(path.dirname(cli))),windowsHide:true});
      executablePath = stdout.trim();
    } catch { throw new WebError('无法自动准备浏览器。可使用已安装的 Chrome 或 Edge，或保存后在官网手动传书。'); }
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
    executablePath,headless:false,acceptDownloads:false,chromiumSandbox:true,viewport:null,
    args:['--no-first-run','--no-default-browser-check','--window-size=1080,820'],timeout:30000
  });
}

export async function preparePage(page, report, timeout = 300000) {
  report('正在打开微信读书官方传书页');
  await page.goto(uploadURL,{waitUntil:'domcontentloaded',timeout:35000});
  const deadline = Date.now()+timeout;
  let prompted = false, redirected = false;
  while (Date.now()<deadline) {
    checkOpen(page);
    if (uploadPage(page) && await page.locator(input).count()) return;
    if (page.url().startsWith(origin + '/')) {
      const login = page.getByText('登录',{exact:true}).first();
      const entry = page.getByText('传书到手机',{exact:true}).first();
      const scan = page.getByText(/使用微信扫一扫登录|扫码登录微信读书/).first();
      if (await scan.isVisible() || await login.isVisible()) {
        if (!prompted) {
          report('请在弹出的微信读书官网窗口扫码登录');
          if (!await scan.isVisible()) {
            await (await entry.isVisible() ? entry : login).click({timeout:4000}).catch(()=>{});
          }
          prompted = true;
        }
      } else if (!uploadPage(page) && !redirected && await entry.isVisible()) {
        redirected = true;
        await page.goto(uploadURL,{waitUntil:'domcontentloaded',timeout:30000});
      }
    }
    await sleep(650);
  }
  throw new WebError('未能打开传书页，请检查网页登录状态或完成扫码。');
}

async function checkShelf(page, titles) {
  const shelf = await page.context().newPage();
  try {
    await shelf.goto(shelfURL,{waitUntil:'domcontentloaded',timeout:15000});
    for (let i=0;i<8;i++) {
      if (shelf.url().startsWith(shelfURL)) {
        const visible = (await shelf.locator('body').innerText({timeout:2000})).split('\n').map(t=>t.trim());
        if (titles.some(t=>t && visible.includes(t))) return true;
      }
      await sleep(800);
    }
    return false;
  } finally { await shelf.close().catch(()=>{}); }
}

export async function submitBook(page,file,report,timeout=240000) {
  const title = path.parse(file).name;
  const panel = page.locator('.bookUpload_fileSelectPanel').first();
  if (!uploadPage(page)) throw new WebError('当前网址不是微信读书官方传书页，已停止选书。');
  report('正在选择文件');
  let sent = false, processing = false, rejected = false;
  const observe = response => {
    if (!sent || response.request().method() !== 'POST') return;
    const {origin:host,pathname} = new URL(response.url());
    if (host!==origin || !['/web/cos/receive','/web/cos/notify'].includes(pathname)) return;
    if (!response.ok()) rejected = true;
    else if (pathname.endsWith('/notify')) processing = true;
  };
  page.on('response',observe);
  try {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser',{timeout:10000}),
      panel.click({timeout:9000})
    ]);
    if (!uploadPage(page) || !await chooser.element().evaluate(el=>el.ownerDocument===document &&
        window===window.top && (el.matches('input.bookUpload_fileSelectPanel_file') || !!el.closest('.bookUpload_fileSelectPanel'))))
      throw new WebError('未识别到官网的文件选择框，已停止传书。');
    sent = true;
    report('正在上传至微信读书官网');
    await chooser.setFiles(file,{timeout:30000});
    const deadline = Date.now()+timeout;
    while (Date.now()<deadline) {
      checkOpen(page);
      if (!uploadPage(page)) throw new WebError('网页已离开传书页，请先检查书架再重试。');
      const body = await page.locator('body').innerText({timeout:4000});
      const lines = body.split('\n').map(t=>t.trim());
      const failure = lines.find(t=>/上传失败|导入失败|解析失败|不支持该|暂不支持导入|已达.*上限|超过.*限制|请重新登录|登录已过期|格式不支持|文件损坏/.test(t));
      if (failure || rejected) throw new WebError('官网未能完成传书。'+(failure?.slice(0,110) || '请检查登录状态和导入额度。'));
      const existing = lines.some(t=>/书架中已存在|已在书架|已导入过|已存在于书架/.test(t));
      const complete = lines.some(t=>/^(?:已成功导入|导入完成|导入成功|已传至手机|已加入书架|已成功加入书架)(?:$|[，。！·\s])/.test(t));
      if (existing || complete || (processing && lines.includes('立即阅读'))) {
        report('官网已确认导入，正在核对书架');
        const shelf = await checkShelf(page,[title]).catch(()=>false);
        if (!complete && !existing && !shelf) throw new WebError('未在书架确认这本书，请检查书架再决定是否重试。');
        return {web:true,already_existed:existing,shelfConfirmed:shelf};
      }
      const percent = lines.map(t=>/^(\d{1,3})%$/.exec(t)).find(Boolean);
      if (processing || /正在解析|解析中|上传完成|上传成功/.test(body)) report('文件已上传，等待官网解析并入架');
      else if (percent) report('正在上传至微信读书官网',Math.min(100,Number(percent[1])));
      await sleep(500);
    }
    throw new WebError('等待官网确认超时。请先查看书架，避免重复导入。');
  } finally { page.off('response',observe); }
}

export class WeReadWeb {
  constructor(stateDir) {
    this.dir = path.join(stateDir,'weread-web');
    this.marker = path.join(this.dir,'connected');
    this.ready = null;
    this.context = null;
    this.uploading = false;
  }
  status() {
    return existsSync(this.marker) ? { name:'已保存网页登录', web:true } : null;
  }
  async connect(report) {
    if (this.ready) {
      report('等待微信读书网页登录');
      return this.ready;
    }
    this.ready = this.open(report).finally(()=>{ this.ready = null; });
    return this.ready;
  }
  async open(report) {
    try {
      report('正在启动微信读书传书窗口');
      const ctx = this.context ||= await launch(this.dir,report);
      ctx.once('close',()=>{ if (this.context===ctx) this.context=null; });
      const page = ctx.pages()[0] || await ctx.newPage();
      await page.bringToFront();
      await preparePage(page,stage=>{
        if (stage.includes('扫码')) void fs.rm(this.marker,{force:true}).catch(()=>{});
        report(stage);
      });
      await fs.writeFile(this.marker,'web',{mode:0o600});
      return page;
    } catch(e) {
      const closed = !this.context;
      await this.close();
      if (e instanceof WebError) throw e;
      if (closed && /closed/i.test(e.message)) throw new WebError('微信读书窗口已关闭，请重试。');
      throw new WebError(closed ? '传书浏览器启动失败，请关闭旧的传书窗口后重试。' : '微信读书官网连接失败，请检查网络后重试。');
    }
  }
  async login(report) {
    if (this.uploading) throw new WebError('传送任务正在使用微信读书窗口。');
    await this.connect(report);
    if (!this.uploading) await this.close();
  }
  async upload(file,report) {
    this.uploading = true;
    try {
      const page = await this.connect(report);
      return await submitBook(page,file,report);
    } catch(e) {
      if (e instanceof WebError) throw e;
      throw new WebError('网页传书中断，尚未确认入架。请先检查书架，再决定是否重试。');
    } finally {
      await this.close();
      this.uploading = false;
    }
  }
  async close() {
    const ctx = this.context;
    this.context = null;
    if (ctx) await ctx.close().catch(()=>{});
  }
  async logout() {
    if (this.ready || this.uploading) throw new WebError('正在连接或传书，请稍后再退出登录。');
    await this.close();
    await fs.rm(path.join(this.dir,'profile'),{recursive:true,force:true});
    await fs.rm(this.marker,{force:true});
  }
}
