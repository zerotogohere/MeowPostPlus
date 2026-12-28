"""Browser checks on the packaged app. Fixtures use fake CLI and network responses only."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import os, tempfile, subprocess, zipfile, hashlib, re
base=Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(dir=base / "vendor") as tmp:
    root=Path(tmp)
    with zipfile.ZipFile(base/"vendor/x64.zip") as archive:
        for n in archive.namelist():
            if n=='node.exe' or n.endswith('.mjs') or n.startswith(('public/','node_modules/playwright-core/')):
                archive.extract(n,root)
    state=root/'state'
    state.mkdir()
    def fixture(name,src):
        (state/name).write_text(src,encoding='utf8')
    fixture('version',"console.log('fixture')")
    fixture('config',"console.log('[]')")
    fixture('mirrors',"console.log('[]')")
    fixture('profile',"console.error('not logged in');process.exit(1)")
    fixture('weread',"console.error('not logged in');process.exit(1)")
    fixture('search',"""
        const q=process.argv[2], page=+process.argv[process.argv.indexOf('--page')+1];
        if(q==='no-login'){console.error('not logged in');process.exit(1)}
        setTimeout(()=>console.log(JSON.stringify({books:[{name:q+' '+page,extension:'txt',id:'100:abc',authors:['Z author']}],total_pages:3})),q==='stale'?900:60)
    """)
    fixture('download',"""
        const fs=require('fs'), path=require('path');
        if(process.argv[2]!=='100:abc') process.exit(5);
        let name=path.join(process.argv[process.argv.indexOf('--dir')+1],'zlib.txt');
        fs.writeFileSync(name,'from-zlib'); console.log(JSON.stringify({path:name}));
    """)
    (root/'mock.mjs').write_text("""
        import {createHash} from 'node:crypto';
        const hash=createHash('md5').update('from-libgen').digest('hex');
        import {appendFileSync} from 'node:fs';
        import dns from 'node:dns/promises';
        import {syncBuiltinESMExports} from 'node:module';
        dns.lookup=async()=>[{address:'203.0.113.1',family:4}];
        syncBuiltinESMExports();
        const fixtures = new Map();
        let active = 0;
        let cacheCalls=0, coldCalls=0;
        globalThis.fetch=async (url,{signal})=>{
            appendFileSync('calls.txt',url.hostname+url.pathname+' '+url.searchParams.get('req')+'\\n');
            const file=fixtures.get(url.searchParams.get('md5'));
            if (file && url.pathname==='/get.php') {
                appendFileSync('active.txt',String(++active)+'\\n');
                try {
                    await new Promise((resolve,reject)=>{
                        const timer=setTimeout(resolve,file.startsWith('slow-')?3500:file.startsWith('hold-')?1300:100);
                        if (file.startsWith('slow-')) signal.addEventListener('abort',()=>{
                            clearTimeout(timer);
                            appendFileSync('cancelled.txt',file+'\\n');
                            reject(signal.reason);
                        },{once:true});
                    });
                } finally {active--;}
                if(file.startsWith('hold-') || file.startsWith('parallel-')) {
                    appendFileSync('parallel.txt',file+'\\n');
                    return new Response(file);
                }
                const num=Number(file.split('-')[1]);
                if (file.startsWith('missing-') || num===1 || num===5 && url.hostname==='libgen.bz')
                    return Response.redirect('https://cdn3.booksdl.lc/unavailable',307);
                if (num===2) return new Response('busy',{status:503});
                if (num===3) throw new DOMException('timeout','TimeoutError');
                if (num===4) return new Response('denied',{status:403});
                return new Response(file);
            }
            if (url.hostname==='cdn3.booksdl.lc') return new Response('File not found',{status:500});
            if(url.hostname==='libgen.bz' && url.pathname==='/get.php') return new Response('wrong file');
            if(url.hostname==='libgen.bz' && url.searchParams.get('req')==='failover')return new Response('busy',{status:503});
            if(url.pathname==='/get.php')return new Response('from-libgen');
            if(url.pathname==='/ads.php')return new Response('<a href="'+url.origin+'/get.php?md5='+hash+'&amp;key=test">GET</a>');
            const q=url.searchParams.get('req'), page=url.searchParams.get('page');
            if(q==='cache-me' && ++cacheCalls>1) return new Response('busy',{status:500});
            if(q==='cold' && ++coldCalls<=4) {
                if(coldCalls===1) throw new DOMException('timeout','TimeoutError');
                return new Response('busy',{status:500});
            }
            if (['batch','missing','slow','off','hold','parallel'].includes(q)) {
                let rows='';
                for(let i=1;i<=(q==='missing'?2:q==='hold'?3:['batch','parallel'].includes(q)?25:14);i++) {
                    const file=q+'-'+i+'-'+page;
                    const id=createHash('md5').update(file).digest('hex');
                    fixtures.set(id,file);
                    rows+='<tr><td><a href="edition.php?id='+i+'">'+file+'</a></td><td>A</td><td>P</td><td>1920</td><td>English</td><td>30</td><td>1 KB</td><td>txt</td><td><a href="/get.php?md5='+id+'">1</a></td></tr>';
                }
                return new Response('<script>new Paginator("paginator_example_top", 2, 25, 1)</script><table id="tablelibgen">'+rows+'</table>');
            }
            if(q==='broken')return new Response('failed',{status:503});
            if(q==='stale')await new Promise(resolve=>setTimeout(resolve,950));
            return new Response('<script>new Paginator("paginator_example_top", 2, 25, 1)</script><table id="tablelibgen"><tr><td><a href="edition.php?id=7">'+q+' '+page+'</a></td><td>LG author</td><td>LG publisher</td><td>1920</td><td>English</td><td>30</td><td>11 B</td><td>txt</td><td><a href="/ads.php?md5='+hash+'">1</a></td></tr></table>');
        }
        // Exercise the third source without contacting the real search service.
        import { YandexBrowser } from './yandex.mjs';
        YandexBrowser.prototype.search=async function(url,visible) {
            appendFileSync('yb.txt',visible ? 'V' : 'B');
            if (!visible) return {verification:true,note:'需要人机验证'};
            return {links:[{name:'浏览器结果',host:'books.example',url:'https://books.example/browser'}]};
        };
        import https from 'node:https';
        import { EventEmitter } from 'node:events';
        const request = https.request;
        https.request = function(url, options, onResponse) {
            if (!['yandex.com','searchapi.api.cloud.yandex.net'].includes(new URL(url).hostname))
                return request.call(this,url,options,onResponse);
            const req = new EventEmitter();
            req.end = payload => {
                const res = new EventEmitter();
                res.statusCode = 200;
                res.headers = {};
                let body = '<title>Verification</title>';
                if (payload) {
                    appendFileSync('ya.txt','A');
                    const data = JSON.parse(payload);
                    if (data.folderId !== 'sample-folder' || options.headers.Authorization !== 'Api-Key test-key-only') throw Error('bad credentials');
                    const xml = '<yandexsearch><response><results><doc><url>https://books.example/epub</url><title>书籍 &amp; 阅读</title><passage>介绍</passage></doc><doc><url>javascript:alert(1)</url><title>unsafe</title></doc></results></response></yandexsearch>';
                    body = JSON.stringify({rawData:Buffer.from(xml).toString('base64')});
                }
                onResponse(res);
                res.emit('data', Buffer.from(body));
                res.emit('end');
            };
            return req;
        };
        // Intercept at the browser boundary. No file leaves the test directory.
        import { WeReadWeb } from './weread-web.mjs';
        import { readFileSync } from 'node:fs';
        WeReadWeb.prototype.upload=async function(file,report) {
            const bytes=readFileSync(file,'utf8');
            if(!['from-zlib','from-libgen'].includes(bytes)) throw Error('unexpected book');
            appendFileSync('sent.txt',bytes+';');
            report('模拟官网解析');
            return {web:true,shelfConfirmed:true};
        };
        await import('./server.mjs');
    """,encoding='utf8')
    env=dict(os.environ, ZLIB_UI_BINARY=str(root/'node.exe'), ZLIB_UI_STATE_DIR=str(state),
             ZLIB_UI_CONFIG_DIR=str(root/'config'), MEOW_DESKTOP='1', MEOW_DOWNLOADS=str(root/'out'))
    p=subprocess.Popen([str(root/'node.exe'),'mock.mjs'],cwd=root,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE)
    try:
        url=p.stdout.readline().decode().strip().split()[1]
        with sync_playwright() as pw:
            browser=pw.chromium.launch(channel='chrome', headless=True)
            page=browser.new_page(viewport={'width':1340,'height':1000})
            page.set_default_timeout(6500)
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.on('dialog',lambda d:d.accept())
            page.goto(url+'/#settings')
            entries=page.locator('.lg-entry')
            expect(entries).to_have_count(5)
            def mirror(host):
                return page.locator(f'[data-lg-site="https://{host}"]')
            def action(host,act):
                mirror(host).locator(f'[data-lg="{act}"]').click()
            page.locator('[data-lg=check-all]').click()
            expect(page.locator('.lg-ok')).to_have_count(5)
            for addr in ['http://plain.example', '127.0.0.1','https://user@libgen.li', 'https://libgen.li/books','LIBGEN.LI/']:
                page.locator('#lg-form input').fill(addr)
                with page.expect_response(url+'/api/libgen-mirrors') as resp:
                    page.locator('#lg-form button').click()
                assert resp.value.status==400,addr
            page.locator('#lg-form input').fill('Mirror.Example/')
            page.locator('#lg-form button').click()
            expect(mirror('mirror.example')).to_contain_text('书目可用')
            action('mirror.example','prefer')
            expect(entries.first).to_contain_text('mirror.example')
            page.reload()
            expect(entries.first).to_contain_text('mirror.example')
            page.locator('[data-view=search].nav-item').click()
            def submit(q):
                page.locator('#search-query').fill(q)
                page.locator('#search-form button[type=submit]').click()
            z=page.locator('[data-group=zlib]')
            l=page.locator('[data-group=libgen]')
            submit('custom')
            expect(l).to_contain_text('mirror.example')
            y=page.locator('[data-group=yandex]')
            expect(y).to_contain_text('人机验证')
            assert 'https://yandex.com/search/?text=custom' in y.locator('a').first.get_attribute('href')
            expect(page.locator('#yandex-mode')).to_contain_text('内置浏览器')
            y.locator('[data-action=yandex-open]').click()
            expect(y.locator('article a')).to_have_text('浏览器结果 ↗')
            submit('custom')
            expect(y.locator('.yandex-cache')).to_be_visible()
            assert (root/'yb.txt').read_text()=='BV'
            y.locator('[data-action=yandex-config]').click()
            page.locator('#yandex-form [name=folder]').fill('sample-folder')
            page.locator('#yandex-form [name=key]').fill('test-key-only')
            page.locator('#yandex-form button[type=submit]').first.click()
            expect(y.locator('article a')).to_have_text('书籍 & 阅读 ↗')
            expect(y.locator('article a')).to_have_attribute('href','https://books.example/epub')
            assert not y.locator('[data-send], [data-download], [data-action=yandex-open]').count()
            expect(page.locator('#yandex-mode')).to_contain_text('API')
            submit('custom')
            expect(y.locator('.yandex-cache')).to_be_visible()
            assert (root/'ya.txt').read_text()=='A' and (root/'yb.txt').read_text()=='BV'
            y.locator('[data-reload-source=yandex]').click()
            expect(y.locator('article a')).to_have_text('书籍 & 阅读 ↗')
            assert (root/'ya.txt').read_text()=='AA'
            expect(y.locator('.yandex-cache')).to_have_count(0)
            y.locator('[data-action=yandex-config]').click()
            page.locator('#yandex-clear').click()
            expect(y).to_contain_text('人机验证')
            print('Yandex verification, mode switch, cache hits, refresh and credential removal OK')
            page.locator('[data-view=settings].nav-item').click()
            action('mirror.example','disable')
            expect(mirror('mirror.example')).to_contain_text('已停用')
            action('mirror.example','enable')
            expect(mirror('mirror.example')).to_contain_text('首选')
            action('mirror.example','remove')
            expect(entries).to_have_count(5)
            action('libgen.bz','prefer')
            expect(entries.first).to_contain_text('libgen.bz')
            action('libgen.li','disable')
            expect(mirror('libgen.li')).to_contain_text('已停用')
            page.locator('[data-view=search].nav-item').click()
            submit('failover')
            expect(l).to_contain_text('已切换到 libgen.vg')
            assert 'libgen.li/index.php failover' not in (root/'calls.txt').read_text()
            print('validation, add, prefer, persistence, test all, disable, remove and search fallback OK')
            if os.getenv('MEOW_TEST_PARALLEL'):
                other=browser.new_page()
                other.goto(url+'/#search')
                fail=[]
                for win in [page,other]:
                    win.on('response',lambda r:fail.append(r.status) if r.url.endswith('/api/libgen-check') and r.status!=200 else None)
                def submit_other(q):
                    other.locator('#search-query').fill(q)
                    other.locator('#search-form button[type=submit]').click()
                submit('hold')
                expect(l.locator('.check-progress span')).to_contain_text('0/3')
                page.wait_for_timeout(600)
                submit_other('parallel')
                observed=other.locator('[data-group=libgen] .check-progress span')
                expect(observed).to_contain_text('0/25')
                other.wait_for_timeout(650)
                print('while occupied:',observed.inner_text())
                expect(observed).to_contain_text('25/25',timeout=16000)
                print('finished:',observed.inner_text(),'rejected',len(fail))
                assert not fail and other.locator('[data-group=libgen] .book-card').count()==25
                assert max(map(int,(root/'active.txt').read_text().split()))<=3
                assert len((root/'parallel.txt').read_text().splitlines())==28
                submit('hold')
                submit_other('hold')
                page.wait_for_timeout(700)
                submit_other('broken')
                expect(l.locator('.check-progress span')).to_contain_text('可读 3 本',timeout=8000)
                assert len((root/'parallel.txt').read_text().splitlines())==31
                submit('hold')
                expect(l.locator('.check-progress span')).to_contain_text('0/3')
                page.wait_for_timeout(600)
                submit_other('parallel')
                expect(observed).to_contain_text('0/25')
                other.wait_for_timeout(550)
                other.close()
                expect(l.locator('.check-progress span')).to_contain_text('可读 3 本',timeout=8000)
                page.wait_for_timeout(300)
                assert len((root/'parallel.txt').read_text().splitlines())==34
                page.route('**/api/libgen-check',lambda route:route.fulfill(status=400,json={'error':'模拟本地检测失败'}))
                submit('parallel')
                expect(l.locator('.check-reasons')).to_have_text('检测未完成 25 本')
                expect(l.locator('.check-progress span')).to_have_text('已检测 0/25 · 可读 0 本')
                page.unroute('**/api/libgen-check')
                l.locator('[data-check-page]').click()
                expect(l.locator('.check-progress span')).to_have_text('检测完成 25/25 · 可读 25 本')
                assert page.request.get(url+'/api/jobs').json()==[]
                print('dedupe, close while waiting, shared requests, 3-slot limit, local error accounting and retry OK')
                browser.close()
                raise SystemExit(0)
            submit('stale')
            submit('match')
            expect(z.locator('.book-title')).to_have_text('match 1')
            expect(l.locator('.book-title')).to_have_text('match 1')
            expect(z.locator('[data-check-file]')).to_have_count(0)
            expect(l.locator('[data-check-file]')).to_have_text('重新检测')
            assert '/get.php' in (root/'calls.txt').read_text()
            assert page.request.get(url+'/api/jobs').json()==[]
            l.locator('[data-check-file]').click()
            expect(l.locator('.check-result')).to_have_text('文件校验通过')
            assert not list((root/'out').glob('*'))
            page.wait_for_timeout(1100)
            expect(z.locator('.book-title')).to_have_text('match 1')
            expect(l.locator('.book-title')).to_have_text('match 1')
            l.locator('[data-target="2"]').click()
            expect(l.locator('.book-title')).to_have_text('match 2')
            expect(z.locator('.book-title')).to_have_text('match 1')
            page.locator('[data-source=libgen]').click()
            expect(z).to_have_count(0)
            page.locator('[data-layout=list]').click()
            l.locator('.book-title').click()
            expect(page.locator('#book-dialog [data-download]')).to_have_text('从 LibGen 下载')
            detail=page.locator('#book-dialog .file-check')
            expect(detail.locator('.check-result')).to_have_text('文件校验通过')
            detail.locator('summary').click()
            expect(detail).to_contain_text('libgen.bz · 文件不匹配')
            expect(detail).to_contain_text('libgen.vg · 文件校验通过')
            with page.expect_response(url+'/api/libgen-check') as resp:
                detail.locator('[data-check-file]').click()
            assert resp.value.status==200
            expect(l.locator('[data-check-file]')).to_have_text('重新检测')
            assert not list((root/'out').glob('*'))
            assert page.request.get(url+'/api/jobs').json()==[]
            print('manual check, fallback, shared card/detail status and retry without saving OK')
            page.locator('#book-dialog .dialog-close').click()
            def option(name):
                return page.locator(f'[data-check-option="{name}"]')
            def toggle(name):
                with page.expect_response(url+'/api/libgen-display') as resp:
                    option(name).click()
                assert resp.value.ok
            progress=l.locator('.check-progress span')
            titles=l.locator('.book-title')
            meter=l.locator('.check-meter')
            submit('batch')
            expect(progress).to_have_text('检测中 0/25 · 可读 0 本')
            expect(titles).to_have_count(0)
            expect(meter).to_have_attribute('max','25')
            expect(progress).to_have_text(re.compile(r'^检测中 (1\d|2[0-4])/25'),timeout=6000)
            assert l.evaluate("""s=>{
                const cards=[...s.querySelectorAll('.book-card')];
                return cards.length>0 && cards.length<21 && cards.every(c=>c.querySelector('.check-ok')) &&
                    s.querySelector('[role=status]').textContent.includes('可读 '+cards.length+' 本');
            }""")
            print('partial result:',progress.inner_text())
            l.locator('.check-panel').screenshot(path=str(base/'vendor/progress-25.png'))
            expect(progress).to_have_text('检测完成 25/25 · 可读 21 本')
            expect(meter).to_have_attribute('value','25')
            expect(titles).to_have_count(21)
            assert set(titles.all_text_contents())=={f'batch-{n}-1' for n in range(5,26)}
            expect(z.locator('.book-title')).to_have_text('batch 1')
            expect(z.locator('.check-panel')).to_have_count(0)
            page.locator('.source-tabs [data-source=libgen]').click()
            expect(titles).to_have_count(21)
            expect(l.locator('.check-warn')).to_have_count(0)
            assert max(map(int,(root/'active.txt').read_text().split()))==3
            toggle('autoCheck')
            expect(titles).to_have_count(24)
            for label in ['服务繁忙','检测超时','访问受限']:
                expect(l).to_contain_text(label)
            toggle('hideMissing')
            expect(titles).to_have_count(25)
            toggle('readableFirst')
            expect(titles.first).to_have_text('batch-1-1')
            toggle('readableFirst')
            toggle('hideMissing')
            toggle('autoCheck')
            expect(titles).to_have_count(21)
            l.locator('[data-check-page]').click()
            expect(progress).to_contain_text('检测中 21/25')
            expect(titles).to_have_count(21)
            expect(progress).to_have_text('检测完成 25/25 · 可读 21 本')
            l.locator('[data-target="2"]').click()
            expect(progress).to_have_text('检测中 0/25 · 可读 0 本')
            expect(titles).to_have_count(0)
            expect(progress).to_have_text('检测完成 25/25 · 可读 21 本')
            assert set(titles.all_text_contents())=={f'batch-{n}-2' for n in range(5,26)}
            before=(root/'active.txt').read_text()
            l.locator('[data-target="1"]').click()
            expect(progress).to_have_text('检测完成 25/25 · 可读 21 本')
            assert before==(root/'active.txt').read_text()
            submit('missing')
            expect(progress).to_have_text('检测完成 2/2 · 可读 0 本')
            expect(l).to_contain_text('本页暂时没有通过检测的图书')
            expect(titles).to_have_count(0)
            submit('slow')
            expect(progress).to_contain_text('检测中')
            expect(titles).to_have_count(0)
            page.wait_for_timeout(650)
            submit('batch')
            expect(progress).to_have_text('检测中 0/25 · 可读 0 本')
            expect(progress).to_have_text('检测完成 25/25 · 可读 21 本')
            assert all(t.startswith('batch-') for t in titles.all_text_contents())
            assert (root/'cancelled.txt').exists()
            submit('cache-me')
            expect(titles.first).to_have_text('cache-me 1')
            submit('cache-me')
            expect(l).to_contain_text('书目缓存')
            assert (root/'calls.txt').read_text().count('index.php cache-me')==1
            l.locator('[data-reload-source=libgen]').click()
            expect(l).to_contain_text('搜索暂时失败')
            expect(titles.first).to_have_text('cache-me 1')
            assert (root/'calls.txt').read_text().count('index.php cache-me')==5
            submit('cold')
            expect(titles.first).to_have_text('cold 1')
            assert (root/'calls.txt').read_text().count('index.php cold')==5
            print('previous checks cancelled, cache, refresh, stale fallback and cold HTTP 500 recovery OK')
            toggle('autoCheck')
            page.reload()
            submit('off')
            expect(option('autoCheck')).not_to_be_checked()
            expect(progress).to_contain_text('已检测 0/14')
            expect(l.locator('[data-check-file]').first).to_have_text('检测下载')
            toggle('autoCheck')
            expect(progress).to_have_text('检测完成 14/14 · 可读 10 本')
            expect(titles).to_have_count(10)
            assert page.request.get(url+'/api/jobs').json()==[]
            assert not list((root/'out').glob('*'))
            print('full-page live checks, readable only, retries, 3 concurrent, manual, paging, cache, cancel, preferences OK')
            submit('broken')
            expect(l).to_contain_text('繁忙')
            expect(z.locator('.book-title')).to_have_text('broken 1')
            submit('no-login')
            expect(z).to_contain_text('请先')
            expect(l.locator('.book-title')).to_have_text('no-login 1')
            print('grouping, paging, partial failure, stale results, detail OK')
            for key,section,expected in [('libgen',l,b'from-libgen'),('zlib',z,b'from-zlib')]:
                if key=='zlib':
                    page.locator('button.nav-item[data-view=search]').click()
                    submit('match')
                section.locator('[data-download]').click()
                expect(page.locator('.task-row').first).to_contain_text('Z-Library ·' if key=='zlib' else 'LibGen ·')
                expect(page.locator('.task-row').first).to_contain_text('已完成',timeout=8500)
                assert any(f.read_bytes()==expected for f in (root/'out').glob('*.txt'))
                if key=='libgen':
                    expect(page.locator('.task-row').first).to_contain_text('libgen.vg')
                    calls=(root/'calls.txt').read_text()
                    assert 'libgen.bz/get.php' in calls and 'libgen.vg/get.php' in calls and 'libgen.li/get.php' not in calls
                print(key,'download saved and source verified')
                page.locator('button.nav-item[data-view=search]').click()
                submit('match')
                section.locator('[data-send]').first.click()
                expect(page.locator('.task-row').first).to_contain_text('已在微信读书书架确认',timeout=8500)
                assert (root/'sent.txt').read_text().endswith(expected.decode()+';')
                assert not list((state/'pending-weread').iterdir())
            assert (root/'sent.txt').read_text()=='from-libgen;from-zlib;'
            print('both catalog sources routed once to simulated web uploader, pending copies cleaned')
            page.locator('[data-view=settings].nav-item').click()
            page.locator('[data-lg=reset]').click()
            expect(entries.first).to_contain_text('libgen.li')
            expect(page.locator('[data-lg=disable]')).to_have_count(5)
            assert not errors, errors
            assert not list((state/'temporary').iterdir())
            browser.close()
    finally:
        p.stdin.close()
        p.wait(timeout=6)
