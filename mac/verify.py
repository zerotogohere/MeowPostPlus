"""Offline checks for ad-hoc signatures, resource seals and Universal 2 slices."""
import hashlib, plistlib, struct
from pathlib import Path

def mach(path,resources=None):
    data=path.read_bytes()
    assert struct.unpack_from('>II',data)==(0xcafebabe,2)
    found=set()
    hashes=set()
    for i in range(2):
        cpu,sub,offset,size,align=struct.unpack_from('>IIIII',data,8+i*20)
        assert offset%(1<<align)==0 and offset+size<=len(data)
        m=memoryview(data)[offset:offset+size]
        magic,kind,subkind,ftype,ncmd=struct.unpack_from('<IIIII',m)
        assert (magic,kind,subkind,ftype)==(0xfeedfacf,cpu,sub,2)
        found.add(cpu)
        p=32
        signature=None
        minos=0
        for _ in range(ncmd):
            cmd,length=struct.unpack_from('<II',m,p)
            if cmd==0x1d: signature=struct.unpack_from('<II',m,p+8)
            if cmd==0x32: minos=struct.unpack_from('<I',m,p+12)[0]
            if cmd==0x24: minos=struct.unpack_from('<I',m,p+8)[0]
            p+=length
        assert signature and minos and minos<=0xc0000,(path,cpu,minos)
        pos,length=signature
        sig=m[pos:pos+length]
        magic,slen,num=struct.unpack_from('>III',sig)
        assert magic==0xfade0cc0 and slen<=len(sig)
        table=dict(struct.unpack_from('>II',sig,12+j*8) for j in range(num))
        start=table[0]
        magic,clen,version,flags,hstart,ident,ns,nc,limit,hs,ht,_,ps=struct.unpack_from('>9I4B',sig,start)
        assert magic==0xfade0c02 and limit==pos and (hs,ht)==(32,2),(path,hex(magic),flags,hs,ht)
        cd=sig[start:start+clen]
        hashes.add(hashlib.sha256(cd).digest()[:20])
        page=1<<ps
        assert nc==(limit+page-1)//page
        for j in range(nc):
            assert hashlib.sha256(m[j*page:min((j+1)*page,limit)]).digest()==cd[hstart+j*hs:hstart+(j+1)*hs],(path,cpu,j)
        if resources:
            for j,item in [(1,resources/'Info.plist'),(3,resources/'_CodeSignature/CodeResources')]:
                assert ns>=j and hashlib.sha256(item.read_bytes()).digest()==cd[hstart-j*hs:hstart-(j-1)*hs],(path,cpu,j)
        print(path.name,hex(cpu),'min',minos>>16,'flags',flags,'verified pages',nc)
    assert found=={0x1000007,0x100000c}
    return hashes

def verify_bundle(c):
    contents=plistlib.loads((c/'Info.plist').read_bytes())
    files=plistlib.loads((c/'_CodeSignature/CodeResources').read_bytes())['files2']
    main=contents['CFBundleExecutable']
    assert main=='MeowPost' and contents['LSMinimumSystemVersion']=='12.0'
    mach(c/'MacOS'/main,c)
    for name in ('node','zlib'):
        hashes=mach(c/'MacOS'/name)
        k='MacOS/'+name
        assert k in files,(k,list(files))
        assert files[k].get('cdhash') in hashes or files[k].get('hash2')==hashlib.sha256((c/k).read_bytes()).digest(),(k,files[k])
    for f in (c/'Resources').rglob('*'):
        if f.is_file():
            k=f.relative_to(c).as_posix()
            assert k in files,(k,list(files))
            assert files[k]['hash2']==hashlib.sha256(f.read_bytes()).digest(),k
    print('Verified all bundle resources')
if __name__=='__main__':
    import sys
    verify_bundle(Path(sys.argv[1]))

