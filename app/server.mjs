import { WeReadWeb } from './weread-web.mjs';
import { YandexSearch } from './yandex.mjs';
import http from 'node:http';
import { searchLibgen, downloadLibgen, checkLibgenDownload, libgenID, defaultSites, normalizeSite, testLibgenSite } from './libgen.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes } from 'node:crypto';

const root = path.dirname(fileURLToPath(import.meta.url));
let port = 4318;
let origin;
let binary = process.env.ZLIB_UI_BINARY;
if (!binary) {
  const candidates = [
    '/opt/homebrew/bin/zlib',
    '/usr/local/bin/zlib',
    ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(directory => path.join(directory, process.platform === 'win32' ? 'zlib.exe' : 'zlib')),
  ];
  for (const candidate of candidates) {
    try { await fs.access(candidate); binary = candidate; break; } catch { /* Try the next installation path. */ }
  }
  binary ||= 'zlib';
}
const configDir = process.env.ZLIB_UI_CONFIG_DIR || path.join(os.homedir(), '.config/zlib');
const stateDir = process.env.ZLIB_UI_STATE_DIR || path.join(os.homedir(), '.local/share/zlib-ui');
const token = randomBytes(32).toString('hex');
const clean = s => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
const knownBooks = new Map();
const yandex = new YandexSearch(stateDir);
const downloadChecks = new Map();
const waitingChecks = new Set();
let runningChecks = 0;
const catalogPages = new Map();
const children = new Set();
const jobs = new Map();
const tempDirs = new Set();
const scratchDir = path.join(stateDir, 'temporary');
let queue = Promise.resolve();
let stateWrite = Promise.resolve();
let settingsWrite = Promise.resolve();
let qrLogin = null;
const web = new WeReadWeb(stateDir);
const pendingRoot = path.join(stateDir, 'pending-weread');
await fs.mkdir(pendingRoot,{recursive:true,mode:0o700});
function pending(job) {
  if (job.action !== 'weread' || !/^[a-f0-9-]{36}$/.test(job.id) || !job.pendingName ||
      path.basename(job.pendingName)!==job.pendingName || !/\.(epub|pdf|mobi|azw3|txt)$/i.test(job.pendingName))
    throw new Error('没有可重试的传书文件。');
  return path.join(pendingRoot,job.id,job.pendingName);
}
let preferences = { theme: 'light', extensions: 'epub', cleanup: true, autoCheck:true, readableFirst:true, hideMissing:true };
await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
const libgenFile = path.join(stateDir,'libgen-mirrors.json');
const defaultMirrors = () => defaultSites.map(site => ({site,enabled:true}));
let libgenMirrors = defaultMirrors();
try {
  const saved = JSON.parse(await fs.readFile(libgenFile,'utf8'));
  if (Array.isArray(saved) && saved.length && saved.every(m => normalizeSite(m.site) === m.site && typeof m.enabled === 'boolean')) {
    libgenMirrors = saved;
  }
} catch (e) { if (e.code !== 'ENOENT') console.error('Could not load LibGen mirrors'); }
function enabledSites() {
  return libgenMirrors.filter(m=>m.enabled).map(m=>m.site);
}
async function changeLibgenMirrors({action,site}) {
  let next = libgenMirrors.map(m=>({...m}));
  if (action === 'reset') next = defaultMirrors();
  else {
    site = normalizeSite(site);
    const index = next.findIndex(m=>m.site === site);
    if (action === 'add') {
      if (index !== -1) throw new Error('该镜像已在列表中。');
      next.push({site,enabled:true});
    } else {
      if (index === -1) throw new Error('镜像已移除，请刷新列表。');
      if (action === 'prefer') {
        next.splice(index,1);
        next.unshift({site,enabled:true});
      } else if (action === 'remove') next.splice(index,1);
      else if (action === 'enable' || action === 'disable') next[index].enabled = action === 'enable';
      else throw new Error('未知的镜像操作。');
    }
  }
  if (!next.length) throw new Error('请至少保留一个入口。可以停用最后一个入口。');
  await atomicJSON(libgenFile,next);
  libgenMirrors = next;
  catalogPages.clear();
  return { mirrors:next };
}
// The directory is exclusively owned by this app. Recover leftover temporary
// files after a crash before accepting new jobs.
let finishStartup;
const startup = new Promise(resolve => { finishStartup = resolve; });
try { preferences = { ...preferences, ...JSON.parse(await fs.readFile(path.join(stateDir, 'preferences.json'), 'utf8')) }; } catch (e) { if (e.code !== 'ENOENT') console.error('Could not read UI preferences'); }
try {
  const previous = JSON.parse(await fs.readFile(path.join(stateDir, 'jobs.json'), 'utf8'));
  for (const job of previous) {
    if (['queued', 'running'].includes(job.status)) {
      job.status = 'interrupted';
      job.error = '应用退出时任务尚未结束，请先检查微信读书书架，再决定是否重新操作。';
    }
    delete job.locked;
    if (job.pendingName) {
      try { await fs.access(pending(job)); }
      catch { delete job.pendingName; }
    }
    jobs.set(job.id, job);
  }
} catch (e) { if (e.code !== 'ENOENT') console.error('Could not read task history'); }

