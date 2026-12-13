from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from uuid import uuid4
import xml.etree.ElementTree as XML

title = '超级喵邮局传书测试·清晨的邮局'
book = Path(__file__).parent / 'vendor' / (title + '.epub')
uid = 'urn:uuid:' + str(uuid4())
files = {
'META-INF/container.xml': '''<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>''',
'OEBPS/package.opf': f'''<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">{uid}</dc:identifier><dc:title>{title}</dc:title><dc:language>zh-CN</dc:language><dc:creator>超级喵邮局</dc:creator></metadata><manifest><item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="story" href="story.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="toc"><itemref idref="story"/></spine></package>''',
'OEBPS/toc.ncx': f'''<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="{uid}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head><docTitle><text>{title}</text></docTitle><navMap><navPoint id="first" playOrder="1"><navLabel><text>清晨的邮局</text></navLabel><content src="story.xhtml"/></navPoint></navMap></ncx>''',
'OEBPS/story.xhtml': f'''<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN"><head><title>{title}</title></head><body><h1>清晨的邮局</h1><p>早上六点，小猫推开邮局的木门。信箱里躺着一张明信片，画着一棵结满橘子的小树。</p><p>背面歪歪扭扭地写着：“春天你寄给我的那颗种子，长大啦。”</p><p>小猫笑了。它从抽屉里拿出一张邮票，贴在回信的右上角，写下今天的第一句话：“等橘子熟了，我们一起去摘吧。”</p><p>这是一份用于检查超级喵邮局传书、书架同步和中文阅读效果的测试文件。</p></body></html>'''
}
if not book.exists():
    with ZipFile(book,'x') as z:
        z.writestr('mimetype','application/epub+zip')
        for n,s in files.items():
            XML.fromstring(s)
            z.writestr(n,'<?xml version="1.0" encoding="UTF-8"?>'+s,compress_type=ZIP_DEFLATED)
with ZipFile(book) as z:
    assert z.testzip() is None
    print(book.name,book.stat().st_size)
