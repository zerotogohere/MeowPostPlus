const $ = (selector, parent = document) => parent.querySelector(selector);
const main = $('#main');
const labels = { search: '搜索图书', popular: '热门图书', recommended: '为你推荐', favorites: '我的收藏', history: '下载历史', transfers: '传送任务', accounts: '账号与连接', settings: '偏好设置' };
const state = { view: 'search', query: '', page: 1, format: '__default', language: '', order: 'bestmatch', from: '', to: '', exact: false, list: false, books: [], totalPages: 1, status: null, jobs: [], preferences: {}, token: '', request: 0 };
let toastTimer;
let qrTimer;
let jobsPolling = false;
let previousActive = 0;
let statusPending = null;
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const author = book => (book.authors || []).join(' / ') || '作者信息待补充';
const date = value => new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const actionName = action => ({ weread: '微信读书', kindle: 'Kindle', download: '保存到电脑' }[action]);
function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 4500);
}
async function api(endpoint, data, options = {}) {
  const response = await fetch(`/api/${endpoint}`, {
    ...options,
    ...(data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zlib-Token': state.token }, body: JSON.stringify(data) }),
  });
  const result = await response.json();
  if (!response.ok && /not logged in/i.test(result.error || "")) throw new Error(/weread/i.test(result.error) ? "请先连接微信读书。" : "请先在「账号与连接」中登录 Z-Library。");
  if (!response.ok) throw new Error(result.error || '请求失败，请稍后重试');
  return result;
}
function heading(title, subtitle, action = '') {
  return `<span class="eyebrow">MEOWPOST</span><div class="page-heading"><div><h1>${escape(title)}</h1><p>${escape(subtitle)}</p></div>${action}</div>`;
}
function loading() { return '<div class="loading"><span class="spinner"></span>正在寻找好书…</div>'; }
function errorHTML(error) { return `<div class="error">${escape(error)}<br><button class="button secondary small" data-action="retry">重新加载</button> <button class="button secondary small" data-view="accounts">检查账号连接</button></div>`; }
function quota() {
  const profile = state.status?.profile;
  return profile?.quota_known ? `<div class="quota">Z-Library 今日可下载 <b>${profile.daily_remaining}</b> / ${profile.daily_allowed} 本</div>` : '';
}
function banner() {
  return `<div class="import-banner"><div class="import-mark">⇄</div><div><h3>找到好书，直接送到微信读书</h3><p>官网确认导入后清理副本，失败可直接重试。</p></div><button class="button secondary small" data-view="transfers">导入本地图书 <span>↗</span></button></div>`;
}
function filterControl(name, label, options, selected) {
  const current = options.find(([value]) => value === selected) || options[0];
  return `<div class="filter-control">
    <input type="hidden" name="${name}" value="${escape(current[0])}">
    <button type="button" class="filter-trigger" id="filter-${name}" data-filter-toggle="${name}" aria-label="${label}，${escape(current[1])}" aria-haspopup="listbox" aria-expanded="false" aria-controls="options-${name}">
      <span class="filter-caption">${label}</span><span class="filter-value">${escape(current[1])}</span><i aria-hidden="true"></i>
    </button>
    <div class="filter-options" id="options-${name}" role="listbox" aria-labelledby="filter-${name}" hidden>
      ${options.map(([value, text]) => `<button type="button" role="option" aria-selected="${value === current[0]}" tabindex="-1" data-filter-name="${name}" data-filter-value="${escape(value)}"><span>${escape(text)}</span><span class="option-check" aria-hidden="true">✓</span></button>`).join('')}
    </div>
  </div>`;
}
function closeFilterMenus() {
  document.querySelectorAll('.filter-trigger[aria-expanded="true"]').forEach(trigger => {
    trigger.setAttribute('aria-expanded', 'false');
    document.getElementById(trigger.getAttribute('aria-controls')).hidden = true;
  });
}
function searchPage() {
  return `${heading('下一本好书，从这里开始', '输入书名、作者或 ISBN，同时搜索 Z-Library、LibGen 和 Yandex。', quota())}
  <form id="search-form"><div class="search-box"><span class="search-symbol">⌕</span><input id="search-query" name="query" autocomplete="off" aria-label="书名、作者或 ISBN" placeholder="你想读什么？" value="${escape(state.query)}"><button class="button" type="submit">搜索图书 <span>↗</span></button></div>
  <div class="filters">
    ${filterControl('format', '格式', [['__default', '默认格式'], ['', '全部格式'], ...['epub', 'pdf', 'mobi', 'azw3', 'txt', 'fb2'].map(value => [value, value.toUpperCase()])], state.format)}
    ${filterControl('language', '语言', [['', '全部语言'], ['chinese', '中文'], ['english', '英文']], state.language)}
    ${filterControl('order', '排序', [['bestmatch', '最相关'], ['popular', '最受欢迎'], ['year', '出版年份'], ['date', '最新上传'], ['filesizeA', '文件从小到大'], ['filesize', '文件从大到小'], ['titleA', '书名 A–Z']], state.order)}
    <button class="more" id="more-filters" type="button" aria-expanded="false" aria-controls="advanced-filters">更多筛选 <i aria-hidden="true"></i></button>
    <div class="advanced" id="advanced-filters" hidden>
      <span class="advanced-label">出版年份</span><input type="number" name="from" aria-label="起始年份" placeholder="起始年份" min="1000" max="9999" value="${escape(state.from)}"><span>—</span><input type="number" name="to" aria-label="结束年份" placeholder="结束年份" min="1000" max="9999" value="${escape(state.to)}"><label><input type="checkbox" name="exact" ${state.exact ? 'checked' : ''}> 精确匹配</label>
    </div>
  </div></form>
  <div class="search-suggestions"><button id="yandex-mode" class="suggestion" data-action="yandex-config">Yandex · ${state.yandexApi ? 'API' : '内置浏览器'}</button><span>试试搜索</span>${['油炸绿番茄', '史铁生', '女性文学'].map(query => `<button class="suggestion" data-query="${query}">${query}</button>`).join('')}</div>${banner()}<div id="results">${loading()}</div>`;
}
function cover(book, detail = false) {
  const src = typeof book.cover === 'string' && book.cover.startsWith('https://') ? book.cover : '';
  if (src) return `<img ${detail ? '' : 'class="book-cover"'} src="${escape(src)}" alt="${escape(book.name)}封面" loading="lazy" referrerpolicy="no-referrer"><div class="cover-fallback" hidden><span>${escape(book.name)}</span><small>${escape(author(book))}</small></div>`;
  return `<div class="cover-fallback"><span>${escape(book.name)}</span><small>${escape(author(book))}</small></div>`;
}
function bindCovers(parent) {
  parent.querySelectorAll('img').forEach(img => {
    img.addEventListener('error', () => { img.hidden = true; if (img.nextElementSibling) img.nextElementSibling.hidden = false; }, { once: true });
    if (img.complete && img.naturalWidth === 0) img.dispatchEvent(new Event('error'));
  });
}
function bookScores(book) {
  if (book.id?.startsWith('libgen:')) return `<div class="book-scores">${escape([book.language, book.pages && book.pages+' 页'].filter(Boolean).join(' · ') || 'LibGen')}</div>`;
  const fields = [['rating', '兴趣评分'], ['quality', '文件质量']];
  return `<div class="book-scores">${fields.map(([key, label]) => {
    const raw = book[key];
    const value = Number(raw);
    const available = raw !== null && raw !== undefined && String(raw).trim() !== '' && Number.isFinite(value) && value >= 0;
    const score = available ? value.toFixed(1) : '暂无评分';
    return `<span class="book-score${available ? '' : ' unavailable'}"><span>${label}</span><strong>${score}</strong></span>`;
  }).join('')}</div>`;
}
const fileChecks = new Map();
const checkLabels = {
  available:'文件开头可读', verified:'文件校验通过', missing:'未找到文件', busy:'服务繁忙',
  restricted:'访问受限', timeout:'检测超时', network:'连接失败', noLink:'缺少下载链接',
  webpage:'返回了网页', empty:'文件为空', mismatch:'文件不匹配', oversize:'超过 1 GB',
  unknown:'暂时无法确认', inconclusive:'暂时无法确认'
};
function checkContent(id, detail) {
  const check = fileChecks.get(id);
  const {status,attempts=[]} = check || {};
  const ok = status === 'available' || status === 'verified';
  const pending = status === 'pending';
  const partial = status === 'inconclusive' && attempts.some(a=>a.reason === 'missing');
  const label = check?.confirm ? '待复查其他入口' : partial ? '部分缺文件，其余未确认' : check?.error || checkLabels[status] || '';
  const description = status === 'missing' ? '建议换一个版本，或稍后重新检测。' :
    status === 'available' ? '已读到文件开头，下载完成后还会校验整个文件。' :
    !check ? '只读取文件开头，不保存或发送图书。' : '';
  const rows = attempts.map(a=>a.mirror+(a.node && a.node !== a.mirror ? ' → '+a.node : '')+' · '+checkLabels[a.reason]+(a.http >= 400 ? ' (HTTP '+a.http+')' : ''));
  const nodes = new Set(attempts.map(a=>a.node).filter(Boolean)).size;
  const summary = attempts.length+' 个入口'+(nodes ? ' · '+nodes+' 台文件服务器' : '');
  const hint = [description,...rows].filter(Boolean).join('\n');
  const result = '<span class="check-result '+(ok?'check-ok':status?'check-warn':'')+'" role="status">'+escape(label)+'</span>';
  const action = '<button type="button" data-check-file="'+escape(id)+'" '+(pending?'disabled':'')+'>'+(pending?'正在检测…':check?'重新检测':'检测下载')+'</button>';
  return '<div class="check-line" title="'+escape(hint)+'">'+action+result+'</div>'+
    (detail && description ? '<div class="check-note">'+escape(description)+'</div>' : '')+
    (detail && rows.length ? '<details><summary>'+escape(summary)+' · '+check.time+'</summary>'+rows.map(r=>'<div>'+escape(r)+'</div>').join('')+'</details>' : '');
}
function fileCheckHTML(book,detail=false) {
  if (!book.id?.startsWith('libgen:')) return '';
  return '<div class="file-check'+(detail?' check-detail':'')+'" data-file-id="'+escape(book.id)+'">'+checkContent(book.id,detail)+'</div>';
}
function refreshCheck(id) {
  for (const el of document.querySelectorAll('[data-file-id]')) {
    if (el.dataset.fileId === id) el.innerHTML = checkContent(id,el.classList.contains('check-detail'));
  }
}
let activeChecks = 0;
let checkSequence = 0;
const readable = check => ['available','verified'].includes(check?.status);
const missing = book => fileChecks.get(book.id)?.status === 'missing';
const checked = book => {
  const task = fileChecks.get(book.id);
  return task && !task.error && task.status !== 'pending' && !task.confirm;
};
function checkOptions() {
  return Object.entries({autoCheck:'自动检测', readableFirst:'可读优先', hideMissing:'隐藏失效'}).map(([key,label])=>
    '<label '+(key!=='autoCheck' && state.preferences.autoCheck?'hidden':'')+'><input type="checkbox" data-check-option="'+key+'" '+(state.preferences[key]?'checked':'')+'>'+label+'</label>').join('');
}
function visibleBooks(books) {
  if (state.preferences.autoCheck) {
    return books.filter(b=>readable(fileChecks.get(b.id)))
      .sort((a,b)=>fileChecks.get(a.id).sequence-fileChecks.get(b.id).sequence);
  }
  const list = state.preferences.hideMissing ? books.filter(b=>!missing(b)) : books.slice();
  if (state.preferences.readableFirst) list.sort((a,b)=>Number(readable(fileChecks.get(b.id)))-Number(readable(fileChecks.get(a.id))));
  return list;
}
function checkStats(g) {
  const total = g.books.length;
  const done = g.books.filter(checked).length;
  const ready = g.books.filter(b=>readable(fileChecks.get(b.id))).length;
  const reviewing = g.books.filter(b=>fileChecks.get(b.id)?.confirm || fileChecks.get(b.id)?.reviewing).length;
  const failed = g.books.filter(b=>fileChecks.get(b.id)?.error).length;
  const running = done+failed<total && (g.limit>0 || g.books.some(b=>fileChecks.get(b.id)?.status==='pending'));
  const label = running ? '检测中 ' : done===total ? '检测完成 ' : '已检测 ';
  const text = label+done+'/'+total+' · 可读 '+ready+' 本'+(running && reviewing?' · 待复查 '+reviewing+' 本':'');
  return {done,total,ready,running,text,failed};
}
function checkReasons(books) {
  const counts = new Map();
  for (const book of books) {
    const task = fileChecks.get(book.id);
    if (readable(task) || !task || task.confirm || task.status==='pending') continue;
    const label = task.error ? '检测未完成' : checkLabels[task.status] || '暂时无法确认';
    counts.set(label,(counts.get(label)||0)+1);
  }
  return [...counts].map(([label,count])=>label+' '+count+' 本').join(' · ');
}
function checkPanel() {
  return '<div class="check-panel"><div class="check-options">'+checkOptions()+'</div>'+
    '<div class="check-progress"><span role="status" aria-live="polite"></span><button type="button" data-check-page></button></div>'+
    '<progress class="check-meter" aria-label="本页文件检测进度" value="0" max="1"></progress>'+
    '<div class="check-reasons" hidden></div></div>';
}
function refreshGroup() {
  const section = $('[data-group="libgen"]');
  const g = results?.groups.libgen;
  if (!g || g.pending || !g.books.length) return;
  const {done,total,ready,running,text,failed} = checkStats(g);
  const auto = state.preferences.autoCheck;
  if (done+failed===total) g.limit = 0;
  const tab = $('.source-tabs [data-source=libgen] span');
  if (tab) tab.textContent = auto ? (running ? done+'/'+total : '可读 '+ready) : total;
  if (!section || !$('.check-panel',section)) return;
  $('.section-meta',section).textContent = (auto?'仅显示可读图书':'本页 '+total+' 本')+' · 第 '+g.page+' / '+g.total+' 页';
  const list = visibleBooks(g.books);
  const preview = !auto && results.selected === 'all' && list.length > 4;
  const show = $('.show-source[data-source]',section);
  if (show) {
    show.hidden = !preview;
    show.textContent = '查看本页全部 '+list.length+' 本 →';
  }
  const pager = $('.pagination',section);
  if (pager) pager.hidden = preview;
  $('.check-progress span',section).textContent = text;
  const reasons = $('.check-reasons',section);
  reasons.textContent = checkReasons(g.books);
  reasons.hidden = !reasons.textContent;
  const meter = $('.check-meter',section);
  meter.max = total;
  meter.value = done;
  const more = $('[data-check-page]',section);
  more.hidden = running || (auto ? ready===total : done===total);
  more.textContent = auto ? '重试未通过的图书' : '检测本页';
  const area = $('.checked-books',section);
  const shown = preview ? list.slice(0,4) : list;
  const key = JSON.stringify([auto,running,failed,shown.map(b=>b.id)]);
  if (key === area.dataset.order) return;
  area.dataset.order = key;
  if (!shown.length) {
    area.innerHTML = !auto ? '<p class="source-note">本页文件均未找到。<button type="button" data-show-missing>显示失效资源</button></p>' :
      running ? '<p class="source-note"><span class="spinner"></span>正在读取文件开头，检测通过的图书会逐本显示。</p>' :
      failed ? '<p class="source-note">有 '+failed+' 本未能完成检测，请重试。未完成的图书不计入已检测数量。</p>' :
      '<p class="source-note">本页暂时没有通过检测的图书。可以重试，或换一页看看。</p>';
    return;
  }
  // Keep previously shown cards and their focus in place as new results arrive.
  let grid = $('.book-grid',area);
  if (!grid) {
    area.innerHTML = bookGrid(shown);
    styleCovers(area);
    return;
  }
  const existing = new Map([...grid.children].map(card=>[$('[data-file-id]',card).dataset.fileId,card]));
  for (const [index,book] of shown.entries()) {
    let card = existing.get(book.id);
    if (!card) {
      const template = document.createElement('template');
      template.innerHTML = bookGrid([book]);
      card = template.content.querySelector('.book-card');
      styleCovers(card);
    }
    if (grid.children[index]!==card) grid.insertBefore(card,grid.children[index] || null);
    existing.delete(book.id);
  }
  for (const card of existing.values()) card.remove();
}
function updateCheck(id) {
  refreshCheck(id);
  if (results?.groups.libgen.books.some(b=>b.id===id)) refreshGroup();
}
function stopBackground(group) {
  if (!group) return;
  clearTimeout(group.delay);
  group.delay = null;
  group.limit = 0;
  group.controller?.abort();
}
function runChecks() {
  const g = results?.groups.libgen;
  if (!g || g.pending || !g.limit || g.delay) return;
  const books = g.books.slice(0,g.limit);
  // Let every candidate have a first attempt before rechecking failures on other mirrors.
  while (activeChecks < 3) {
    const next = books.find(b=>!fileChecks.has(b.id)) || books.find(b=>fileChecks.get(b.id)?.confirm);
    if (!next) break;
    void checkFile(next.id, g);
  }
}
async function checkFile(id, group = null) {
  const prev = fileChecks.get(id);
  if (prev?.status === 'pending') return;
  const phase = !group ? 'manual' : prev?.confirm ? 'rest' : 'first';
  const mirror = phase === 'rest' ? prev.mirror : group?.mirror;
  const task = {status:'pending',mirror,reviewing:phase==='rest'};
  const signal = group?.controller?.signal;
  fileChecks.set(id,task);
  if (group) activeChecks++;
  updateCheck(id);
  try {
    const result = await api('libgen-check',{id,phase,mirror},{signal});
    Object.assign(task,result);
    if (phase === 'first' && result.more && ['missing','empty','mismatch','noLink','webpage'].includes(result.status)) {
      task.status = 'inconclusive';
      task.confirm = true;
    }
    if (phase === 'rest') {
      task.attempts = [...prev.attempts,...result.attempts];
      if (!readable(task) && task.status !== prev.attempts[0].reason) task.status = 'inconclusive';
    }
  } catch (e) {
    if (!signal?.aborted) { task.status='unknown'; task.error=e.message; }
  }
  finally {
    if (group) activeChecks--;
    if (signal?.aborted && fileChecks.get(id) === task) {
      fileChecks.delete(id);
      updateCheck(id);
    } else if (fileChecks.get(id) === task) {
      task.reviewing = false;
      if (readable(task)) task.sequence = ++checkSequence;
      task.time = new Date().toLocaleTimeString('zh-CN',{hour12:false});
      updateCheck(id);
      const ttl = task.status==='missing' ? 6*3600000 : readable(task) ? 3600000 : 300000;
      setTimeout(()=>{
        if (fileChecks.get(id) === task && !results?.groups.libgen.books.some(b=>b.id===id)) {
          fileChecks.delete(id);
          updateCheck(id);
        }
      },ttl);
    }
    runChecks();
  }
}
async function setCheckOption(option,value) {
  const previous = state.preferences[option];
  state.preferences[option] = value;
  function apply() {
    for (const input of document.querySelectorAll('[data-check-option]')) {
      input.checked = state.preferences[input.dataset.checkOption];
      input.closest('label').hidden = input.dataset.checkOption!=='autoCheck' && state.preferences.autoCheck;
    }
    const g = results?.groups.libgen;
    if (!g) return;
    if (option==='autoCheck' && !g.pending) {
      if (!state.preferences.autoCheck) stopBackground(g);
      g.controller = new AbortController();
      g.limit = state.preferences.autoCheck ? g.books.length : 0;
    }
    refreshGroup();
    runChecks();
  }
  apply();
  try { await api('libgen-display',{option,value}); }
  catch (e) {
    if (state.preferences[option] === value) { state.preferences[option] = previous; apply(); }
    toast('未能保存设置。'+e.message);
  }
}
function bookGrid(books) {
  return `<div class="book-grid ${state.list ? 'list' : ''}">${books.map((book, i) => `<article class="book-card"><button class="cover-button" data-book="${escape(book.id)}" aria-label="查看${escape(book.name)}详情"><span class="source-tag">${sourceName(book)}</span><span class="format-tag">${escape((book.extension || 'BOOK').toUpperCase())}</span>${cover(book)}</button><div class="book-info"><button class="book-title" data-book="${escape(book.id)}" title="${escape(book.name)}">${escape(book.name)}</button><p class="book-author" title="${escape(author(book))}">${escape(author(book))}</p><p class="book-meta">${escape([book.publisher, book.year || book.date].filter(Boolean).join(' · ') || '出版信息待补充')}</p>${bookScores(book)}${fileCheckHTML(book)}<div class="book-card-bottom"><span class="book-size">${escape(book.size || '查看详情')}</span><button class="send-button save-now" data-download="${escape(book.id)}" aria-label="从 ${sourceName(book)} 下载《${escape(book.name)}》">下载</button><button class="send-button" data-send="${escape(book.id)}">微信读书 ↗</button></div></div></article>`).join('')}</div>`;
}
const sourceNames = { zlib: 'Z-Library', libgen: 'LibGen', yandex: 'Yandex' };
const sourceName = book => book?.id?.startsWith('libgen:') ? 'LibGen' : 'Z-Library';
let results;
function setYandexMode(enabled) {
  state.yandexApi = enabled;
  const label = $('#yandex-mode');
  if (label) label.textContent = enabled ? 'Yandex · API' : 'Yandex · 内置浏览器';
}
function stopYandex() {
  const g = results?.groups.yandex;
  if (!g) return;
  stopBackground(g);
  Object.assign(g,{controller:null,pending:false,opening:false});
}
function yandexResults(group, preview) {
  const links = preview ? group.links.slice(0, 4) : group.links;
  const external = 'target="_blank" rel="noopener noreferrer"';
  const rows = links.map(link => `<article class="source-note">
    <a href="${escape(link.url)}" ${external}>${escape(link.name)} ↗</a>
    <small>${escape(link.host)}</small>
    ${link.snippet ? `<p>${escape(link.snippet)}</p>` : ''}
  </article>`).join('');
  const time = group.cachedAt && new Date(group.cachedAt).toLocaleTimeString('zh-CN',{hour12:false});
  return `<div class="yandex-results">
    <div class="pending-tools">
      <span class="status-pill">${group.api ? 'API' : '内置浏览器'}</span>
      ${time ? `<span class="yandex-cache">缓存于 ${escape(time)} · 30 分钟内有效</span>` : ''}
      <button class="button secondary small" data-reload-source="yandex">${links.length ? '刷新结果' : '重试'}</button>
      <button class="button secondary small" data-action="yandex-config">${group.api ? '管理 API' : '配置 API'}</button>
    </div>
    ${group.note ? `<div class="source-note">${escape(group.note)}
      ${group.api ? '' : `<button class="button small" data-action="yandex-open">${group.verification ? '打开内置浏览器验证' : '打开内置浏览器'}</button>`}
    </div>` : ''}
    ${rows}
    ${group.api ? '' : `<div class="pending-tools"><a href="${escape(group.url)}" target="_blank" rel="noopener noreferrer">在系统浏览器中查看 ↗</a></div>`}
  </div>`;
}
function drawGroups() {
  const node = $('#results');
  if (!results || !node) return;
  const { groups, selected } = results;
  state.books = Object.values(groups).flatMap(g => g.books);
  const tabs = [['all','全部来源'], ...Object.entries(sourceNames)].map(([key, label]) => {
    const group = groups[key];
    const stat = !group ? '' : group.pending ? '…' : group.error ? '!' : key === 'yandex' ? group.links.length || (group.verification ? '待验证' : '0') : group.books.length;
    return `<button data-source="${key}" aria-pressed="${selected === key}">${label}${group ? ` <span>${stat}</span>` : ''}</button>`;
  }).join('');
  node.innerHTML = `<div class="source-nav"><div class="source-tabs" aria-label="按来源查看">${tabs}</div>
    <div class="section-actions"><button class="mini-button ${!state.list?'active':''}" data-layout="grid" aria-label="网格视图">▦</button><button class="mini-button ${state.list?'active':''}" data-layout="list" aria-label="列表视图">☷</button></div></div>`;
  for (const [key,g] of Object.entries(groups)) {
    if (selected !== 'all' && key !== selected) continue;
    const count = key === 'yandex' ? g.links.length : g.books.length;
    const preview = selected === 'all' && count > 4;
    const section = document.createElement('section');
    section.className = 'source-result';
    section.dataset.group = key;
    const info = g.pending ? '搜索中' : g.error ? '暂不可用' : key === 'yandex' ? (count ? `${count} 条网页结果` : g.verification ? '等待验证' : '暂无结果') : `本页 ${count} 本 · 第 ${g.page} / ${g.total} 页`;
    let html = `<div class="section-bar"><h2>${sourceNames[key]}<span class="section-meta">${info}</span></h2>
      ${preview ? `<button class="show-source" data-source="${key}">查看本页全部 ${count} ${key==='yandex'?'条':'本'} →</button>` : ''}</div>`;
    if (g.pending && key === 'yandex') html += `<div class="source-note"><span class="spinner"></span>${g.opening ? '请在专用窗口完成验证，结果将自动显示。' : state.yandexApi ? '正在查询 Yandex API…' : '正在使用内置浏览器搜索，首次准备可能需要几分钟。'} ${g.opening ? '<button data-action="yandex-stop">停止等待</button>' : ''}</div>`;
    else if (g.pending) html += '<p class="source-note"><span class="spinner"></span>正在查询书目…</p>';
    else if (key === 'yandex' && !g.error) html += yandexResults(g, preview);
    else if (g.error) html += `<div class="source-note">${escape(g.error)} <button data-reload-source="${key}">重试</button>${key==='zlib'?' <button data-view="accounts">账号与连接</button>':key==='libgen'?' <button data-view="settings">管理镜像</button>':''}</div>`;
    else {
      if (key === 'libgen' && g.note) html += `<p class="source-hint">${escape(g.note)}${g.cached?' <button class="show-source" data-reload-source="libgen">刷新书目</button>':''}</p>`;
      html += key === 'libgen' && g.books.length ? checkPanel()+'<div class="checked-books"></div>' : g.books.length ? bookGrid(preview ? g.books.slice(0,4) : g.books) : '<p class="source-note">本页没有符合条件的图书，请尝试其他关键词、筛选条件或页码。</p>';
      if (g.total > 1 && (!preview || key==='libgen')) html += `<div class="pagination"><button class="button secondary small" data-source-page="${key}" data-target="${g.page-1}" ${g.page===1?'disabled':''}>← 上一页</button><span>${g.page} / ${g.total}</span><button class="button secondary small" data-source-page="${key}" data-target="${g.page+1}" ${g.page>=g.total?'disabled':''}>下一页 →</button></div>`;
    }
    section.innerHTML = html;
    node.append(section);
  }
  styleCovers(node);
  refreshGroup();
  runChecks();
}
async function fetchSource(search, key, page, refresh=false, opening=false) {
  const g = search.groups[key];
  if (!g || g.pending) return;
  if (key==='libgen' || key==='yandex') {
    stopBackground(g);
    g.controller = new AbortController();
  }
  Object.assign(g, {page, books:[], pending:true, error:''});
  const controller = g.controller;
  if (key === 'yandex') Object.assign(g,{links:[],opening,verification:false,cachedAt:null});
  drawGroups();
  const params = new URLSearchParams(search.params);
  params.set('source',key); params.set('page',page);
  if (refresh) params.set('refresh','1');
  try {
    const options = {signal:controller?.signal};
    if (key === 'yandex') options.headers = {'X-Zlib-Token':state.token};
    const data = opening ? await api('yandex-open?' + params,{},options) : await api('books?' + params,undefined,options);
    if (results !== search || search.request !== state.request || controller !== g.controller) return;
    if (key === 'yandex') {
      Object.assign(g, {links:data.links, url:data.url, api:data.api, note:data.note, verification:data.verification, cachedAt:data.cachedAt});
      setYandexMode(data.api);
      return;
    }
    g.books = data.books || data.items || [];
    g.total = Math.max(1, Number(data.total_pages) || 1);
    g.note = data.note;
    if (key === 'libgen') {
      g.mirror = data.mirror;
      g.cached = data.cached;
      if (refresh && state.preferences.autoCheck) for (const b of g.books) fileChecks.delete(b.id);
      g.limit = state.preferences.autoCheck ? g.books.length : 0;
      if (g.limit && g.books.length) {
        g.delay = setTimeout(()=>{ g.delay=null; runChecks(); },350);
      }
    }
  } catch (e) { if (controller === g.controller) g.error = e.message; }
  finally {
    if (controller !== g.controller) return;
    g.pending = false;
    if (results === search && state.request === search.request) drawGroups();
  }
}

function renderBooks(data) {
  state.books = data.books || data.items || [];
  state.totalPages = Math.max(1, data.total_pages || 1);
  const title = state.view === 'search' ? state.query ? `“${state.query}”的搜索结果` : '热门图书' : labels[state.view];
  const node = $('#results');
  if (!node) return;
  node.innerHTML = `<div class="section-bar"><h2>${escape(title)}<span class="section-meta">本页 ${state.books.length} 本${state.totalPages > 1 ? ` · 第 ${state.page} / ${state.totalPages} 页` : ''}</span></h2><div class="section-actions"><button class="mini-button ${!state.list ? 'active' : ''}" data-layout="grid" aria-label="网格视图">▦</button><button class="mini-button ${state.list ? 'active' : ''}" data-layout="list" aria-label="列表视图">☷</button></div></div>
  ${state.books.length ? bookGrid(state.books) : '<div class="empty-state"><div class="empty-icon">⌕</div><h3>这里还没有图书</h3><p>试试更简短的书名、作者，或调整格式和语言筛选。</p></div>'}
  ${state.totalPages > 1 ? `<div class="pagination"><button class="button secondary small" data-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''}>← 上一页</button><span>${state.page} / ${state.totalPages}</span><button class="button secondary small" data-page="${state.page + 1}" ${state.page >= state.totalPages ? 'disabled' : ''}>下一页 →</button></div>` : ''}
  ${state.view === 'favorites' ? '<p class="notice">这里显示你在 Z-Library 账号中收藏的图书。</p>' : ''}`;
  styleCovers(node);
}
function styleCovers(node) {
  // Warm paper backgrounds coordinate with the reading-room icon.
  const colors = ['#eee5da', '#e5dfd8', '#f1e5d4', '#eaded1', '#e6e0dc'];
  if (document.documentElement.dataset.theme !== 'dark') node.querySelectorAll('.cover-button').forEach((el, i) => el.style.setProperty('--cover-bg', colors[i % colors.length]));
  bindCovers(node);
}
async function loadBooks() {
  stopBackground(results?.groups.libgen);
  stopBackground(results?.groups.yandex);
  const request = ++state.request;
  const node = $('#results'); if (!node) return;
  node.innerHTML = loading();
  const params = new URLSearchParams({ view: state.view === 'search' && !state.query ? 'popular' : state.view, query: state.query, page: state.page, format: state.format, language: state.language, order: state.order, from: state.from, to: state.to, exact: state.exact });
  results = null;
  if (state.view === 'search' && state.query) {
    if (state.preferences.autoCheck) fileChecks.clear();
    const group = () => ({page:1, total:1, books:[], pending:false, error:''});
    const search = results = { params, request, selected:'all', groups:{zlib:group(), libgen:group(), yandex:{...group(),links:[]}} };
    await Promise.all(Object.keys(search.groups).map(key => fetchSource(search,key,1)));
    return;
  }
  if (state.view === 'search' && !state.query && !state.status?.profile) {
    node.innerHTML = '<div class="source-note">LibGen 和 Yandex 可直接搜索。登录后还可查看 Z-Library 的搜索结果。 <button data-view="accounts">账号与连接</button></div>';
    return;
  }
  try { const data = await api(`books?${params}`); if (request === state.request) renderBooks(data); }
  catch (e) { if (request === state.request && $('#results')) $('#results').innerHTML = errorHTML(e.message); }
}
function searchFromForm(form, { requireQuery = false } = {}) {
  if (!form.reportValidity()) return;
  const values = Object.fromEntries(new FormData(form));
  const query = String(values.query || '').trim();
  if (requireQuery && !query) { toast('请输入书名、作者或 ISBN'); return; }
  state.query = query;
  for (const key of ['format', 'language', 'order', 'from', 'to']) state[key] = values[key];
  state.exact = values.exact === 'on';
  state.page = 1;
  return loadBooks();
}
function refreshStatus() {
  if (statusPending) return statusPending;
  statusPending = fetchStatus().finally(() => { statusPending = null; });
  return statusPending;
}
async function fetchStatus() {
  try {
    state.status = await api('status');
    const profile = state.status.profile;
    $('#sidebar-name').innerHTML = `${escape(profile?.name || '我的阅读账号')}<small>${profile ? `今日剩余 ${profile.daily_remaining} 次下载` : '点击登录 Z-Library'}</small>`;
    $('#avatar').textContent = profile?.name?.slice(0, 1) || '读';
    $('#sidebar-weread').textContent = state.status.weread ? '已保存网页登录' : '首次传书时扫码';
    $('#connection-dot').classList.toggle('ok', !!state.status.weread);
  } catch (e) { $('#sidebar-weread').textContent = '连接检查失败'; }
}
function pendingTools(job) {
  const saved = job.savedCopy ? `<p>已保存 · ${escape(job.savedCopy)}</p>` : '';
  if (!job.pendingName || ['queued','running'].includes(job.status)) return saved;
  const op = (action,label) => `<button class="button secondary small" data-pending="${action}" data-task="${escape(job.id)}">${label}</button>`;
  return `${saved}<p>已保留副本 · ${escape(job.pendingName)}</p><div class="pending-tools">
    ${job.status==='done' ? '' : op('retry','重新上传')}
    ${op('save','保存到电脑')}
    <a href="https://weread.qq.com/web/upload" target="_blank" rel="noopener noreferrer">官网手动传书 ↗</a>
    ${op('clear','清理副本')}</div>`;
}
function renderTaskRows() {
  if (!state.jobs.length) return '<div class="empty-state"><div class="empty-icon">⇄</div><h3>还没有传送任务</h3><p>找到想读的图书，点击“导入微信读书”即可开始。</p><button class="button secondary" data-view="search">去找一本好书</button></div>';
  return state.jobs.map(job => `<div class="task-row"><span class="task-icon">${job.status === 'done' ? '✓' : job.status === 'failed' || job.status === 'interrupted' ? '!' : '⇄'}</span><div class="task-content"><h3>${escape(job.book.name)}</h3><p>${/^\d+:|^libgen:/.test(job.book.id) ? sourceName(job.book) + " · " : "本地文件 · "}${escape(actionName(job.action))}${job.mirror ? " · "+escape(job.mirror) : ""}${job.status === 'done' && job.cleaned && job.action !== 'download' ? ' · 临时文件已清理' : ''}${job.result?.already_existed ? ' · 书架中已有此书' : ''}</p><div class="task-status ${['failed', 'interrupted'].includes(job.status) ? 'failed' : ''}">${escape(job.error || job.stage)}${job.status === 'running' && job.progress ? ` · ${job.progress}%` : ''}</div>${pendingTools(job)}${job.cleanupError ? `<p>${escape(job.cleanupError)}</p>` : ''}${job.result?.path ? `<p>${escape(job.result.path)}</p>` : ''}${['running', 'queued'].includes(job.status) ? `<div class="progress"><span data-progress="${job.progress}"></span></div>` : ''}</div><time class="task-time">${date(job.createdAt)}</time></div>`).join('');
}
function transfersPage() {
  return `${heading('把好书，送到你的书架', '查看下载、上传与入架进度，也可以导入已有的本地图书。')}<section class="panel"><div class="panel-heading"><h2>导入本地图书</h2><span class="status-pill">官网确认后清理</span></div><p class="panel-note">微信读书将打开官方传书窗口，首次请扫码登录，传送中请保留窗口。导入失败可直接重试。原文件始终保留。</p><div class="upload-zone"><span class="import-mark">⇄</span><p id="upload-label">选择一本想读的电子书</p><input id="upload-file" type="file" accept=".epub,.pdf,.mobi,.azw3,.txt" hidden><button class="button" data-action="select-upload">选择文件，导入微信读书 ↗</button> <button class="button secondary" data-action="upload-kindle">发送本地文件到 Kindle</button><small>支持 EPUB、PDF、MOBI、AZW3、TXT · TXT ≤ 20 MB，其他格式 ≤ 300 MB</small></div></section><section class="panel"><div class="panel-heading"><h2>任务记录</h2><button class="button secondary small" data-action="refresh-jobs">刷新</button></div><div id="task-list">${renderTaskRows()}</div></section>`;
}
async function pollJobs() {
  if (jobsPolling) return;
  jobsPolling = true;
  try {
    state.jobs = await api('jobs');
    const active = state.jobs.filter(j => ['queued', 'running'].includes(j.status)).length;
    $('#task-count').hidden = !active; $('#task-count').textContent = active;
    if ($('#task-list')) {
      $('#task-list').innerHTML = renderTaskRows();
      $('#task-list').querySelectorAll('[data-progress]').forEach(el => el.style.width = `${Number(el.dataset.progress) || 0}%`);
    }
    if (previousActive > 0 && active === 0) {
      const latest = state.jobs[0];
      toast(latest.status === 'done' ? `${latest.book.name} · 传送完成` : '任务结束，请在任务记录中查看结果');
      refreshStatus();
    }
    previousActive = active;
  } catch { /* A stopped local service is reported on the next explicit action. */ }
  finally { jobsPolling = false; }
}
function accountPage() {
  const status = state.status || {};
  const profile = status.profile;
  const weread = status.weread;
  return `${heading('账号与连接', 'LibGen 可直接搜索，Z-Library 需要登录。导入本地文件到微信读书，只需用微信扫码。', '<button class="button secondary small" data-action="refresh-accounts">刷新状态</button>')}
  <div class="account-columns"><section class="panel"><div class="panel-heading"><h2>Z-Library</h2><span class="status-pill">${profile ? '已登录' : '待登录'}</span></div>${profile ? `<div class="account-name">${escape(profile.name || '我的账号')}</div><div class="account-meta">${escape(profile.email)}</div><div class="stat-strip"><div><strong>${profile.daily_remaining}</strong><small>今日剩余下载</small></div><div><strong>${profile.daily_allowed}</strong><small>每日额度</small></div><div><strong>${profile.premium ? '高级' : '标准'}</strong><small>账号类型</small></div></div><div class="account-footer"><button class="button secondary small" data-logout="zlib">退出此账号</button></div>` : `<p class="notice">${escape(/not logged in/i.test(status.profileError || "") ? "填写邮箱和密码即可登录。域名留空时使用 https://z-lib.gd。" : status.profileError || "登录后即可搜索并下载图书。")}</p><form id="login-form" class="settings-grid"><label class="field full">可用域名（选填）<input name="domain" type="url" placeholder="https://z-lib.gd"></label><label class="field full">邮箱<input name="email" type="email" autocomplete="username" required></label><label class="field full">密码<input name="password" type="password" autocomplete="current-password" required></label><button class="button" type="submit">登录 Z-Library</button></form>`}</section>
  <section class="panel"><div class="panel-heading"><h2>微信读书</h2><span class="status-pill">官方网页版</span></div><div class="account-name">${weread ? '已保存网页登录' : '连接你的书架'}</div><p class="notice">首次使用或登录过期时，请在弹出的官网窗口用微信扫码。传书前会自动检查登录状态。关闭窗口前请等待传送完成。</p><div class="account-footer"><button class="button small" data-action="qr-login">${weread ? '检查网页登录' : '扫码连接微信读书'}</button>${weread ? '<button class="button secondary small" data-logout="weread">清除网页登录</button>' : ''}</div></section></div>
  <section class="panel"><div class="panel-heading"><h2>网络连接检查</h2><button class="button secondary small" data-action="check-domains">检测可用域名</button></div><p class="panel-note">检查当前网络能访问的 Z-Library 域名，点击检测结果可填入登录或设置。</p><div id="domain-results"></div><p class="notice">${escape(status.version || '')}</p></section>`;
}
const settingFields = [
  ['网络与搜索', [['ZLIB_DOMAIN', 'Z-Library 域名', 'https://z-lib.gd'], ['ZLIB_PROXY', 'Z-Library 代理', '留空使用系统代理'], ['ZLIB_DOWNLOAD_RETRIES', '下载重试次数', '3'], ['ZLIB_SEARCH_EXTENSIONS', '默认搜索格式', 'epub,pdf']]],
  ['Kindle 投递', [['KINDLE_TO', 'Kindle 收件地址', 'name@kindle.com'], ['KINDLE_FROM', '发件邮箱', 'your@email.com'], ['KINDLE_SMTP_HOST', 'SMTP 服务器', 'smtp.gmail.com'], ['KINDLE_SMTP_PORT', 'SMTP 端口', '587'], ['KINDLE_SMTP_SECURITY', 'SMTP 安全方式', 'starttls'], ['ZLIB_SMTP_PWD', 'SMTP 授权码', '留空保留已有授权码']]],
];
const mirrorChecks = new Map();
let lgEntries = [], checkingAll = false;
function lgPanel() {
  return `<section class="panel lg-panel">
    <div class="panel-heading"><h2>LibGen 镜像入口</h2><button class="button secondary small" data-lg="check-all">检测全部</button></div>
    <p class="panel-note">搜索和下载先用首选入口，失败时按顺序尝试其他已启用的入口。检测只查询书目，文件能否下载取决于文件服务器。</p>
    <div class="check-options">${checkOptions()}</div>
    <p class="panel-note">开启后，程序检测整页图书，最多同时检测 3 本。每读到一本书的文件开头，就显示这本书。关闭后可查看原始书目并手动检测。</p>
    <div id="lg-list" aria-live="polite"></div>
    <form id="lg-form" class="mirror-row">
      <input name="site" required maxlength="265" placeholder="输入镜像域名或 https:// 地址" aria-label="LibGen 镜像地址" autocomplete="off" spellcheck="false">
      <button type="submit" class="button small">添加镜像</button>
    </form>
    <div class="lg-bottom"><span>更改自动保存。只添加你信任的镜像。</span><button data-lg="reset">恢复默认列表</button></div>
  </section>`;
}
function renderLG() {
  const list = $('#lg-list');
  if (!list) return;
  const first = lgEntries.find(m=>m.enabled);
  const testAll = $('[data-lg="check-all"]');
  testAll.disabled = checkingAll;
  testAll.textContent = checkingAll ? '检测中…' : '检测全部';
  list.innerHTML = (first ? '' : '<p class="notice">所有入口已停用，启用任一入口即可恢复 LibGen 搜索。</p>') + lgEntries.map(m=>{
    const host = new URL(m.site).hostname;
    const result = mirrorChecks.get(m.site);
    const status = !result ? '未检测' : result.pending ? '检测中…' : result.ok ? '书目可用 · '+result.ms+' 毫秒' : result.error;
    const tag = !m.enabled ? '已停用' : first===m ? '首选' : '备用';
    return `<div class="lg-entry" data-lg-site="${escape(m.site)}">
      <div class="lg-info"><strong>${escape(host)}</strong><span class="lg-tag ${first===m?'primary':''}">${tag}</span>
      <small class="${result?.ok?'lg-ok':result?.error?'lg-bad':''}">${escape(status)}</small></div>
      <div class="lg-actions">
        <button data-lg="test" ${result?.pending?'disabled':''}>检测</button>
        ${first!==m && m.enabled?'<button data-lg="prefer">设为首选</button>':''}
        <button data-lg="${m.enabled?'disable':'enable'}">${m.enabled?'停用':'启用'}</button>
        <button data-lg="remove" ${lgEntries.length===1?'disabled':''}>移除</button>
      </div></div>`;
  }).join('');
}
async function manageLG(action, site) {
  const data = await api('libgen-mirrors', action ? {action,site} : undefined);
  if (action) fileChecks.clear();
  lgEntries = data.mirrors;
  if (action==='remove') mirrorChecks.delete(site);
  if (action==='reset') mirrorChecks.clear();
  renderLG();
}
async function probeLG(site) {
  if (mirrorChecks.get(site)?.pending) return;
  const check = {pending:true};
  mirrorChecks.set(site,check);
  renderLG();
  let result;
  try { result = await api('libgen-mirrors',{action:'test',site}); }
  catch(e) { result = {error:e.message}; }
  if (mirrorChecks.get(site)===check) mirrorChecks.set(site,result);
  renderLG();
}
async function handleLG(button) {
  const action=button.dataset.lg, site=button.closest('[data-lg-site]')?.dataset.lgSite;
  if (action==='test') return probeLG(site);
  if (action==='check-all') {
    checkingAll=true;
    const todo=lgEntries.map(m=>m.site);
    try {
      await Promise.all(Array.from({length:3},async ()=>{
        while(todo.length) {
          const next=todo.shift();
          if(lgEntries.some(m=>m.site===next)) await probeLG(next);
        }
      }));
    } finally { checkingAll=false; renderLG(); }
    return;
  }
  if (action==='reset' && !confirm('恢复五个默认入口？这会移除自定义入口并重置首选。')) return;
  if (action==='remove' && !confirm('移除 LibGen 镜像 '+site+'？')) return;
  button.disabled=true;
  try { await manageLG(action,site); toast('镜像设置已保存'); }
  catch(e) { toast(e.message); }
  finally { button.disabled=false; }
}
async function settingsPage(request) {
  main.innerHTML = `${heading('按你的习惯，安排阅读', '管理 LibGen 镜像、网络、搜索和投递。')}<div class="loading"><span class="spinner"></span>读取设置…</div>`;
  try {
    const data = await api('settings'); if (state.request !== request) return;
    const values = Object.fromEntries(data.rows.map(row => [row.key, row.saved || (row.source === 'Default' ? '' : row.value)]));
    main.innerHTML = `${heading('按你的习惯，安排阅读', '设置保存在当前 Windows 用户目录。更改镜像后，下次搜索和下载就会使用新设置。')}${lgPanel()}<form id="settings-form">${settingFields.map(([title, fields]) => `<section class="panel"><div class="panel-heading"><h2>${title}</h2></div><div class="settings-grid">${fields.map(([key, label, placeholder]) => `<label class="field">${label}${key === 'KINDLE_SMTP_SECURITY' ? `<select name="${key}"><option value="starttls" ${values[key] !== 'tls' ? 'selected' : ''}>STARTTLS</option><option value="tls" ${values[key] === 'tls' ? 'selected' : ''}>TLS</option></select>` : `<input name="${key}" ${key === 'ZLIB_SMTP_PWD' ? 'type="password" autocomplete="new-password"' : ''} placeholder="${placeholder}" value="${escape(values[key] || '')}">`}</label>`).join('')}</div>${title.includes('Kindle') ? '<p class="panel-note">请在亚马逊账号中将发件邮箱加入 Kindle 认可的个人文档邮箱列表。</p>' : '<p class="panel-note">微信读书传书窗口使用系统浏览器的网络设置。</p>'}</section>`).join('')}<section class="panel"><div class="panel-heading"><h2>界面偏好</h2></div><div class="settings-grid"><label class="field">外观主题<select name="ui-theme"><option value="light" ${state.preferences.theme !== 'dark' ? 'selected' : ''}>晨光 · 浅色</option><option value="dark" ${state.preferences.theme === 'dark' ? 'selected' : ''}>夜读 · 深色</option></select></label><div class="field">文件处理<p class="panel-note">微信读书确认导入后清理副本。上传失败时，副本会保留在传送任务中，方便重试或保存。</p></div></div><div class="form-actions"><button class="button" type="submit">保存设置</button><span id="settings-result" class="notice"></span></div></section></form><section class="panel"><div class="panel-heading"><h2>Z-Library 信任镜像</h2></div><p class="panel-note">添加你认可的 Z-Library 镜像域名，此后可将其设为登录域名。</p><form id="mirror-form" class="mirror-row"><input name="domain" type="url" required placeholder="https://你的镜像域名" aria-label="镜像域名"><button class="button secondary small">添加并信任</button></form><div id="mirror-list"></div></section>`;
    manageLG().catch(e=>toast(e.message));
    loadMirrors();
  } catch (e) { if (state.request === request) main.innerHTML += errorHTML(e.message); }
}
async function loadMirrors() {
  try {
    const result = await api('mirrors');
    const mirrors = Array.isArray(result) ? result : result.mirrors || result.domains || [];
    if ($('#mirror-list')) $('#mirror-list').innerHTML = mirrors.map(m => { const domain = typeof m === 'string' ? m : m.domain; return `<div class="mirror-row"><span>${escape(domain)}</span><button class="button secondary small remove-mirror" data-remove-mirror="${escape(domain)}">移除</button></div>`; }).join('');
  } catch (e) { toast(e.message); }
}
function plainDescription(html) {
  return new DOMParser().parseFromString(String(html || ''), 'text/html').body.textContent.trim();
}
async function openBook(id) {
  const book = state.books.find(b => b.id === id);
  if (!book) return;
  const dialog = $('#book-dialog');
  $('#book-detail').innerHTML = '<div class="loading"><span class="spinner"></span>读取图书详情…</div>';
  dialog.showModal();
  let detail = book;
  let detailError = '';
  try { detail = { ...book, ...await api(`book?id=${encodeURIComponent(id)}`) }; }
  catch (e) { detailError = e.message; }
  if (!dialog.open) return;
  $('#book-detail').innerHTML = `<div class="detail-top"><div class="detail-cover">${cover(book, true)}</div><div class="detail-heading"><span class="eyebrow">${sourceName(book)} · 图书详情</span><h2 id="detail-title">${escape(detail.name)}</h2><p>${escape(author(detail))}</p><p>${escape([detail.publisher, detail.year].filter(Boolean).join(' · '))}</p><div class="detail-tags">${[detail.extension?.toUpperCase(), detail.language, detail.size].filter(Boolean).map(v => `<span>${escape(v)}</span>`).join('')}</div>${detail.isbn ? `<p>ISBN ${escape(detail.isbn)}</p>` : ''}${bookScores(detail)}</div></div>${fileCheckHTML(book,true)}<div class="synopsis">${escape(plainDescription(detail.description) || '暂无内容简介')}${detailError ? `\n\n详细信息读取失败 · ${escape(detailError)}` : ''}</div><div class="detail-actions"><button class="button" data-send="${escape(id)}">导入微信读书 ↗</button><button class="button secondary" data-kindle="${escape(id)}">发送到 Kindle</button><button class="button secondary" data-download="${escape(id)}">从 ${sourceName(book)} 下载</button>${state.view === 'history' ? `<button class="button danger" data-delete-history="${escape(id)}">删除历史记录</button>` : ''}</div><p class="notice">首次传书请在弹出的微信读书官网窗口扫码。确认导入后自动清理副本。</p>`;
  bindCovers($('#book-detail'));
}
async function sendBook(id, action = 'weread') {
  const book = state.books.find(b => b.id === id);
  if (action === 'download' && !confirm(`从 ${sourceName(book)} 下载《${book?.name || '此书'}》到电脑的“下载”文件夹？`)) return;
  if (action === 'kindle' && !confirm(`将《${book?.name || '此书'}》发送至设置中的 Kindle 邮箱？`)) return;
  try {
    const job = await api('jobs', { id, action });
    if ($('#book-dialog').open) $('#book-dialog').close();
    toast(job.status === 'queued' ? '已加入传送队列' : '这本书正在传送中');
    await navigate('transfers');
  } catch (e) { toast(e.message); }
}
async function startQR() {
  const dialog = $('#qr-dialog');
  if (!dialog.open) dialog.showModal();
  $('#qr-status').textContent = '正在打开专用传书窗口…';
  try {
    await api('qr', { refresh: true });
    clearTimeout(qrTimer);
    const poll = async () => {
      if (!dialog.open) return;
      try {
        const login = await api('qr');
        $('#qr-status').textContent = login.message || '正在等待扫码';
        if (login.status === 'done') { await refreshStatus(); toast('微信读书已连接'); dialog.close(); if (state.view === 'accounts') navigate('accounts'); return; }
        if (login.status === 'failed') return;
        qrTimer = setTimeout(poll, 1200);
      } catch (e) { $('#qr-status').textContent = e.message; }
    };
    poll();
  } catch (e) { $('#qr-status').textContent = e.message; }
}
async function navigate(view, { preservePage = false } = {}) {
  if (!labels[view]) view = 'search';
  stopBackground(results?.groups.libgen);
  stopBackground(results?.groups.yandex);
  results = null;
  state.view = view; if (!preservePage) state.page = 1;
  const request = ++state.request;
  document.querySelectorAll('[data-view].nav-item').forEach(el => { el.classList.toggle('active', el.dataset.view === view); el.setAttribute('aria-current', el.dataset.view === view ? 'page' : 'false'); });
  $('#breadcrumb').textContent = `我的图书馆 / ${labels[view]}`;
  history.replaceState(null, '', `#${view}`);
  if (view === 'search') { main.innerHTML = searchPage(); await loadBooks(); }
  else if (['popular', 'recommended', 'favorites', 'history'].includes(view)) {
    const subtitles = { popular: '看看大家都在读什么，发现下一本心头好。', recommended: '来自 Z-Library 的个性化阅读推荐。', favorites: '那些被你留在收藏里的好书。', history: '回看下载过的图书，随时再次传送到书架。' };
    main.innerHTML = `${heading(labels[view], subtitles[view], quota())}<div id="results">${loading()}</div>`; await loadBooks();
  } else if (view === 'transfers') { main.innerHTML = transfersPage(); await pollJobs(); }
  else if (view === 'accounts') { if (!state.status) { main.innerHTML = heading('账号与连接', '正在检查本机登录状态…') + '<div class="loading"><span class="spinner"></span>检查账号连接…</div>'; await refreshStatus(); } if (state.view === view) main.innerHTML = accountPage(); }
  else if (view === 'settings') await settingsPage(request);
}

