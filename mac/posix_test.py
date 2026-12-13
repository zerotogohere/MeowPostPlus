"""Run the portable launch() function and packed server under Linux, without opening UI."""
import hashlib,os,subprocess,tempfile,tarfile,zipfile,pathlib,shutil,urllib.request,json,socket,time,fcntl
base=pathlib.Path(__file__).resolve().parents[1]
work=base/'vendor/mac'
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
with tempfile.TemporaryDirectory(prefix='meow-') as tmp:
    root=pathlib.Path(tmp)
    b=root/'含空格 的应用.app/Contents/MacOS'
    b.mkdir(parents=True)
    home=root/'独立用户'
    home.mkdir()
    with zipfile.ZipFile(base/'dist/MeowPostPlus-macOS-Universal.zip') as z:
        assert z.testzip() is None
        for i in z.infolist():
            assert '..' not in i.filename.split('/') and not i.filename.startswith('/')
            if '/MacOS/' in i.filename: assert i.external_attr>>16 & 0o777==0o755
            if '/Resources/' in i.filename:
                dst=b.parent/i.filename.split('/Contents/')[1]
                dst.parent.mkdir(parents=True,exist_ok=True)
                dst.write_bytes(z.read(i))
    archive=work/'node-v22.24.0-linux-x64.tar.xz'
    assert hashlib.sha256(archive.read_bytes()).hexdigest()=='d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2'
    with tarfile.open(archive,'r:xz') as z, z.extractfile('node-v22.24.0-linux-x64/bin/node') as src,(b/'node').open('wb') as dst:
        shutil.copyfileobj(src,dst)
    shutil.copyfile(work/'test-starter',b/'MeowPost')
    shutil.copyfile(work/'linux-zlib',b/'zlib')
    for f in b.iterdir(): f.chmod(0o755)
    env={'HOME':str(home),'PATH':'/bin:/usr/bin','LANG':'C.UTF-8'}
    def start():
        r=subprocess.run([str(b/'MeowPost'),'-test.run=TestLaunch','-test.v'],env=env,capture_output=True,timeout=39,text=True)
        if r.returncode: raise RuntimeError((r.stdout,r.stderr))
        return r.stdout.split('TEST_URL ')[1].split()[0]
    sock=socket.socket()
    try: sock.bind(('127.0.0.1',4318));sock.listen(1)
    except OSError: pass
    def check():
        url=start()
        print('started',url,flush=True)
        assert url.startswith('http://127.0.0.1:') and not url.endswith(':4318')
        bs=json.load(opener.open(url+'/api/bootstrap',timeout=4))
        try:
            assert bs['preferences']['autoCheck']
            assert 'Mac 通用版' in opener.open(url,timeout=4).read().decode()
            assert 'checkReasons' in opener.open(url+'/app.js',timeout=4).read().decode()
            assert len(json.load(opener.open(url+'/api/libgen-mirrors',timeout=4))['mirrors'])==5
            assert json.load(opener.open(url+'/api/jobs',timeout=4))==[]
            again=start()
            assert again==url,(again,url)
            print('same service on reopen, assets and API passed',flush=True)
        finally:
            req=urllib.request.Request(url+'/api/exit',data=b'{}',headers={'X-Zlib-Token':bs['token']})
            assert json.load(opener.open(req,timeout=5))['ok']
        with (home/'Library/Application Support/MeowPost/instance.lock').open('rb') as lock:
            for _ in range(70):
                try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB);break
                except BlockingIOError: time.sleep(.05)
            else: raise RuntimeError('lock was not released')
        print('lock released',flush=True)
    check()
    check()
    sock.close()

