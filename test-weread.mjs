// Isolated test server and browser. All requests to the simulated site are intercepted.
import {chromium} from './app/node_modules/playwright-core/index.mjs';
import {WeReadWeb,preparePage,submitBook} from './app/weread-web.mjs';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url));
const title='超级喵邮局传书测试·清晨的邮局', name=title+'.epub';
const sample=path.join(here,'vendor',name);
const launch=()=>chromium.launch({channel:'chrome',chromiumSandbox:true,headless:true});
async function fake(browser,mode){
  const context=await browser.newContext({serviceWorkers:'block'});
  const page=await context.newPage();
  let logged=false;
  await page.context().route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!=='https://weread.qq.com')return route.abort();
    const html=body=>route.fulfill({contentType:'text/html; charset=utf-8',body});
    if(url.pathname==='/web/shelf')return html('<div>'+title+'</div>');
    if(url.pathname!=='/web/upload')return route.abort();
    if(!logged){
      logged=true;
      return html('<button onclick="location.reload()">传书到手机</button><span>登录</span>');
    }
    const outcome={reject:'导入失败',success:'导入完成',unconfirmed:'上传成功',existing:'已在书架',closed:'正在解析'}[mode];
    return html('<label class="bookUpload_fileSelectPanel">选择文件<input style="display:none" type="file" class="bookUpload_fileSelectPanel_file"></label><div id="result"></div><script>document.querySelector("input").onchange=e=>{document.getElementById("result").textContent=e.target.files[0].name==="'+name+'" ? "'+outcome+'" : "文件损坏"}</script>');
  });
  await preparePage(page,()=>{},7000);
  return page;
}
if(process.argv.includes('--child')){
  const browser=await launch();
  WeReadWeb.prototype.open=async function(){
    const page=await fake(browser,process.env.TEST_MODE);
    this.context=page.context();
    return page;
  };
  await import('./app/server.mjs');
} else {
  const browser=await launch();
  const tmp=await fs.mkdtemp(path.join(here,'vendor','web-test-'));
  let child,url,key;
  const api=async (endpoint,data,file)=>{
    const r=await fetch(url+'/api/'+endpoint,data?{method:'POST',headers:{'x-zlib-token':key,'x-file-name':encodeURIComponent(name)},body:file||JSON.stringify(data)}:{});
    const res=await r.json();
    assert.ok(r.ok,res.error);
    return res;
  };
  async function start(mode){
    child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--child'],{env:{...process.env,
      ZLIB_UI_BINARY:path.join(here,'vendor/x64/zlib-portable.exe'),ZLIB_UI_STATE_DIR:tmp,MEOW_DOWNLOADS:path.join(tmp,'saved'),TEST_MODE:mode,
      ZLIB_UI_CONFIG_DIR:tmp},stdio:['ignore','pipe','inherit']});
    const [message]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>['exit'])]);
    url=String(message).match(/http:\/\/127.0.0.1:\d+/)?.[0];
    assert.ok(url);
    key=(await api('bootstrap')).token;
  }
  async function stop(){
    const exited=once(child,'exit');
    await api('exit',{});
    await exited;
  }
  async function wait(status){
    for(let i=0;i<80;i++){
      const job=(await api('jobs'))[0];
      if(job?.status===status)return job;
      await sleep(200);
    }
    throw Error(JSON.stringify(await api('jobs')));
  }
  try{
    const file=await fs.readFile(sample);
    for (const mode of ['unconfirmed','existing','closed']){
      const page=await fake(browser,mode);
      if(mode==='closed')setTimeout(()=>page.close().catch(()=>{}),250);
      const task=submitBook(page,sample,()=>{},1250);
      if(mode==='existing') assert.equal((await task).already_existed,true);
      else await assert.rejects(task,mode==='closed'?/关闭|closed/i:/超时/);
      await page.context().close();
      console.log('PASS',mode);
    }
    await start('reject');
    const ui=await browser.newPage();
    ui.setDefaultTimeout(12000);
    await ui.goto(url+'/#transfers');
    await ui.locator('button[data-view=transfers]').first().click();
    await ui.locator('#upload-file').setInputFiles(sample);
    const failed=await wait('failed');
    assert.match(failed.error,/导入失败/);
    assert.equal(failed.pendingName,name);
    await ui.locator('[data-pending=save]').click();
    await ui.getByText(/已保存 ·/).first().waitFor();
    assert.deepEqual(await fs.readFile(path.join(tmp,'saved',name)),file);
    await ui.close();
    await stop();
    console.log('PASS real local UI, failed transfer and saved copy');
    await start('success');
    await api('pending',{id:failed.id,op:'retry'});
    const done=await wait('done');
    assert.equal(done.result.shelfConfirmed,true);
    assert.ok(!done.pendingName && done.cleaned);
    assert.deepEqual(await fs.readdir(path.join(tmp,'pending-weread')),[]);
    assert.deepEqual(await fs.readFile(sample),file);
    console.log('PASS restart, retry, shelf check, cleanup, source preserved');
    await stop();
  }finally{
    if(child && child.exitCode===null)child.kill();
    await browser.close();
    await fs.rm(tmp,{recursive:true,force:true});
  }
}