document.addEventListener('click', async event => {
  if (!event.target.closest('.filter-control')) closeFilterMenus();
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.filterToggle) {
    const expanded = button.getAttribute('aria-expanded') === 'true';
    closeFilterMenus();
    if (!expanded) {
      button.setAttribute('aria-expanded', 'true');
      const menu = document.getElementById(button.getAttribute('aria-controls'));
      menu.hidden = false;
      menu.querySelector('[aria-selected="true"]').focus();
    }
    return;
  }
  if (button.dataset.filterName) {
    const control = button.closest('.filter-control');
    const trigger = control.querySelector('.filter-trigger');
    const changed = control.querySelector('input').value !== button.dataset.filterValue;
    control.querySelector('input').value = button.dataset.filterValue;
    control.querySelector('.filter-value').textContent = button.querySelector('span').textContent;
    trigger.setAttribute('aria-label', `${control.querySelector('.filter-caption').textContent}，${button.querySelector('span').textContent}`);
    control.querySelectorAll('[role="option"]').forEach(option => option.setAttribute('aria-selected', String(option === button)));
    closeFilterMenus();
    trigger.focus();
    if (changed) return searchFromForm(button.closest('form'));
    return;
  }
  if (button.dataset.view) return navigate(button.dataset.view);
  if (results && button.dataset.source) {
    results.selected = button.dataset.source; drawGroups();
    $('#results').scrollIntoView({block:'start'}); return;
  }
  if (results && button.dataset.reloadSource) {
    const key = button.dataset.reloadSource;
    return fetchSource(results,key,results.groups[key].page,true);
  }
  if (results && button.dataset.sourcePage) {
    const key = button.dataset.sourcePage;
    const request = fetchSource(results,key,Number(button.dataset.target));
    $('#results').scrollIntoView({block:'start'}); return request;
  }
  if (button.dataset.query) { state.query = button.dataset.query; return navigate('search'); }
  if (button.dataset.book) return openBook(button.dataset.book);
  if (button.dataset.send) return sendBook(button.dataset.send);
  if (button.dataset.kindle) return sendBook(button.dataset.kindle, 'kindle');
  if (button.hasAttribute('data-show-missing')) return setCheckOption('hideMissing',false);
  if (button.hasAttribute('data-check-page') && results) {
    const g = results.groups.libgen;
    for (const b of g.books) {
      const task = fileChecks.get(b.id);
      if (task?.error || (state.preferences.autoCheck && !readable(task))) fileChecks.delete(b.id);
    }
    g.limit = g.books.length;
    refreshGroup();
    runChecks();
    return;
  }
  if (button.dataset.checkFile) return checkFile(button.dataset.checkFile);
  if (button.dataset.download) return sendBook(button.dataset.download, 'download');
  if (button.dataset.page) { state.page = Number(button.dataset.page); await navigate(state.view, { preservePage: true }); window.scrollTo({ top: 0 }); return; }
  if (button.dataset.layout) { state.list = button.dataset.layout === 'list'; if (results) drawGroups(); else renderBooks({ books: state.books, total_pages: state.totalPages }); return; }
  if (button.classList.contains('dialog-close')) return button.closest('dialog').close();
  if (button.id === 'more-filters') { const hidden = !$('#advanced-filters').hidden; $('#advanced-filters').hidden = hidden; button.setAttribute('aria-expanded', String(!hidden)); return; }
  if (button.id === 'theme-toggle') {
    const theme = state.preferences.theme === 'dark' ? 'light' : 'dark';
    try { await api('settings', { preferences: { ...state.preferences, theme } }); state.preferences.theme = theme; document.documentElement.dataset.theme = theme; await navigate(state.view, { preservePage: true }); } catch (e) { toast(e.message); }
    return;
  }
  if (button.dataset.pending) {
    const op = button.dataset.pending;
    if (op==='clear' && !confirm('清理超级喵邮局保留的待传副本？已保存到电脑的文件不受影响。')) return;
    if (op==='retry' && !confirm('请先检查微信读书书架。确认仍未入架后，使用保留的文件重新上传？')) return;
    button.disabled = true;
    try {
      await api('pending',{op,id:button.dataset.task});
      toast({save:'已保存到下载文件夹',retry:'已加入传送队列',clear:'已清理副本'}[op]);
      await pollJobs();
    } catch(e) { toast(e.message); button.disabled=false; }
    return;
  }
  if (button.id === 'qr-refresh') return startQR();
  if (button.dataset.logout) {
    if (!confirm('退出此账号？后续传送需要重新登录。')) return;
    try { await api('logout', { account: button.dataset.logout }); await refreshStatus(); navigate('accounts'); } catch (e) { toast(e.message); }
    return;
  }
  if (button.dataset.deleteHistory) {
    if (!confirm('从 Z-Library 下载历史中移除此条记录？')) return;
    try { await api('history-delete', { id: button.dataset.deleteHistory }); $('#book-dialog').close(); await loadBooks(); } catch (e) { toast(e.message); }
    return;
  }
  if (button.dataset.lg) return handleLG(button);
  if (button.dataset.removeMirror) {
    if (!confirm(`停止信任镜像 ${button.dataset.removeMirror}？`)) return;
    try { await api('mirror', { action: 'remove', domain: button.dataset.removeMirror }); await loadMirrors(); } catch (e) { toast(e.message); }
    return;
  }
  if (button.dataset.domain) { const input = $('input[name=domain]') || $('input[name=ZLIB_DOMAIN]'); if (input) input.value = button.dataset.domain; toast('已填入域名'); return; }
  const action = button.dataset.action;
  if (action === 'retry') return navigate(state.view, { preservePage: true });
  if (action === 'refresh-jobs') return pollJobs();
  if (action === 'refresh-accounts') { button.disabled = true; await refreshStatus(); return navigate('accounts'); }
  if (action === 'qr-login') return startQR();
  if (action === 'yandex-open' && results) return fetchSource(results,'yandex',1,true,true);
  if (action === 'yandex-stop' && results) {
    stopYandex();
    Object.assign(results.groups.yandex,{verification:false,note:'已停止等待，可重新搜索。'});
    return drawGroups();
  }
  if (action === 'yandex-config') {
    const dialog = $('#yandex-dialog');
    dialog.querySelector('form').reset();
    $('#yandex-clear').hidden = !state.yandexApi;
    $('#yandex-form button[type=submit]').textContent = results ? '启用并搜索' : '启用 API';
    dialog.showModal();
    return;
  }
  if (action === 'select-upload' || action === 'upload-kindle') { $('#upload-file').dataset.target = action === 'upload-kindle' ? 'kindle' : 'weread'; $('#upload-file').click(); return; }
  if (action === 'check-domains') {
    button.disabled = true; $('#domain-results').innerHTML = '<p class="notice"><span class="spinner"></span>正在检查可用域名…</p>';
    try { const domains = await api('domains'); if ($('#domain-results')) $('#domain-results').innerHTML = `<div class="domains">${domains.length ? domains.map(d => `<button class="domain-chip" data-domain="${escape(d.domain)}">● ${escape(d.domain)}</button>`).join('') : '<p class="notice">当前网络下未找到可用域名，请检查代理设置。</p>'}</div>`; }
    catch (e) { if ($('#domain-results')) $('#domain-results').innerHTML = errorHTML(e.message); }
    finally { button.disabled = false; }
  }
});
document.addEventListener('submit', async event => {
  const form = event.target; event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  if (form.id === 'search-form') {
    return searchFromForm(form, { requireQuery: true });
  }
  const submit = event.submitter || $('button[type=submit]', form) || $('button', form);
  submit.disabled = true;
  try {
    if (form.id === 'yandex-form') {
      const mode = await api('yandex-config', event.submitter?.id === 'yandex-clear' ? {clear:true} : values);
      form.reset();
      $('#yandex-dialog').close();
      setYandexMode(mode.enabled);
      stopYandex();
      if (results) await fetchSource(results, 'yandex', 1);
      return;
    }
    if (form.id === 'login-form') {
      await api('login', values); form.elements.password.value = ''; await refreshStatus(); navigate('accounts'); toast('Z-Library 登录成功');
    }
    if (form.id === 'settings-form') {
      const theme = values['ui-theme']; delete values['ui-theme'];
      if (!values.ZLIB_SMTP_PWD) delete values.ZLIB_SMTP_PWD;
      // Send only changed settings so masked proxy credentials stay intact.
      const original = await api('settings');
      for (const row of original.rows) {
        const before = row.saved || (row.source === 'Default' ? '' : row.value);
        if (values[row.key] === before) delete values[row.key];
      }
      await api('settings', { values, preferences: { ...state.preferences, theme } });
      state.preferences.theme = theme; document.documentElement.dataset.theme = theme;
      form.elements.ZLIB_SMTP_PWD.value = ''; toast('设置已保存');
    }
    if (form.id === 'lg-form') {
      await manageLG('add',values.site);
      form.reset(); toast('LibGen 镜像已添加');
      void probeLG(lgEntries.at(-1).site);
    }
    if (form.id === 'mirror-form') {
      if (!confirm(`信任 ${values.domain}？该域名将可用于你的 Z-Library 登录。`)) return;
      await api('mirror', { action: 'add', domain: values.domain }); form.reset(); await loadMirrors(); toast('镜像已添加');
    }
  } catch (e) { toast(e.message); }
  finally { submit.disabled = false; }
});
document.addEventListener('input', event => {
  const field = event.target;
  if (field.matches('#login-form input[name="domain"]') && !field.value.trim()) field.value = '';
});
document.addEventListener('change', async event => {
  if (event.target.dataset.checkOption) return setCheckOption(event.target.dataset.checkOption,event.target.checked);
  if (event.target.closest('#advanced-filters')) return searchFromForm(event.target.closest('form'));
  if (event.target.id !== 'upload-file') return;
  const file = event.target.files[0]; if (!file) return;
  const target = event.target.dataset.target || 'weread';
  if (target === 'kindle' && !confirm(`将 ${file.name} 发送至设置中的 Kindle 邮箱？`)) return;
  const max = /\.txt$/i.test(file.name) ? 20 * 1024 ** 2 : 300 * 1024 ** 2;
  if (file.size > max) { toast('文件超过格式对应的大小限制'); return; }
  $('#upload-label').textContent = '正在传入本机服务…';
  try {
    await api(`upload?target=${target}`, undefined, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Zlib-Token': state.token, 'X-File-Name': encodeURIComponent(file.name) }, body: file });
    toast('文件已加入传送队列'); await pollJobs();
  } catch (e) { toast(e.message); }
  finally { if ($('#upload-label')) $('#upload-label').textContent = '选择一本想读的电子书'; event.target.value = ''; }
});
document.addEventListener('keydown', event => {
  const filter = event.target.closest('.filter-control');
  if (filter) {
    const trigger = filter.querySelector('.filter-trigger');
    const menu = filter.querySelector('.filter-options');
    const options = [...menu.querySelectorAll('[role="option"]')];
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const wasClosed = menu.hidden;
      closeFilterMenus();
      trigger.setAttribute('aria-expanded', 'true');
      menu.hidden = false;
      let index = options.indexOf(document.activeElement);
      if (wasClosed) index = options.findIndex(option => option.getAttribute('aria-selected') === 'true');
      else if (event.key === 'ArrowDown') index = (index + 1) % options.length;
      else if (event.key === 'ArrowUp') index = (index - 1 + options.length) % options.length;
      if (event.key === 'Home') index = 0;
      if (event.key === 'End') index = options.length - 1;
      options[Math.max(0, index)].focus();
    }
    if (event.key === 'Escape') { event.preventDefault(); closeFilterMenus(); trigger.focus(); }
    if (event.key === 'Tab') { trigger.focus(); closeFilterMenus(); }
  }
  if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && !document.querySelector('dialog[open]')) { event.preventDefault(); if (state.view !== 'search') navigate('search').then(() => $('#search-query')?.focus()); else $('#search-query')?.focus(); }
});
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', event => {
  if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); }
});
window.addEventListener('hashchange', () => navigate(location.hash.slice(1)));
let jobsTimer;
$('#exit-app').addEventListener('click', async () => {
  if (!confirm('退出超级喵邮局并停止本机服务？')) return;
  try {
    await api('exit', {});
    clearInterval(jobsTimer); clearTimeout(qrTimer);
    document.body.innerHTML = '<main class="empty-state"><h3>超级喵邮局已退出</h3><p>可以关闭此页。下次双击超级喵邮局程序即可打开。</p></main>';
  } catch (error) { toast(error.message); }
});
try {
  const bootstrap = await api('bootstrap'); state.token = bootstrap.token; state.yandexApi = !!bootstrap.yandexApi; state.preferences = bootstrap.preferences;
  state.format = '__default'; document.documentElement.dataset.theme = state.preferences.theme;
  const statusRequest = refreshStatus(); await pollJobs();
  await navigate(location.hash.slice(1) || (bootstrap.hasSession ? 'search' : 'accounts'));
  await statusRequest;
  if (state.view === 'accounts') main.innerHTML = accountPage();
  if (state.view === 'search' && !$('.quota')) $('.page-heading').insertAdjacentHTML('beforeend', quota());
  jobsTimer = setInterval(pollJobs, 2200);
} catch (e) { main.innerHTML = errorHTML(e.message); }