async function atomicJSON(file, value) {
  return atomicText(file, JSON.stringify(value, null, 2));
}
async function atomicText(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, value, { mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}
function saveJobs() {
  stateWrite = stateWrite.catch(() => {}).then(() => atomicJSON(path.join(stateDir, 'jobs.json'), [...jobs.values()].filter((j,i)=>j.pendingName || i>=jobs.size-100)));
  return stateWrite;
}
function execute(args, { onProgress, timeout = 240000, environment = {}, password } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true, cwd: stateDir, env: { ...process.env, ...environment, NO_COLOR: '1', TERM: 'dumb' }, stdio: [password ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    if (password) {
      child.stdin.on('error', () => {});
      child.stdin.end(password);
    }
    children.add(child);
    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeout);
    child.stdout.on('data', b => { stdout += b; });
    child.stderr.on('data', b => {
      stderr += clean(b);
      onProgress?.(clean(b));
    });
    child.on('error', e => { clearTimeout(timer); children.delete(child); reject(new Error(e.code === 'ENOENT' ? '未找到 zlib，请检查安装路径。' : e.message)); });
    child.on('close', code => {
      clearTimeout(timer); children.delete(child);
      if (timedOut) return reject(new Error('请求超时。如果正在导入，请先查看微信读书书架再操作。'));
      if (code !== 0) return reject(new Error(clean(stderr || stdout).trim() || `zlib 已退出 (${code})`));
      resolve(clean(stdout).trim());
    });
  });
}
async function cliJSON(args, options) { return JSON.parse(await execute([...args, '--json'], options)); }
function remember(data) {
  if (Array.isArray(data)) data = { books: data };
  for (const book of data.books || data.items || []) knownBooks.set(book.id, { ...knownBooks.get(book.id), ...book });
  return data;
}
function bookID(value) {
  if (typeof value !== 'string' || !/^\d+:[a-zA-Z0-9]+$/.test(value)) throw new Error('无效的图书编号，请从搜索结果选择图书。');
  return value;
}
function integer(value, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`请输入 ${min} 至 ${max} 之间的整数。`);
  return n;
}
function detail(id) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['mcp', '--read-only'], { windowsHide: true, cwd: stateDir, stdio: ['pipe', 'pipe', 'ignore'] });
    children.add(child);
    const lines = createInterface({ input: child.stdout });
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer); lines.close(); child.kill(); children.delete(child);
      err ? reject(err) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('读取图书详情超时')), 45000);
    const send = obj => child.stdin.write(JSON.stringify(obj) + '\n');
    child.on('error', e => finish(e));
    child.on('close', () => { if (!settled) finish(new Error('图书详情服务已退出')); });
    lines.on('line', line => {
      try {
        const response = JSON.parse(line);
        if (response.error) return finish(new Error(response.error.message));
        if (response.id === 1) {
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_book', arguments: { id } } });
        }
        if (response.id === 2) {
          const result = response.result;
          if (result.isError) return finish(new Error(result.content?.map(c => c.text || '').join('\n') || '读取详情失败'));
          finish(null, result.structuredContent || JSON.parse(result.content.find(c => c.type === 'text').text));
        }
      } catch (e) { finish(e); }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'zlib-ui', version: '1.0.0' } } });
  });
}

