using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("超级喵邮局 Windows 便携版")]
[assembly: AssemblyDescription("MeowPost Windows Launcher")]
[assembly: AssemblyVersion("1.4.0.0")]
internal static class Launcher {
    [DllImport("kernel32.dll")] static extern void GetNativeSystemInfo(IntPtr buffer);
    [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath(ref Guid id, uint flags, IntPtr token, out IntPtr result);
    static string Architecture() {
        var p = Marshal.AllocHGlobal(128);
        try {
            GetNativeSystemInfo(p);
            switch (Marshal.ReadInt16(p)) {
                case 0: return "x86";
                case 9: return "x64";
                case 12: return "arm64";
                default: throw new Exception("该处理器暂不支持。");
            }
        } finally { Marshal.FreeHGlobal(p); }
    }
    static string Downloads() {
        var id = new Guid("374DE290-123F-4565-9164-39C4925E467B");
        IntPtr p;
        if (SHGetKnownFolderPath(ref id, 0, IntPtr.Zero, out p) != 0) return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
        try { return Marshal.PtrToStringUni(p); } finally { Marshal.FreeCoTaskMem(p); }
    }
    static string Hash(Stream s) {
        using(var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(s)).Replace("-","");
    }
    static Stream Resource(string name) { return Assembly.GetExecutingAssembly().GetManifestResourceStream(name); }
    static string Unpack(string home) {
        string arch = Architecture();
        string key;
        using(var data = Resource(arch + ".txt")) key = Hash(data).Substring(0,16);
        string folder = Path.Combine(home, "runtime", arch + "-" + key);
        using(var list = new StreamReader(Resource(arch + ".txt"), Encoding.UTF8))
        using(var zip = new ZipArchive(Resource(arch + ".zip"), ZipArchiveMode.Read)) {
            string row;
            while ((row = list.ReadLine()) != null) {
                if (row.Length == 0) continue;
                var name = row.Substring(65);
                var expected = row.Substring(0,64);
                var target = Path.Combine(folder, name);
                if (File.Exists(target)) {
                    using (var f = File.OpenRead(target)) if (Hash(f) == expected) continue;
                }
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                var tmp = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try {
                    using (var output = File.Create(tmp))
                    using (var input = zip.GetEntry(name).Open()) input.CopyTo(output);
                    using (var f = File.OpenRead(tmp)) if (Hash(f) != expected) throw new Exception("程序文件校验失败，请重新复制超级喵邮局。");
                    if (File.Exists(target)) File.Replace(tmp, target, null);
                    else File.Move(tmp, target);
                } finally { if(File.Exists(tmp)) File.Delete(tmp); }
            }
        }
        return folder;
    }
    static string url;
    static void ShowPage() {
        if (url == null) return;
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch { MessageBox.Show("请用浏览器打开 " + url, "超级喵邮局"); }
    }
    [STAThread] static int Main(string[] args) {
        Application.EnableVisualStyles();
        bool quiet = Array.IndexOf(args, "--no-browser") >= 0;
        var home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MeowPost");
        string id = @"Local\MeowPost.Win." + WindowsIdentity.GetCurrent().User.Value;
        bool first;
        using(var wake = new EventWaitHandle(false, EventResetMode.AutoReset, id + ".show"))
        using(var mutex = new Mutex(true, id + ".running", out first)) {
            if(!first) { if(!quiet) wake.Set(); return 0; }
            using(var icon = new NotifyIcon())
            using(var worker = new Process())
            using(var timer = new System.Windows.Forms.Timer()) {
                bool running = false;
                var output = new System.Collections.Concurrent.ConcurrentQueue<string>();
                var stderr = new StringBuilder();
                var state = Path.Combine(home,"state");
                var status = Path.Combine(home,"running.txt");
                try {
                    icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                    icon.Text = "超级喵邮局正在准备运行文件";
                    icon.Visible = true;
                    var folder = Unpack(home);
                    Directory.CreateDirectory(state);
                    var si = new ProcessStartInfo(Path.Combine(folder,"node.exe"),"server.mjs") {
                        WorkingDirectory = folder, UseShellExecute = false, CreateNoWindow = true,
                        RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                        StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
                    };
                    var env = si.EnvironmentVariables;
                    foreach (string k in env.Keys.CopyKeys()) if(k.StartsWith("ZLIB_",StringComparison.OrdinalIgnoreCase) || k.StartsWith("NODE_",StringComparison.OrdinalIgnoreCase) || k.StartsWith("MEOW",StringComparison.OrdinalIgnoreCase)) env.Remove(k);
                    env["ZLIB_UI_STATE_DIR"] = state;
                    env["ZLIB_UI_CONFIG_DIR"] = Path.Combine(home,"profile",".config","zlib");
                    env["ZLIB_UI_BINARY"] = Path.Combine(folder,"zlib.exe");
                    env["MEOW_DOWNLOADS"] = Downloads();
                    env["MEOW_DESKTOP"] = "1";
                    env["NODE_USE_ENV_PROXY"] = "1";
                    env["MEOW_BROWSER_HOME"] = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                    env["USERPROFILE"] = env["HOME"] = Path.Combine(home,"profile");
                    Directory.CreateDirectory(env["ZLIB_UI_CONFIG_DIR"]);
                    worker.StartInfo = si;
                    worker.OutputDataReceived += (o,e) => { if(e.Data != null) output.Enqueue(e.Data); };
                    worker.ErrorDataReceived += (o,e) => { if(e.Data != null && stderr.Length < 2048) stderr.AppendLine(e.Data); };
                    worker.Start(); running = true;
                    worker.BeginOutputReadLine(); worker.BeginErrorReadLine();
                    var timeout = Stopwatch.StartNew();
                    while(url == null && !worker.HasExited && timeout.Elapsed.TotalSeconds < 30) {
                        string ready;
                        if(output.TryDequeue(out ready) && ready.StartsWith("READY http://127.0.0.1:")) {
                            Uri address;
                            if(Uri.TryCreate(ready.Substring(6),UriKind.Absolute,out address) && address.Host=="127.0.0.1" && address.Port > 0) url = address.GetLeftPart(UriPartial.Authority);
                        } else Thread.Sleep(50);
                    }
                    if(url == null) throw new Exception("本机服务未能启动，请检查磁盘空间和程序运行权限。\r\n" + stderr);
                    File.WriteAllText(status,url);
                    icon.Text = "超级喵邮局 · 双击打开，右键退出";
                    icon.DoubleClick += (o,e) => ShowPage();
                    var menu = new ContextMenuStrip();
                    menu.Items.Add("打开超级喵邮局", null, (o,e) => ShowPage());
                    menu.Items.Add("复制本机地址", null, (o,e) => { try {Clipboard.SetText(url);} catch {MessageBox.Show(url,"超级喵邮局");} });
                    menu.Items.Add("开源许可", null, (o,e) => Process.Start("explorer.exe","\"" + Path.Combine(folder,"licenses") + "\""));
                    menu.Items.Add("退出超级喵邮局", null, (o,e) => {
                        try { worker.StandardInput.WriteLine("EXIT"); worker.StandardInput.Flush(); } catch { if(worker.HasExited) Application.ExitThread(); }
                    });
                    icon.ContextMenuStrip = menu;
                    timer.Interval = 230;
                    timer.Tick += (o,e) => {
                        if (worker.HasExited) { Application.ExitThread(); return; }
                        if (wake.WaitOne(0)) ShowPage();
                        string line;
                        while(output.TryDequeue(out line)) if(line=="BUSY") icon.ShowBalloonTip(4000,"超级喵邮局","请等传送任务完成后再退出。",ToolTipIcon.Info);
                    };
                    timer.Start();
                    if(!quiet) ShowPage();
                    Application.Run();
                    if(worker.HasExited && worker.ExitCode!=0) throw new Exception("本机服务异常停止，请重新打开超级喵邮局。\r\n" + stderr);
                    return 0;
                } catch(Exception ex) {
                    if(!quiet) MessageBox.Show(ex.Message,"超级喵邮局",MessageBoxButtons.OK,MessageBoxIcon.Error);
                    else { try {File.WriteAllText(Path.Combine(home,"startup-error.txt"),ex.ToString());} catch {} }
                    return 1;
                } finally {
                    timer.Stop(); icon.Visible=false;
                    if(running && !worker.HasExited) {
                        try { worker.StandardInput.Close(); if(!worker.WaitForExit(5000)) worker.Kill(); } catch {}
                    }
                    try {File.Delete(status);} catch {}
                }
            }
        }
    }
    static string[] CopyKeys(this System.Collections.ICollection keys) {
        var a = new string[keys.Count]; keys.CopyTo(a,0); return a;
    }
}
