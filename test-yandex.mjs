import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import path from 'node:path';
import {launchBrowser} from './app/browser.mjs';
import {YandexSearch,YandexBrowser} from './app/yandex.mjs';

const signal = new AbortController().signal;
const params = new URLSearchParams();
const query = '战争与和平';
const temp = await mkdtemp(path.resolve('vendor','yandex-test-'));
const launches = [];
let hits = 0;
async function fixture(dir,report,options) {
  launches.push(options.headless);
  // The optional window test exercises the real switch from background to foreground.
  const context = await launchBrowser(dir,report,process.argv.includes("--window") ? options : {headless:true});
  await context.route('**/*', async route=>{
    const url = new URL(route.request().url());
    if (url.origin !== 'https://yandex.com' || url.pathname !== '/search/') return route.abort();
    hits++;
    const verified = (await context.cookies(url.href)).some(c=>c.name==='test-state');
    const body = verified ?
      '<li class="serp-item"><h2><a href="https://books.example/test">示例图书</a></h2><div class="OrganicTextContentSpan">摘要</div></li>' :
      '<div class="CheckboxCaptcha">模拟验证</div>';
    return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body});
  });
  return context;
}
const browser = new YandexBrowser(temp,fixture);
let apiCalls = 0;
const service = new YandexSearch(temp,browser,async (text,credentials,signal)=>{
  apiCalls++;
  await sleep(40,undefined,{signal});
  if (credentials.key === 'denied') return {note:'API denied'};
  return {links:[{name:text,host:'api.example',url:'https://api.example/'}]};
});
const search = (q=query,p=params,token=signal)=>service.search(q,p,token);
try {
  assert.equal((await search()).verification,true);
  assert.equal((await search()).verification,true);
  assert.equal(hits,2);
  const open = service.search(query,params,signal,true);
  for (let n=0;n<100 && hits<3;n++) await sleep(100);
  assert.deepEqual(launches,[true,false]);
  await browser.page.locator('.CheckboxCaptcha').waitFor({timeout:3000});
  // Simulate the website updating its own persistent state after manual confirmation.
  await browser.context.addCookies([{name:'test-state',url:'https://yandex.com',value:'1',expires:Date.now()/1000+3600}]);
  await browser.page.reload();
  const completed = await open;
  assert.equal(completed.links[0].name,'示例图书');
  assert.ok((await search()).cachedAt);
  assert.equal(hits,4);
  await browser.close();
  assert.equal((await search(query,new URLSearchParams('format=epub'))).links[0].snippet,'摘要');
  assert.equal(hits,5);
  assert.deepEqual(launches,[true,false,true]);
  console.log('PASS Chromium profile restart, verification continuation, query variants and cache');
  await browser.close();
  service.configure({key:'denied'});
  for(let n=0;n<2;n++) assert.equal((await search()).note,'API denied');
  assert.equal(apiCalls,2);
  assert.equal(launches.length,3);
  service.configure({key:'ok'});
  const [first,second] = await Promise.all([search(),search()]);
  assert.equal(first.api,true);
  assert.equal(second.links[0].host,'api.example');
  assert.equal(apiCalls,3);
  assert.ok((await search()).cachedAt);
  await search(query,new URLSearchParams('refresh=1'));
  assert.equal(apiCalls,4);
  for (const item of service.cache.values()) item.time -= 31*60000;
  assert.ok(!(await search()).cachedAt);
  assert.equal(apiCalls,5);
  const controller = new AbortController();
  const interrupted = search('切换',params,controller.signal);
  service.configure(null);
  await assert.rejects(interrupted,{name:'AbortError'});
  assert.equal(service.cache.size,0);
  console.log('PASS API only on error, deduplication, forced refresh, expiry, config invalidation');
} finally {
  await service.close();
  await rm(temp,{recursive:true,force:true,maxRetries:5});
}