async function saveCopy(file) {
  const downloads = process.env.MEOW_DOWNLOADS || path.join(os.homedir(), 'Downloads');
  await fs.mkdir(downloads,{recursive:true});
  const {name,ext} = path.parse(file);
  for (let n=0; ; n++) {
    const target = path.join(downloads,name+(n ? ' ('+n+')' : '')+ext);
    try { await fs.copyFile(file,target,fs.constants.COPYFILE_EXCL); return target; }
    catch(e) { if(e.code!=='EEXIST') throw e; }
  }
}
async function clearPending(job) {
  const file = pending(job);
  await fs.rm(file,{force:true});
  delete job.pendingName;
  await fs.rmdir(path.dirname(file)).catch(()=>{});
}
async function runJob(job, localFile) {
  let dir;
  job.status = 'running'; job.stage = localFile ? '准备导入' : '下载图书';
  try {
    const retry = !!job.pendingName;
    dir = retry ? null : localFile?.dir || await fs.mkdtemp(path.join(scratchDir, 'book-'));
    if (dir) tempDirs.add(dir);
    await saveJobs();
    const progress = text => {
      const percent = [...text.matchAll(/(\d+)%/g)].at(-1);
      if (percent) job.progress = Number(percent[1]);
    };
    const output = retry ? {path:pending(job)} : localFile || (libgenID(job.book.id)
      ? await downloadLibgen(job.book, dir, percent => { job.progress = percent; }, enabledSites(), (host,index) => {
          job.mirror = host; job.progress = 0;
          job.stage = index ? '已切换镜像，正在下载' : '下载图书';
        })
      : await cliJSON(['download', bookID(job.book.id), '--dir', dir], { onProgress: progress }));
    const file = path.resolve(output.path);
    if (!retry && !file.startsWith(path.resolve(dir) + path.sep)) throw new Error('下载文件路径超出了临时目录。');
    job.progress = 0;
    if (job.action === 'weread') {
      if (!retry) {
        const name = path.basename(file);
        const target = pending({...job,pendingName:name});
        await fs.mkdir(path.dirname(target),{mode:0o700});
        await fs.rename(file,target);
        job.pendingName = name;
        await saveJobs();
      }
      const readyFile = pending(job);
      const info = await fs.lstat(readyFile);
      if (!info.isFile() || !info.size) throw new Error('待传文件无效，请重新选择图书。');
      job.result = await web.upload(readyFile,(stage,percent=0)=>{
        job.stage = stage;
        job.progress = percent;
      });
      try { await clearPending(job); job.cleaned = true; }
      catch { job.cleanupError = '已导入，待传副本未能清理。'; }
    } else if (job.action === 'kindle') {
      job.stage = '发送到 Kindle';
      await execute(['kindle', 'send', file], { onProgress: progress });
    } else if (job.action === 'download') {
      job.result = {path: await saveCopy(file)};
    }
    job.status = 'done'; job.progress = 100; job.stage = job.result?.web ? (job.result.shelfConfirmed ? '已在微信读书书架确认' : '官网已确认导入，未在书架核对到同名书') : '已完成';
  } catch (e) {
    job.status = 'failed'; job.error = e.message; job.stage = '未完成';
  } finally {
    if (dir) {
      try { await fs.rm(dir, { recursive: true, force: true }); tempDirs.delete(dir); job.cleaned = !job.pendingName; }
      catch { job.cleaned = false; job.cleanupError = '临时文件清理失败，请重启应用后检查。'; }
    }
    job.finishedAt = new Date().toISOString();
    await saveJobs();
  }
}
function enqueue(book, action, localFile) {
  const duplicate = [...jobs.values()].find(j => j.book.id === book.id && j.action === action && ['queued', 'running'].includes(j.status));
  if (duplicate) return duplicate;
  const job = { id: randomUUID(), book, action, status: 'queued', stage: '等待处理', progress: 0, createdAt: new Date().toISOString() };
  jobs.set(job.id, job);
  queue = queue.catch(() => {}).then(() => runJob(job, localFile));
  return job;
}

