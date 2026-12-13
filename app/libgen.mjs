import { parse } from './parse5.mjs';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isIP, BlockList } from 'node:net';
import { lookup } from 'node:dns/promises';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

export const defaultSites = ['li','bz','vg','gl','la'].map(tld=>'https://libgen.'+tld);
export function normalizeSite(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  const invalid = new Error('请填写 HTTPS 镜像域名，不要包含账号、端口、路径或参数。');
  if (!raw || raw.length > 265 || /[\s\\@?#]/.test(raw) || !/^(?:https:\/\/)?[^/:]+\/?$/i.test(raw)) throw invalid;
  let url;
  try { url = new URL(/^https:\/\//i.test(raw) ? raw : 'https://'+raw); } catch { throw invalid; }
  const host = url.hostname;
  if (isIP(host) || host.length > 253 || !host.includes('.') || /\.(local|localhost|internal|lan|home|onion)$/i.test(host)
      || !host.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))) throw invalid;
  return url.origin;
}
const privateAddresses = new BlockList();
for (const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.168.0.0',16],['224.0.0.0',3],['::',128],['::1',128],['fc00::',7],['fe80::',10],['ff00::',8]]) {
  privateAddresses.addSubnet(ip,bits,isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}
async function checkSite(site) {
  if (normalizeSite(site) !== site) throw new Error('镜像地址无效。');
  if (defaultSites.includes(site)) return;
  const records = await lookup(new URL(site).hostname,{all:true}).catch(()=>[]);
  if (!records.length) throw new Error('无法解析镜像域名。');
  if (records.some(r=>privateAddresses.check(r.address,r.family===6?'ipv6':'ipv4'))) throw new Error('请使用公网镜像域名。');
}
const headers = { 'user-agent': 'Mozilla/5.0 (compatible; MeowPost/1.3; +https://github.com/uinipan/meowpost)' };
const allowedFormats = new Set('epub pdf mobi azw3 txt fb2 djvu cbz cbr doc docx rtf zip rar lit pdb azw djv odt'.split(' '));
const perPage = 25;
export function libgenID(id) { return typeof id === 'string' && /^libgen:[a-f0-9]{32}$/.test(id); }

function attr(node, name) { return node?.attrs?.find(item => item.name === name)?.value || ''; }
function findAll(root, tag) {
  const result = [], stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (node.nodeName === tag) result.push(node);
    if (node.childNodes) for (let i=node.childNodes.length-1;i>=0;i--) stack.push(node.childNodes[i]);
  }
  return result;
}
function text(node) {
  return findAll(node, '#text').map(n => n.value).join(' ').replace(/\s+/g,' ').trim().slice(0,600);
}
function localLink(anchor, site) {
  try {
    const url = new URL(attr(anchor, 'href'), site);
    if (url.origin === site && !url.username && !url.password) return url;
  } catch {}
}
function fileRef(cell, site) {
  for (const a of findAll(cell,'a')) {
    const u = localLink(a, site);
    if (!u || !['/ads.php','/get.php'].includes(u.pathname)) continue;
    const hash = u.searchParams.get('md5')?.toLowerCase();
    if (hash && /^[a-f0-9]{32}$/.test(hash)) return { id:'libgen:'+hash, direct:u.pathname === '/get.php' };
  }
}
export function parseResults(html, page = 1, filters = {}, site = defaultSites[0]) {
  const doc = parse(html);
  const table = findAll(doc,'table').find(el => attr(el,'id') === 'tablelibgen');
  const label = findAll(doc,'a').find(el => /[?&]curtab=f(?:&|$)/.test(attr(el,'href')) && /^Files\s*[\d,]+$/i.test(text(el)));
  const count = label ? Number(text(label).replace(/\D/g,'')) : undefined;
  if (!table && count !== 0) throw new Error('LibGen 没有返回书目页，请稍后重试。');
  const pages = Number(html.match(/new\s+Paginator\(\s*["']paginator_example_\w+["']\s*,\s*(\d+)/)?.[1]);
  const total_pages = Math.max(page, pages || Math.ceil((count || 0)/perPage));
  const books = new Map();
  let recognized = 0;
  for (const row of findAll(table,'tr')) {
    const c = row.childNodes.filter(el => el.tagName === 'td');
    if (c.length !== 9 && !(c.length === 5 && attr(c[0],'colspan') === '5')) continue;
    const ref = fileRef(c.at(-1),site);
    if (!ref) continue;
    recognized++;
    const extension = text(c.at(-2)).toLowerCase().replace(/^\./,'');
    if (!allowedFormats.has(extension) || books.has(ref.id)) continue;
    const editions = findAll(c[0],'a').filter(a => /(?:^|\/)edition\.php\?/.test(attr(a,'href')) && !findAll(a,'font').length);
    const title = text(editions.at(-1)) || text(findAll(c[0],'span')[0]) || text(c[0]);
    const isbn = findAll(c[0],'font').filter(f => attr(f,'color') === 'green').map(text).join(' · ');
    const full = c.length === 9;
    const year = full ? text(c[3]).match(/\b\d{4}\b/)?.[0] || '' : '';
    if ((filters.from && (!year || +year < +filters.from)) || (filters.to && (!year || +year > +filters.to))) continue;
    if (filters.format && extension !== filters.format) continue;
    const authors = full ? text(c[1]).split(/\s*;\s*/).filter(Boolean) : [];
    const lang = full ? text(c[4]) : '';
    const language = new Map([['Chinese','中文'],['English','英文']]).get(lang) || lang;
    const pages = text(c.at(-4)).match(/\b[1-9]\d*\b/g)?.at(-1) || '';
    books.set(ref.id, { ...ref, source:'libgen', name:title || '未命名图书', authors, isbn, year, extension,
      publisher:full ? text(c[2]) : '', language, pages, size:text(c.at(-3)) });
  }
  if (table && !recognized && count !== 0) throw new Error('LibGen 书目格式有变化，暂时无法读取下载信息。');
  return { books:[...books.values()], page, total_pages };
}

async function request(url, signal, download = false, probe = null) {
  const site = url.origin;
  for (let i=0;i<6;i++) {
    const cdn = download && /^(?:cdn\d*\.)?booksdl\.lc$/.test(url.hostname);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || (url.origin !== site && !cdn)) {
      throw new Error('LibGen 返回了不支持的跳转地址。');
    }
    const connect = new AbortController();
    const timer = setTimeout(()=>connect.abort(new DOMException('timeout','TimeoutError')),15000);
    let response;
    try { response = await fetch(url, {headers, signal:AbortSignal.any([signal,connect.signal]), redirect:'manual'}); }
    finally { clearTimeout(timer); }
    if (probe) {
      probe.http = response.status;
      if (cdn || (download && response.status === 200)) probe.node = url.hostname;
      if (response.status >= 400) {
        const body = (await sample(response)).toString('utf8');
        if (cdn && (response.status === 404 || response.status === 410 || missingFile(body))) probe.reason = 'missing';
        else if ([401,403].includes(response.status)) probe.reason = 'restricted';
        else if (response.status === 429 || response.status >= 500) probe.reason = 'busy';
        else probe.reason = 'unknown';
        throw new Error('下载检测失败');
      }
    }
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    if (response.status >= 500) {
      const message = cdn ? '文件节点无法提供该版本' :
        url.pathname === '/index.php' ? '搜索服务暂时繁忙' : '下载入口暂时繁忙';
      throw Object.assign(new Error(message+'（HTTP '+response.status+'）'),{status:response.status});
    }
    if (![301,302,303,307,308].includes(response.status) || !response.headers.get('location')) {
      throw new Error('LibGen 请求失败（HTTP '+response.status+'），请稍后重试。');
    }
    url = new URL(response.headers.get('location'),url);
  }
  throw new Error('LibGen 跳转次数过多。');
}
async function htmlOf(response) {
  const chunks=[];
  let size=0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 4*1024*1024) throw new Error('LibGen 返回的网页过大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function explain(error) {
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return Object.assign(new Error('LibGen 连接超时，请重试。'),{timeout:true});
  if (error instanceof TypeError) return new Error('暂时无法连接 LibGen，请检查网络后重试。');
  return error;
}
async function trySites(sites, operation, timeout, cancel) {
  const deadline = cancel ? AbortSignal.any([AbortSignal.timeout(timeout),cancel]) : AbortSignal.timeout(timeout);
  const errors = [];
  for (const site of sites) {
    if (deadline.aborted) break;
    try {
      await checkSite(site);
      cancel?.throwIfAborted();
      return await operation(site,deadline,errors.length);
    } catch (error) {
      cancel?.throwIfAborted();
      if (error.syscall && !['connect','getaddrinfo','read'].includes(error.syscall)) throw error;
      errors.push(new URL(site).hostname+' '+explain(error).message);
    }
  }
  if (!errors.length) throw new Error('请在偏好设置中启用 LibGen 镜像。');
  throw new Error('LibGen 已尝试 '+errors.length+' 个入口。'+errors.join('，'));
}
export async function testLibgenSite(site) {
  const start = Date.now();
  try {
    await checkSite(site);
    const result = await searchAt(site,'The Wonderful Wizard of Oz',1,new URLSearchParams(),AbortSignal.timeout(12000));
    if (!result.books.some(book=>/wizard/i.test(book.name))) throw new Error('没有找到检测书目。');
    return {ok:true, ms:Date.now()-start};
  } catch (error) { return {ok:false, error:explain(error).message}; }
}
export async function searchLibgen(query, page, params, sites=defaultSites, cancel, retry=true) {
  const budget = AbortSignal.timeout(60000);
  const signal = cancel ? AbortSignal.any([cancel,budget]) : budget;
  let retrySite;
  const search = async (site,deadline,index)=>{
    const result = await searchAt(site,query,page,params,AbortSignal.any([deadline,AbortSignal.timeout(18000)]));
    result.mirror = site;
    result.note = [(index ? '已切换到 ' : '当前入口 ')+new URL(site).hostname,result.note].filter(Boolean).join('。');
    return result;
  };
  try {
    return await trySites(sites,async (site,deadline,index)=>{
      try { return await search(site,deadline,index); }
      catch (error) {
        if (error.timeout || [500,502,503,504].includes(error.status)) retrySite ||= site;
        throw error;
      }
    },60000,signal);
  } catch (error) {
    cancel?.throwIfAborted();
    if (retry && retrySite && !signal.aborted) {
      try {
        await delay(2000,undefined,{signal});
        await checkSite(retrySite);
        signal.throwIfAborted();
        return await search(retrySite,signal,0);
      } catch { cancel?.throwIfAborted(); }
    }
    if (budget.aborted) throw new Error('LibGen 搜索超时，请稍后重试。');
    throw error;
  }
}
async function searchAt(site,query,page,params,signal) {
  const format = (params.get('format') || '').toLowerCase();
  const language = {chinese:'chi',english:'eng'}[params.get('language')];
  const filters={format:allowedFormats.has(format) ? format : '', from:params.get('from'), to:params.get('to')};
  const clauses=[];
  if(filters.format) clauses.push('ext:'+filters.format);
  if(typeof language === 'string') clauses.push('lang:'+language);
  if(filters.from && filters.from === filters.to && /^\d{4}$/.test(filters.from)) clauses.push('year:'+filters.from);
  const exact = params.get('exact') === 'true';
  const phrase = exact ? '"'+query.replaceAll('"',' ')+'"' : query;
  const url=new URL('/index.php',site);
  url.search=new URLSearchParams({req:[phrase,...clauses].join(' '),res:perPage,curtab:'f',page});
  if (exact || clauses.length) url.searchParams.set('gmode','on');
  const sort=new Map([['year','year'],['date','time_added'],['filesize','filesize'],['filesizeA','filesize'],['titleA','title']]);
  const order=params.get('order');
  if(sort.has(order)) {
    url.searchParams.set('order',sort.get(order));
    url.searchParams.set('ordermode',order.endsWith('A')?'asc':'desc');
  }
  try {
    const response = await request(url,signal);
    const result = parseResults(await htmlOf(response),page,filters,site);
    const notes = [];
    if (filters.from !== filters.to && (filters.from || filters.to)) notes.push('年份范围按每页筛选');
    if (order === 'popular') notes.push('LibGen 不提供热度排序，按站点顺序显示');
    result.note = notes.join('。');
    return result;
  } catch(e) { throw explain(e); }
}
export async function downloadLibgen(book, dir, progress, sites=defaultSites, onSite=()=>{}) {
  if (!libgenID(book.id) || !allowedFormats.has(book.extension)) throw new Error('LibGen 图书记录无效，请重新搜索。');
  return trySites(sites,async (site,signal,index)=>{
    onSite(new URL(site).hostname,index);
    return downloadAt(site,book,dir,progress,signal);
  },240000);
}
async function fileResponse(site, book, signal, probe) {
  const hash = book.id.slice(7);
  let url = new URL('/get.php?md5='+hash,site);
  if (!book.direct) {
    const info = await request(new URL('/ads.php?md5='+hash,site),AbortSignal.any([signal,AbortSignal.timeout(15000)]),false,probe);
    const links = findAll(parse(await htmlOf(info)),'a').map(a=>localLink(a,site));
    url = links.find(u => u?.pathname === '/get.php' && u.searchParams.get('md5')?.toLowerCase() === hash);
    if (!url) {
      if (probe) probe.reason = 'noLink';
      throw new Error('LibGen 没有提供此文件的下载链接，请换一个版本。');
    }
  }
  return request(url,signal,true,probe);
}

// Use the same GET as a download. Stop immediately after reading the prefix, even for error pages.
async function sample(response) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(4096);
  let size = 0;
  try {
    while (size < bytes.length) {
      const {done,value} = await reader.read();
      if (done) break;
      size += Buffer.from(value.buffer,value.byteOffset,value.byteLength).copy(bytes,size);
    }
    return bytes.subarray(0,size);
  } finally {
    await reader.cancel().catch(()=>{});
  }
}
const missingFile = text => /\bfile (?:not found|does not exist)\b/i.test(text);
function inspectSample(response, bytes, book) {
  const total = Number(response.headers.get('content-length'));
  if (total > 1024**3) return 'oversize';
  if (!bytes.length) return 'empty';
  const prefix = bytes.toString('utf8').trimStart();
  const type = response.headers.get('content-type') || '';
  if (/html|json/i.test(type) || /^(?:<!doctype\s+html|<html|<head|<body|<script|<\?php)/i.test(prefix)) {
    return missingFile(prefix) ? 'missing' : 'webpage';
  }
  if (/^file (not found|does not exist)\b/i.test(prefix)) return 'missing';
  if (bytes.length < 4096 || total === bytes.length) {
    return createHash('md5').update(bytes).digest('hex') === book.id.slice(7) ? 'verified' : 'mismatch';
  }
  const ext = book.extension;
  if (ext === 'pdf' && !bytes.subarray(0,1024).includes('%PDF-')) return 'mismatch';
  if (['epub','docx','odt','zip','cbz'].includes(ext) && !prefix.startsWith('PK\x03\x04')) return 'mismatch';
  if (['mobi','azw','azw3'].includes(ext) && !['BOOKMOBI','TEXtREAd'].includes(bytes.toString('ascii',60,68))) return 'mismatch';
  if (ext !== 'txt' && /^text\/plain/i.test(type)) return 'unknown';
  return 'available';
}
export async function checkLibgenDownload(book, sites=defaultSites, cancel) {
  if (!libgenID(book.id) || !allowedFormats.has(book.extension)) throw new Error('LibGen 图书记录无效，请重新搜索。');
  if (!sites.length) throw new Error('请在偏好设置中启用 LibGen 镜像。');
  const attempts = [];
  const deadline = cancel ? AbortSignal.any([AbortSignal.timeout(45000),cancel]) : AbortSignal.timeout(45000);
  for (const site of sites) {
    if (deadline.aborted) break;
    const signal = AbortSignal.any([deadline,AbortSignal.timeout(12000)]);
    const attempt = {mirror:new URL(site).hostname};
    attempts.push(attempt);
    try {
      await checkSite(site);
      cancel?.throwIfAborted();
      const response = await fileResponse(site,book,signal,attempt);
      attempt.reason = inspectSample(response,await sample(response),book);
      if (['available','verified'].includes(attempt.reason)) return {status:attempt.reason,attempts};
    } catch (e) {
      cancel?.throwIfAborted();
      attempt.reason ||= signal.aborted || ['TimeoutError','AbortError'].includes(e.name) ? 'timeout' :
        e instanceof TypeError ? 'network' : 'unknown';
    }
  }
  const reasons = new Set(attempts.map(a=>a.reason));
  if (attempts.length < sites.length) reasons.add('timeout');
  return {status:reasons.size === 1 ? [...reasons][0] : 'inconclusive',attempts};
}
async function downloadAt(site, book, dir, progress,signal) {
  const hash = book.id.slice(7);
  try {
    const response = await fileResponse(site,book,signal);
    const total = Number(response.headers.get('content-length'));
    const limit = 1024**3;
    if (total > limit || /html|json/i.test(response.headers.get('content-type') || '')) {
      await response.body.cancel();
      throw new Error(total > limit ? '文件超过 1 GB。' : 'LibGen 返回了网页，未取得电子书。');
    }
    const stem = Array.from(book.name.replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'_')).slice(0,78).join('').trim().replace(/[. ]+$/,'');
    const name = !stem || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem) ? 'LibGen-'+hash.slice(0,10) : stem;
    const output = path.join(dir,name+'.'+book.extension);
    const md5 = createHash('md5');
    let size=0;
    const file = await fs.open(output,'wx');
    try {
      await pipeline(response.body,async function* (stream) {
        for await (const chunk of stream) {
          size += chunk.length;
          if(size>limit) throw new Error('文件超过 1 GB。');
          md5.update(chunk);
          if (total) progress(Math.min(99,Math.floor(100*size/total)));
          yield chunk;
        }
      },file.createWriteStream(),{signal});
      if (!size || md5.digest('hex') !== hash) throw new Error('文件与 LibGen 书目不匹配，已取消保存。');
    } catch (e) {
      await file.close();
      await fs.rm(output,{force:true});
      throw e;
    }
    progress(100);
    return { path:output };
  } catch(e) { throw explain(e); }
}
