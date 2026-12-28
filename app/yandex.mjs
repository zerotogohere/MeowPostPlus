import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchBrowser, BrowserError } from './browser.mjs';
import https from 'node:https';
import { parse } from './parse5.mjs';

const web = 'https://yandex.com/search/';
const endpoint = 'https://searchapi.api.cloud.yandex.net/v2/web/search';
// Use a dedicated agent so the desktop launcher's environment proxy is ignored.
const direct = new https.Agent({keepAlive: true, maxSockets: 4});

export function yandexQuery(query, params) {
  const format = params.get('format');
  const phrase = params.get('exact') === 'true' ? '"' + query.replaceAll('"', '') + '"' : query;
  const type = /^(epub|pdf|mobi|azw3|txt|fb2)$/.test(format) ? format : '电子书';
  const language = {chinese: '中文', english: 'English'}[params.get('language')];
  return [phrase, type, language].filter(Boolean).join(' ');
}

function nodes(root, predicate) {
  const matches = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (predicate(node)) matches.push(node);
    for (let i = (node.childNodes?.length || 0) - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return matches;
}
const tag = (root, name) => nodes(root, el => el.tagName === name);
const attr = (node, key) => node.attrs?.find(a => a.name === key)?.value || '';
const hasClass = (el, name) => attr(el, 'class').split(/\s+/).includes(name);
const content = node => nodes(node, el => el.nodeName === '#text').map(el => el.value).join('').replace(/\s+/g, ' ').trim();

export function parseYandexResults(body, xml = false) {
  const doc = parse(body);
  const rows = xml ? tag(doc, 'doc') : nodes(doc, el => hasClass(el, 'serp-item'));
  const links = new Map();
  for (const row of rows) {
    const title = xml ? tag(row, 'title')[0] : tag(row, 'h2')[0];
    const anchor = xml ? tag(row, 'url')[0] : tag(row, 'a').find(a => hasClass(a, 'OrganicTitle-Link') || tag(a, 'h2').length) || (title && tag(title, 'a')[0]);
    if (!title || !anchor) continue;
    let url;
    try { url = new URL(xml ? content(anchor) : attr(anchor, 'href')); }
    catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 4096) continue;
    const description = xml ? tag(row, 'passage')[0] : nodes(row, el => hasClass(el, 'OrganicTextContentSpan') || hasClass(el, 'TextContainer'))[0];
    const name = content(title).replace(/<\/?hlword>/gi, '').slice(0, 250);
    if (name && !links.has(url.href)) links.set(url.href, {
      name, url: url.href, host: url.hostname, snippet: description ? content(description).slice(0, 450) : ''
    });
    if (links.size === 20) break;
  }
  return [...links.values()];
}