function startQR() {
  if (qrLogin?.status === 'waiting') return qrLogin;
  const login = qrLogin = {status:'waiting',message:'正在打开微信读书官网…'};
  web.login(message=>{login.message=message;}).then(()=>{
    login.status='done'; login.message='网页登录成功';
  },e=>{login.status='failed'; login.message=e.message;});
  return login;
}
async function handlePending({id,op}) {
  const job = jobs.get(id);
  if (!job?.pendingName || job.locked || ['queued','running'].includes(job.status))
    throw new Error('待传副本不存在或正在使用。');
  const file = pending(job);
  job.locked = true;
  try {
    if (op==='clear') { await clearPending(job); job.cleaned=true; }
    else if (op==='save') job.savedCopy=await saveCopy(file);
    else if (op==='retry' && job.status!=='done') {
      if ([...jobs.values()].some(j=>j.book.id===job.book.id && j.action==='weread' && ['queued','running'].includes(j.status)))
        throw new Error('这本书已经在传送队列中。');
      await fs.access(file);
      delete job.error; delete job.finishedAt;
      job.status='queued'; job.progress=0; job.stage='等待重新上传';
      jobs.delete(id); jobs.set(id,job);
      queue=queue.catch(()=>{}).then(()=>runJob(job));
    } else throw new Error('无效的任务操作');
  } finally { delete job.locked; await saveJobs(); }
  return job;
}

