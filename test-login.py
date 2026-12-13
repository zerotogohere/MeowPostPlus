"""Exercise the packaged login form and server with a local fake CLI."""
from pathlib import Path
import os
import subprocess
import tempfile
import zipfile
from playwright.sync_api import sync_playwright

base = Path(__file__).resolve().parent
default = "https://z-lib.gd"
with tempfile.TemporaryDirectory(dir=base / 'vendor') as tmp:
    root = Path(tmp)
    with zipfile.ZipFile(base / "vendor/x64.zip") as package:
        for name in package.namelist():
            if name == "node.exe" or name.endswith(".mjs") or name.startswith(("public/", "node_modules/playwright-core/")):
                package.extract(name, root)
    state = root / "state"
    state.mkdir()
    # Instead of zlib, Node runs the fixture corresponding to each CLI command.
    (state / "version").write_text("console.log('mock')")
    for name in ("profile", "weread"):
        (state / name).write_text("console.error('not logged in');process.exit(1)")
    (state / "doctor").write_text('console.log(JSON.stringify([{domain:"https://selected.example"}]))')
    (state / "login").write_text("""
        require('node:fs').writeFileSync('result.txt', process.argv[process.argv.indexOf('--domain')+1]);
        process.stdin.resume();
        process.stdin.on('end', () => { console.error('mock finished'); process.exitCode=1; });
    """)
    env = dict(os.environ, ZLIB_UI_BINARY=str(root / "node.exe"), ZLIB_UI_STATE_DIR=str(state),
               ZLIB_UI_CONFIG_DIR=str(root / "config"), MEOW_DESKTOP="1")
    proc = subprocess.Popen([str(root / "node.exe"), "server.mjs"], cwd=root, env=env,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        line = proc.stdout.readline().decode().strip()
        assert line.startswith('READY http://127.0.0.1:'), line
        url = line.split()[1]
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page()
            page.set_default_timeout(6000)
            page.goto(url)
            form = page.locator("#login-form")
            field = form.locator("[name=domain]")
            assert not field.evaluate("e => e.required")
            for name, value in [("email", "test@example.invalid"), ("password", "dummy-only")]:
                assert form.locator(f"[name={name}]").evaluate("e => e.required")
                form.locator(f"[name={name}]").fill(value)
            for raw, want in [("",default), ("   ",default), ("https://manual.example","https://manual.example"), (None,"https://selected.example")]:
                if raw is None:
                    page.locator('[data-action=check-domains]').click()
                    page.locator('[data-domain]').first.click()
                else:
                    field.fill(raw)
                with page.expect_response(url + '/api/login') as response:
                    form.locator('button[type=submit]').click()
                assert 'mock finished' in response.value.text()
                assert (state / 'result.txt').read_text() == want
                print('browser OK',repr(raw),want)
            headers={"X-Zlib-Token":page.request.get(url+'/api/bootstrap').json()['token']}
            for data in [{}, {"domain":"   "}, {"domain":" https://manual.example "}]:
                reply=page.request.post(url+'/api/login',headers=headers,data=dict(data,email='test@example.invalid',password='dummy-only'))
                assert 'mock finished' in reply.text()
                assert (state/'result.txt').read_text() == (data.get('domain','').strip() or default)
            print('server OK: missing, whitespace, explicit')
            browser.close()
    finally:
        proc.stdin.close()
        proc.wait(timeout=5)