function request(signal, data, key) {
  return new Promise((resolve, reject) => {
    const headers = {'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.7', 'User-Agent': 'MeowPostPlus/1.5'};
    headers['Content-Type'] = 'application/json';
    headers.Authorization = 'Api-Key ' + key;
    const req = https.request(endpoint, {agent: direct, method: 'POST', headers, signal}, res => {
      const parts = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', part => {
        size += part.length;
        if (size > 4 * 1024 * 1024) res.destroy(new Error('Response too large'));
        else parts.push(part);
      });
      res.on('end', () => resolve({status: res.statusCode, body: Buffer.concat(parts).toString('utf8')}));
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function apiSearch(text, credentials, signal) {
  if ([...text].length > 400) return {note:'Yandex 接口最多接受 400 个字符，请缩短搜索词。'};
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
  try {
    const payload = JSON.stringify({
      query: {searchType: 'SEARCH_TYPE_COM', queryText: text, page: '0'},
      folderId: credentials.folder, responseFormat: 'FORMAT_XML',
      groupSpec: {groupMode: 'GROUP_MODE_FLAT', groupsOnPage: '20', docsInGroup: '1'}
    });
    const response = await request(timeout, payload, credentials.key);
    if (response.status !== 200) {
      return {note: [401, 403].includes(response.status) ? '请检查 Yandex API 密钥、目录和权限。' :
        response.status === 429 ? 'Yandex 接口请求过多，请稍后重试。' : 'Yandex 接口请求失败，请检查配置。'};
    }
    const xml = Buffer.from(JSON.parse(response.body).rawData, 'base64').toString('utf8');
    const links = parseYandexResults(xml, true);
    return links.length ? {links} : {note: /<error\b/i.test(xml) ? 'Yandex 接口未能完成查询。' : '本次没有找到网页结果。'};
  } catch {
    return {note: timeout.aborted ? 'Yandex 接口超时，请稍后重试。' : '无法连接 Yandex 接口，请检查网络或接口配置。'};
  }
}

// The visible window is Chromium's own UI. Only read the requested search page.
// Verification is always performed by the user in the dedicated browser profile.
export class YandexBrowser {
  constructor(stateDir, launch = launchBrowser) {
    this.dir = path.join(stateDir,'yandex-web');
    this.launch = launch;
    this.queue = Promise.resolve();
  }
  search(url, visible, signal) {
    const task = this.queue.then(()=>this.read(url,visible,signal));
    this.queue = task.catch(()=>{});
    return task;
  }
  async read(url, visible, signal) {
    signal.throwIfAborted();
    if (visible && this.hidden) await this.closeContext();
    if (!this.context) {
      this.hidden = !visible;
      const ctx = this.context = await this.launch(this.dir,()=>{}, {headless:this.hidden});
      ctx.once('close',()=>{ if (this.context === ctx) this.context = this.page = null; });
      this.page = ctx.pages()[0] || await ctx.newPage();
    }
    signal.throwIfAborted();
    const page = this.page && !this.page.isClosed() ? this.page : (this.page = await this.context.newPage());
    const cancel = ()=>void page.close().catch(()=>{});
    signal.addEventListener('abort',cancel,{once:true});
    try {
      if (visible) await page.bringToFront();
      await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:20000});
      const deadline = Date.now() + (visible ? 300000 : 5500);
      let waiting = false;
      let resultDeadline = Date.now() + 5500;
      do {
        signal.throwIfAborted();
        if (page.isClosed()) return {note:'搜索窗口已关闭，请重试。'};
        const current = new URL(page.url());
        if (current.origin !== url.origin) return {note:'浏览器已离开 Yandex 搜索页。'};
        const challenge = /captcha|verification/i.test(current.pathname) ||
          await page.locator('.CheckboxCaptcha, .AdvancedCaptcha, form[action*="checkcaptcha"]').count() > 0;
        if (challenge) {
          if (!visible) return {verification:true, note:'Yandex 需要人机验证。请在专用窗口完成验证，结果会自动显示在这里。'};
          waiting = true;
          resultDeadline = Date.now() + 5500;
        } else if (/^\/search\/?$/.test(current.pathname) && current.searchParams.get('text') === url.searchParams.get('text')) {
          const html = await page.locator('.serp-item').evaluateAll(rows=>rows.slice(0,30).map(row=>row.outerHTML).join('')).catch(()=>'');
          if (html && page.url() === current.href) {
            const links = parseYandexResults(html);
            if (links.length) return {links};
          }
          if (await page.locator('.EmptySearch, .Misspell-NoResults').count()) return {note:'本次没有找到网页结果。'};
        }
        if (Date.now() >= resultDeadline) break;
        await sleep(waiting ? 600 : 250,undefined,{signal});
      } while (Date.now() < deadline);
      return {note:waiting ? '等待验证超时，请重试。' : '暂时无法读取网页结果，可打开内置浏览器查看。'};
    } finally {
      signal.removeEventListener('abort',cancel);
    }
  }
  async closeContext() {
    const ctx = this.context;
    this.context = this.page = null;
    if (ctx) await ctx.close().catch(()=>{});
  }
  async close() {
    await this.queue;
    await this.closeContext();
  }
}

const lifetime = 30 * 60 * 1000;
export class YandexSearch {
  constructor(stateDir, browser = new YandexBrowser(stateDir), api = apiSearch) {
    this.browser = browser;
    this.api = api;
    this.cache = new Map();
    this.active = new Map();
    this.credentials = null;
  }
  configure(credentials) {
    for (const task of this.active.values()) task.controller.abort();
    this.active.clear();
    this.cache.clear();
    this.credentials = credentials;
  }
  async search(query, params, signal, visible = false) {
    const text = yandexQuery(query,params);
    const credentials = this.credentials;
    const url = new URL(web);
    url.searchParams.set('text',text);
    const key = JSON.stringify([!!credentials,text]);
    const base = {links:[], api:!!credentials, url:url.href};
    if (visible && credentials) return {...base,note:'已启用 API，请刷新搜索结果。'};
    const now = Date.now();
    for (const [id,item] of this.cache) if (now-item.time >= lifetime) this.cache.delete(id);
    const saved = this.cache.get(key);
    if (saved && !visible && params.get('refresh') !== '1') return {...saved.data,cachedAt:saved.time};

    // Share identical requests between tabs, including billable API queries.
    signal.throwIfAborted();
    const id = key + (visible ? ':open' : '');
    let task = this.active.get(id);
    if (!task || task.controller.signal.aborted) {
      const controller = new AbortController();
      task = {controller, users:0};
      this.active.set(id,task);
      task.promise = (async()=>{
        try {
          const result = credentials ? await this.api(text,credentials,controller.signal)
            : await this.browser.search(url,visible,controller.signal);
          controller.signal.throwIfAborted();
          const data = {...base,...result};
          if (data.links.length) {
            this.cache.delete(key);
            if (this.cache.size >= 64) this.cache.delete(this.cache.keys().next().value);
            this.cache.set(key,{data,time:Date.now()});
          }
          return data;
        } catch (error) {
          controller.signal.throwIfAborted();
          return {...base,note:error instanceof BrowserError ? error.message :
            credentials ? 'Yandex 接口请求失败，请检查配置。' : '内置浏览器未能完成搜索，请检查网络或重新打开窗口。'};
        } finally {
          if (this.active.get(id) === task) this.active.delete(id);
        }
      })();
    }
    task.users++;
    const leave = ()=>{ if (--task.users === 0) task.controller.abort(); };
    signal.addEventListener('abort',leave,{once:true});
    try { return await task.promise; }
    finally {
      signal.removeEventListener('abort',leave);
      if (!signal.aborted) leave();
    }
  }
  async close() {
    this.configure(null);
    await this.browser.close();
  }
}