const envKeys = ['ZLIB_DOMAIN', 'ZLIB_PROXY', 'ZLIB_WEREAD_PROXY', 'ZLIB_DOWNLOAD_RETRIES', 'ZLIB_SEARCH_EXTENSIONS', 'ZLIB_SMTP_PWD'];
const kindleKeys = { KINDLE_TO: 'to', KINDLE_FROM: 'from', KINDLE_SMTP_HOST: 'smtp_host', KINDLE_SMTP_PORT: 'smtp_port', KINDLE_SMTP_SECURITY: 'smtp_security' };
async function settings() {
  const rows = await cliJSON(['config']);
  return { rows: rows.filter(r => r.key !== 'ZLIB_SMTP_PWD'), preferences };
}
async function writeSettings(data) {
  const values = data.values || {};
  for (const [key, value] of Object.entries(values)) {
    if (![...envKeys, ...Object.keys(kindleKeys)].includes(key)) throw new Error('未知的设置项');
    if (typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new Error('设置值必须是单行文本');
    if (key.includes('PROXY') && value && value !== 'direct') {
      const url = new URL(value);
      if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol)) throw new Error('代理协议无效');
    }
    if (key === 'ZLIB_DOMAIN' && value) {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.origin !== value) throw new Error('域名请使用 HTTPS 地址，不包含路径或结尾斜杠');
      const domains = await cliJSON(['doctor']);
      const mirrors = await cliJSON(['mirrors', 'list']);
      const current = await cliJSON(['config', 'network']);
      const allowed = [...domains.map(d => d.domain), ...current.filter(r => r.key === 'ZLIB_DOMAIN').map(r => r.value)];
      const mirrorText = JSON.stringify(mirrors);
      if (!allowed.includes(value) && !mirrorText.includes(JSON.stringify(value))) throw new Error('请先通过“信任镜像”添加此域名，再选择使用。');
    }
    if (key === 'ZLIB_DOWNLOAD_RETRIES' && value) integer(value, 0, 10);
    if (key === 'KINDLE_SMTP_PORT' && value) integer(value, 1, 65535);
    if (key === 'KINDLE_SMTP_SECURITY' && !['tls', 'starttls'].includes(value)) throw new Error('SMTP 安全方式无效');
  }
  await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
  const writes = new Map();
  const envFile = path.join(configDir, '.env');
  let content = await fs.readFile(envFile, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; return ''; });
  for (const key of envKeys.filter(k => Object.hasOwn(values, k))) {
    if (values[key].includes('***')) continue;
    const escaped = values[key].replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$');
    content = content.split('\n').filter(line => !new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`).test(line)).join('\n').trimEnd();
    content += `\n${key}="${escaped}"\n`;
  }
  if (envKeys.some(k => Object.hasOwn(values, k))) {
    writes.set(envFile, content);
  }
  const kindleFile = path.join(configDir, 'kindle.json');
  if (Object.keys(kindleKeys).some(k => Object.hasOwn(values, k))) {
    const kindle = JSON.parse(await fs.readFile(kindleFile, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; return '{}'; }));
    for (const [key, property] of Object.entries(kindleKeys)) if (Object.hasOwn(values, key)) kindle[property] = key === 'KINDLE_SMTP_PORT' ? Number(values[key]) : values[key];
    writes.set(kindleFile, JSON.stringify(kindle, null, 2));
  }
  const nextPreferences = { ...preferences, extensions: data.preferences?.extensions ?? preferences.extensions, theme: data.preferences?.theme === 'dark' ? 'dark' : 'light', cleanup: true };
  writes.set(path.join(stateDir, 'preferences.json'), JSON.stringify(nextPreferences, null, 2));
  const previous = new Map();
  for (const file of writes.keys()) previous.set(file, await fs.readFile(file).catch(e => { if (e.code !== 'ENOENT') throw e; return null; }));
  const changed = [];
  try {
    for (const [file, value] of writes) { await atomicText(file, value); changed.push(file); }
  } catch (error) {
    for (const file of changed.reverse()) {
      if (previous.get(file) === null) await fs.rm(file, { force: true });
      else await atomicText(file, previous.get(file));
    }
    throw error;
  }
  preferences = nextPreferences;
  return { saved: true };
}

async function body(req, max = 1024 * 1024) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > max) throw new Error('文件超过大小限制'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
// A closed tab or a replaced query must not keep using the mirrors.
function clientSignal(res) {
  const controller = new AbortController();
  if (res.destroyed) controller.abort();
  else res.once('close',()=>controller.abort());
  return controller.signal;
}
async function catalogPage(query,page,params,signal) {
  const sites = enabledSites();
  const key = JSON.stringify([sites,query,page,...['language','format','order','from','to','exact'].map(k=>params.get(k)||'')]);
  const now = Date.now();
  const lifetime = 30*60*1000;
  for (const [k,item] of catalogPages) if (now-item.time >= lifetime) catalogPages.delete(k);
  const saved = catalogPages.get(key);
  function cached(stale) {
    const time = new Date(saved.time).toLocaleTimeString('zh-CN',{hour12:false});
    const note = (stale?'搜索暂时失败，显示 ':'显示 ')+time+' 的书目缓存 · '+new URL(saved.data.mirror).hostname;
    return {...saved.data,cached:true,stale,note};
  }
  if (saved && now-saved.time < 180000 && params.get('refresh')!=='1') return cached(false);
  try {
    const data = await searchLibgen(query,page,params,sites,signal,!saved);
    signal.throwIfAborted();
    catalogPages.delete(key);
    if (data.books.length && JSON.stringify(sites) === JSON.stringify(enabledSites())) {
      if (catalogPages.size >= 48) catalogPages.delete(catalogPages.keys().next().value);
      catalogPages.set(key,{data,time:Date.now()});
    }
    return data;
  } catch (error) {
    signal.throwIfAborted();
    if (saved && catalogPages.get(key)===saved && Date.now()-saved.time < lifetime) return cached(true);
    throw error;
  }
}
// All tabs share three slots. A slot stays occupied until the actual request has settled.
function startWaitingChecks() {
  while (runningChecks < 3 && waitingChecks.size) {
    const entry = waitingChecks.values().next().value;
    waitingChecks.delete(entry);
    runningChecks++;
    checkLibgenDownload(entry.book,entry.sites,entry.controller.signal)
      .then(entry.resolve,entry.reject)
      .finally(()=>{
        runningChecks--;
        startWaitingChecks();
      });
  }
}
async function sharedCheck(book,sites,signal) {
  signal.throwIfAborted();
  const key = JSON.stringify([book.id,sites]);
  let entry = downloadChecks.get(key);
  if (!entry) {
    entry = {...Promise.withResolvers(),book,sites,controller:new AbortController(),readers:0};
    downloadChecks.set(key,entry);
    waitingChecks.add(entry);
    startWaitingChecks();
  }
  entry.readers++;
  function release() {
    signal.removeEventListener('abort',release);
    if (--entry.readers===0) {
      downloadChecks.delete(key);
      entry.controller.abort();
      if (waitingChecks.delete(entry)) entry.reject(entry.controller.signal.reason);
    }
  }
  signal.addEventListener('abort',release,{once:true});
  try { return await entry.promise; }
  finally { if (!signal.aborted) release(); }
}
async function api(req, url, res) {
  const endpoint = url.pathname.slice(5);
  if (req.method === 'GET') {
    if (endpoint === 'bootstrap') return { token, preferences, yandexApi:!!yandex.credentials, hasSession: await fs.access(path.join(configDir, 'session.json')).then(() => true, () => false) };
    if (endpoint === 'status') {
      const profile = await cliJSON(['profile']).then(value=>({value}),e=>({error:e.message}));
      return {profile:profile.value||null,profileError:profile.error,weread:web.status(),version:await execute(['version'])};
    }
    if (endpoint === 'books') {
      const view = url.searchParams.get('view') || 'search';
      const page = integer(url.searchParams.get('page') || 1, 1, 9999);
      if (view === 'favorites' || view === 'history') return remember(await cliJSON([view, '--page', String(page)]));
      if (view === 'popular') return remember(await cliJSON(['most-popular']));
      if (view === 'recommended') return remember(await cliJSON(['recommended']));
      const query = (url.searchParams.get('query') || '').trim();
      if (!query || query.length > 500) throw new Error('请输入书名、作者或 ISBN');
      const source = url.searchParams.get('source') || 'zlib';
      if (source === 'yandex') {
        if (req.headers['x-zlib-token'] !== token) throw new Error('页面会话失效，请刷新重试');
        return yandex.search(query, url.searchParams, clientSignal(res));
      }
      if (source === 'libgen') return remember(await catalogPage(query,page,url.searchParams,clientSignal(res)));
      if (source !== 'zlib') throw new Error('未知书目来源');
      const args = ['search', query, '--page', String(page), '--count', '20'];
      for (const [param, flag] of [['format', '--ext'], ['language', '--language'], ['order', '--order']]) {
        const value = url.searchParams.get(param); if (value && value !== '__default') args.push(flag, value);
      }
      for (const [param, flag] of [['from', '--from-year'], ['to', '--to-year']]) {
        const value = url.searchParams.get(param); if (value) args.push(flag, String(integer(value, 1000, 9999)));
      }
      if (url.searchParams.get('exact') === 'true') args.push('--exact');
      return remember(await cliJSON(args, { environment: url.searchParams.get('format') === '' ? { ZLIB_SEARCH_EXTENSIONS: '' } : {} }));
    }
    if (endpoint === 'book') {
      const id = url.searchParams.get('id');
      if (!libgenID(id)) return detail(bookID(id));
      if (!knownBooks.has(id)) throw new Error('请先重新搜索并选择此图书');
      return knownBooks.get(id);
    }
    if (endpoint === 'jobs') return [...jobs.values()].reverse();
    if (endpoint === 'settings') return settings();
    if (endpoint === 'domains') return cliJSON(['doctor']);
    if (endpoint === 'mirrors') return cliJSON(['mirrors', 'list']);
    if (endpoint === 'libgen-mirrors') return {mirrors:libgenMirrors};
    if (endpoint === 'qr') return qrLogin || { status: 'idle' };
  }
  if (req.method === 'POST') {
    if (req.headers['x-zlib-token'] !== token || (req.headers.origin && req.headers.origin !== origin)) throw new Error('页面会话失效，请刷新重试');
    if (endpoint === 'upload') {
      const name = path.basename(decodeURIComponent(req.headers['x-file-name'] || 'book.epub'));
      if (!/\.(epub|pdf|mobi|azw3|txt)$/i.test(name)) throw new Error('请选择 EPUB、PDF、MOBI、AZW3 或 TXT');
      const content = await body(req, /\.txt$/i.test(name) ? 20 * 1024 ** 2 : 300 * 1024 ** 2);
      const dir = await fs.mkdtemp(path.join(scratchDir, 'book-'));
      try {
        await fs.writeFile(path.join(dir, name), content, { mode: 0o600 });
        tempDirs.add(dir);
        return enqueue({ id: randomUUID(), name }, url.searchParams.get('target') === 'kindle' ? 'kindle' : 'weread', { dir, path: path.join(dir, name) });
      } catch (e) { await fs.rm(dir, { recursive: true, force: true }); throw e; }
    }
    const data = JSON.parse((await body(req)).toString() || '{}');
    if (endpoint === 'yandex-open') {
      const params = url.searchParams;
      const query = (params.get('query') || '').trim();
      if (!query || query.length > 500) throw new Error('请输入书名、作者或 ISBN');
      return yandex.search(query, params, clientSignal(res), true);
    }
    if (endpoint === 'yandex-config') {
      if (data.clear === true) yandex.configure(null);
      else {
        const folder = String(data.folder || '').trim();
        const key = String(data.key || '').trim();
        if (!/^[a-zA-Z0-9_-]{1,50}$/.test(folder) || !/^[\x21-\x7e]{10,512}$/.test(key))
          throw new Error('请检查 Yandex 目录 ID 和 API 密钥。');
        yandex.configure({folder,key});
      }
      return {enabled: !!yandex.credentials};
    }
    if (endpoint === 'libgen-display') {
      const {option,value} = data;
      if (!['autoCheck','readableFirst','hideMissing'].includes(option) || typeof value !== 'boolean') throw new Error('检测选项无效。');
      settingsWrite = settingsWrite.catch(()=>{}).then(async()=>{
        const next = {...preferences,[option]:value};
        await atomicJSON(path.join(stateDir,'preferences.json'),next);
        preferences = next;
        return {saved:true};
      });
      return settingsWrite;
    }
    if (endpoint === 'libgen-check') {
      const book = libgenID(data.id) && knownBooks.get(data.id);
      if (book?.source !== 'libgen') throw new Error('请重新搜索并选择 LibGen 图书。');
      const enabled = enabledSites();
      // The first pass uses the mirror that supplied this page. Only configured mirrors are eligible.
      const first = enabled.includes(data.mirror) ? data.mirror : enabled[0];
      const sites = data.phase === 'first' ? enabled.filter(site=>site===first) :
        data.phase === 'rest' ? enabled.filter(site=>site!==first) : enabled;
      const result = await sharedCheck(book,sites,clientSignal(res));
      return {...result,more:data.phase === 'first' && enabled.length > 1};
    }
    if (endpoint === 'libgen-mirrors') {
      if (data.action === 'test') {
        if (!libgenMirrors.some(m=>m.site===data.site)) throw new Error('请先添加该镜像。');
        return testLibgenSite(data.site);
      }
      settingsWrite = settingsWrite.catch(()=>{}).then(()=>changeLibgenMirrors(data));
      return settingsWrite;
    }
    if (endpoint === 'jobs') {
      const id = libgenID(data.id) ? data.id : bookID(data.id);
      if (!['weread', 'kindle', 'download'].includes(data.action)) throw new Error('无效的操作');
      const book = knownBooks.get(id);
      if (!book) throw new Error('请先重新搜索并选择此图书');
      if (data.action === 'weread' && !['epub', 'pdf', 'mobi', 'azw3', 'txt'].includes(book.extension?.toLowerCase())) throw new Error('微信读书不支持此格式，请选择 EPUB 等支持的格式');
      return enqueue(book, data.action);
    }
    if (endpoint === 'settings') {
      settingsWrite = settingsWrite.catch(() => {}).then(() => writeSettings(data));
      return settingsWrite;
    }
    if (endpoint === 'qr') return startQR();
    if (endpoint === 'pending') return handlePending(data);
    if (endpoint === 'login') {
      if (!data.email || !data.password) throw new Error('请填写邮箱和密码');
      const domain = String(data.domain ?? '').trim() || 'https://z-lib.gd';
      await execute(['login', '--domain', domain, '--email', String(data.email)], { environment: { MEOWPOST_STDIN_LOGIN: '1' }, password: String(data.password) });
      return { success: true };
    }
    if (endpoint === 'logout') { if(data.account==='weread') { await web.logout(); qrLogin=null; } else await execute(['logout']); return { success: true }; }
    if (endpoint === 'history-delete') { await execute(['history', '--delete', bookID(data.id)]); return { success: true }; }
    if (endpoint === 'mirror') {
      const action = data.action === 'remove' ? 'remove' : 'add';
      const args = ['mirrors', action, String(data.domain)];
      if (action === 'add') args.push('--yes');
      return { message: await execute(args) };
    }
  }
  throw new Error('接口不存在');
}

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  try {
    await startup;
    if (req.headers.host !== `127.0.0.1:${port}`) { res.writeHead(403); return res.end('Local access only'); }
    const url = new URL(req.url, origin);
    if (url.pathname.startsWith('/api/')) {
      if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== origin)) {
        res.writeHead(403); return res.end();
      }
      if (url.pathname === '/api/exit' && req.method === 'POST' && req.headers['x-zlib-token'] === token) {
        if (busy()) throw new Error('还有图书正在传送，请等任务结束后再退出。');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}'); void shutdown(); return;
      }
      const result = await api(req, url, res);
      if (res.destroyed) return;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(result)); return;
    }
    // Serve only application assets. No filesystem paths are exposed.
    const file = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/app-icon.png': 'app-icon.png' }[url.pathname];
    if (!file) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] });
    res.end(await fs.readFile(path.join(root, 'public', file)));
  } catch (e) {
    if (res.destroyed) return;
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: e.message }));
  }
});
server.once('listening', async () => {
  try {
    port = server.address().port;
    origin = `http://127.0.0.1:${port}`;
    await fs.rm(scratchDir, { recursive: true, force: true });
    await fs.mkdir(scratchDir, { recursive: true, mode: 0o700 });
    finishStartup();
    await execute(['version'], { timeout: 10000 });
    console.log('READY ' + origin);
  } catch (e) { console.error(e.message); process.exit(1); }
});
server.on('error', e => {
  if (port === 4318 && ['EADDRINUSE', 'EACCES'].includes(e.code)) {
    port = 0; server.listen(0, '127.0.0.1'); return;
  }
  console.error(e.message); process.exit(1);
});
server.listen(port, '127.0.0.1');
const busy = () => [...jobs.values()].some(j => ['queued', 'running'].includes(j.status));
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close();
  await Promise.all([web.close(),yandex.close()]);
  for (const child of children) child.kill('SIGTERM');
  await Promise.allSettled([...tempDirs].map(dir => fs.rm(dir, { recursive: true, force: true })));
  await saveJobs(); process.exit(0);
}
if (process.env.MEOW_DESKTOP === '1') {
  const commands = createInterface({ input: process.stdin });
  commands.on('line', cmd => {
    if (cmd === 'EXIT') { if (busy()) console.log('BUSY'); else void shutdown(); }
  });
  commands.on('close', () => void shutdown());
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
