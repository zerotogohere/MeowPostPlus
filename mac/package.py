"""Create a macOS Universal 2 app using pinned runtimes and the local web client."""
from pathlib import Path
from PIL import Image
import hashlib, os, plistlib, shutil, stat, struct, subprocess, tarfile, tempfile, zipfile

root = Path(__file__).resolve().parents[1]
vendor = root / "vendor"
work = vendor / "mac"
signer = work / "rcodesign.exe"
dist = Path(os.environ.get("MEOW_MAC_OUTPUT",root / "dist"))
dist.mkdir(parents=True,exist_ok=True)
info = Path(__file__).with_name("使用说明.txt")
target = dist / "MeowPostPlus-macOS-Universal.zip"
def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()
assert sha(signer)=="4763d9e8a66a01a5cff91ad77071ec8a7032f2ebd103ba78fccddab397bb5dea"
digests = {"arm64":"3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b",
           "x64":"c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741"}
def run(*args):
    subprocess.run([str(signer),*map(str,args)],check=True)
def universal(path):
    # Keep each Mach-O slice unchanged and align both to 16 KiB.
    pieces=[]
    off=1<<14
    for arch,cpu in [('x64',0x01000007),('arm64',0x0100000c)]:
        f=work/(path.name+'-'+arch)
        with f.open('rb') as src:
            magic,kind,sub,ftype=struct.unpack('<IIII',src.read(16))
            assert (magic,kind,ftype)==(0xfeedfacf,cpu,2)
        size=f.stat().st_size
        pieces.append((f,struct.pack('>IIIII',cpu,sub,off,size,14),off))
        off=(off+size+16383)&~16383
    with path.open("wb") as dst:
        dst.write(struct.pack(">II",0xcafebabe,2))
        for _,header,_ in pieces: dst.write(header)
        for f,_,start in pieces:
            dst.seek(start)
            with f.open('rb') as src: shutil.copyfileobj(src,dst)
def extract_node(arch):
    name="node-v22.24.0-darwin-"+arch
    tar=work/(name+".tar.gz")
    assert sha(tar)==digests[arch]
    with tarfile.open(tar,'r:gz') as src:
        for part,dest in [('bin/node','node-'+arch),('LICENSE','Node.txt')]:
            with src.extractfile(name+'/'+part) as z, (work/dest).open('wb') as f:
                shutil.copyfileobj(z,f)
def add(z,f,name,mode):
    i=zipfile.ZipInfo(name,date_time=(2026,12,28,0,0,0))
    i.create_system=3
    i.external_attr=((stat.S_IFREG|mode)<<16)
    i.compress_type=zipfile.ZIP_DEFLATED
    with f.open('rb') as src,z.open(i,'w') as dst: shutil.copyfileobj(src,dst)
def make(stage):
    app=stage/'超级喵邮局.app'
    c=app/'Contents'
    bin=c/'MacOS'
    res=c/'Resources'
    for d in (bin,res/'public',res/'licenses'): d.mkdir(parents=True,exist_ok=True)
    for arch in digests: extract_node(arch)
    for exe in ['MeowPost','node','zlib']: universal(bin/exe)
    p=dict(CFBundleName='超级喵邮局',CFBundleDisplayName='超级喵邮局',CFBundleExecutable='MeowPost',
        CFBundleIdentifier='local.meowpost.portable',CFBundleShortVersionString='1.5.0',
        CFBundleVersion='20261228.1',CFBundleInfoDictionaryVersion='6.0',
        CFBundlePackageType='APPL',CFBundleIconFile='MeowPost.icns',CFBundleDevelopmentRegion='zh_CN',
        LSMinimumSystemVersion='12.0',LSUIElement=True,NSHighResolutionCapable=True,
        NSDownloadsFolderUsageDescription='将你选择保存的电子书写入下载文件夹。')
    (c/'Info.plist').write_bytes(plistlib.dumps(p))
    with Image.open(root/'app/public/app-icon.png') as img:
        img.save(res/'MeowPost.icns',format='ICNS')
    playwright=root/'app/node_modules/playwright-core'
    assert (playwright/'package.json').is_file()
    shutil.copytree(playwright,res/'node_modules/playwright-core')
    for name in ('browser.mjs','weread-web.mjs','server.mjs','libgen.mjs','yandex.mjs','parse5.mjs','public/index.html','public/app.js','public/style.css','public/app-icon.png'):
        src=root/'app'/name
        dest=res/name
        if name in ['public/index.html','public/app.js']:
            txt=src.read_text(encoding='utf-8')
            txt=txt.replace('Windows 便携版 · 关闭网页后可从任务栏重新打开','Mac 通用版 · 关闭网页后可双击超级喵邮局重新打开')
            txt=txt.replace('当前 Windows 用户目录','当前 Mac 用户目录')
            assert 'Windows' not in txt
            dest.write_text(txt,encoding='utf-8',newline='\n')
        else: shutil.copyfile(src,dest)
    licenses={'MeowPost':root/'app/LICENSE','Go':vendor/'go/LICENSE','Node':work/'Node.txt',
              'zlib':vendor/'zlib-src/LICENSE','使用说明':info}
    for name in ['parse5','entities']: licenses[name]=vendor/'parser/node_modules'/name/'LICENSE'
    for name,src in licenses.items(): shutil.copyfile(src,res/'licenses'/(name+'.txt'))
    subprocess.run([vendor/'x64/node-node.exe','--check',res/'public/app.js'],check=True)
    # Preserve the upstream signature on each Node.js slice.
    node_hash=sha(bin/'node')
    run('sign','--timestamp-url','none','--exclude','**/node',app)
    assert sha(bin/'node')==node_hash
    run('verify',bin/'node')
    # Ad hoc signing has no CMS certificate. Validate the CodeDirectories directly.
    from verify import verify_bundle
    verify_bundle(c)
    temp=stage/'universal.zip'
    with zipfile.ZipFile(temp,'w') as z:
        for f in sorted(app.rglob('*')):
            if f.is_file(): add(z,f,f.relative_to(stage).as_posix(),0o755 if f.parent==bin else 0o644)
        add(z,info,'使用说明.txt',0o644)
    with zipfile.ZipFile(temp) as z:
        assert z.testzip() is None
        executable=set()
        for item in z.infolist():
            assert item.create_system==3 and item.external_attr>>16 & 0o777 in (0o644,0o755)
            if item.external_attr>>16 & 0o111: executable.add(item.filename)
        assert executable=={'超级喵邮局.app/Contents/MacOS/'+k for k in ('MeowPost','node','zlib')}
        z.extractall(stage/'reopened')
    verify_bundle(stage/'reopened'/'超级喵邮局.app'/'Contents')
    os.replace(temp,target)
    print(target, target.stat().st_size,sha(target))
if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='mac-build-',dir=work) as temp: make(Path(temp))

