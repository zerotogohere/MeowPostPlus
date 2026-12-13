import assert from 'node:assert/strict';
import {checkLibgenDownload, defaultSites} from './app/libgen.mjs';

const book = {id:'libgen:'+'a'.repeat(32),extension:'epub',direct:false};
const original = globalThis.fetch;
const sites = defaultSites.slice(0,2);
const node = 'cdn3.booksdl.lc';
let cancelled = false;
function validFile() {
  return new Response(new ReadableStream({
    start(c) { c.enqueue(Buffer.from('PK')); c.enqueue(Buffer.from('\x03\x04'+'x'.repeat(5000))); },
    cancel() { cancelled = true; }
  }),{headers:{'content-type':'application/epub+zip'}});
}
async function run(expected, respond, mirrors = sites.slice(0,1)) {
  let count = 0;
  globalThis.fetch = async (url,options) => {
    assert.equal(options.redirect,'manual');
    if (url.pathname === '/ads.php') return new Response('<a href="/get.php?md5='+book.id.slice(7)+'&amp;key=SECRET">GET</a>');
    if (url.pathname === '/get.php') {
      assert.equal(url.searchParams.get('key'),'SECRET');
      return Response.redirect('https://'+node+'/file?key=SECRET',307);
    }
    assert.equal(url.hostname,node);
    return respond(++count);
  };
  const result = await checkLibgenDownload(book,mirrors);
  assert.equal(result.status,expected,JSON.stringify(result));
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  assert.equal(count,result.attempts.length);
  console.log(expected,count);
}
const missing = ()=>new Response('File not found. The repositories may not be synchronized',{status:500});
const busy = ()=>new Response('temporarily unavailable',{status:500});
try {
  await run('available',validFile,sites);
  assert.ok(cancelled);
  await run('missing',missing,sites);
  await run('busy',busy);
  await run('inconclusive',n=>n===1 ? missing() : busy(),sites);
  await run('available',n=>n===1 ? missing() : validFile(),sites);
  await run('timeout',()=>{throw new DOMException('timeout','TimeoutError')});
  await run('network',()=>{throw new TypeError('fetch failed')});
  await run('restricted',()=>new Response('forbidden',{status:403}));
  await run('webpage',()=>new Response('<html>please log in</html>'));
  await run('empty',()=>new Response(''));
  await run('mismatch',()=>new Response('wrong file'));
  await run('oversize',()=>new Response('wrong file',{headers:{'content-length':String(1024**3+1)}}));
  await assert.rejects(checkLibgenDownload(book,[]),/启用/);
  await assert.rejects(checkLibgenDownload({...book,id:'other'}),/无效/);
} finally { globalThis.fetch = original; }
