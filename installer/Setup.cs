using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("ARCA 安装程序")]
[assembly: AssemblyDescription("ARCA 安装程序")]
[assembly: AssemblyProduct("ARCA")]
[assembly: AssemblyCompany("草履虫")]
[assembly: AssemblyCopyright("Copyright © 2026 草履虫")]
[assembly: AssemblyVersion("1.4.0.0")]
[assembly: AssemblyFileVersion("1.4.0.0")]

static class Program
{
    const string AppName = "ARCA";
    const string AppVersion = "1.4.0";
    const string MainRel = @"Arca.exe";
    const string UninstName = "卸载 ARCA.exe";
    static string BaseDir { get { return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'); } }
    public static string Tr(string s)
    {
        if (InstallLang != "en" || string.IsNullOrEmpty(s)) return s;
        if (s.StartsWith("正在展开安装数据 ")) return "Unpacking installer data " + s.Substring(9);
        switch (s)
        {
            case "正在清理旧进程…": return "Stopping old processes…";
            case "正在释放安装包…": return "Preparing installer…";
            case "正在展开安装数据…": return "Unpacking installer data…";
            case "正在解压程序文件（约 320 MB，需要一两分钟）…": return "Extracting program files (about 320 MB, may take a minute)…";
            case "正在写入附加文档…": return "Writing extra documents…";
            case "正在创建快捷方式…": return "Creating shortcuts…";
            case "正在登记卸载信息…": return "Registering uninstall entry…";
            case "安装完成。": return "Installation complete.";
            case "解压失败": return "Extraction failed";
        }
        return s;
    }

    static bool silent;
    static string forceDir;
    public static string InstallLang = "";

    [STAThread]
    static void Main(string[] args)
    {
        foreach (string a in args)
        {
            string la = a.ToLowerInvariant();
            if (la == "/silent" || la == "/s") silent = true;
            else if (la.StartsWith("/dir=")) forceDir = a.Substring(5).Trim('"');
            else if (la.StartsWith("/lang="))
            {
                string v = a.Substring(6).Trim('"').Trim();
                if (v == "en" || v == "en-US") InstallLang = "en";
                else if (v == "zh" || v == "zh-CN") InstallLang = "zh-CN";
            }
            if (la == "--uninstall" || la == "/uninstall") { Uninstall(); return; }
        }
        if (silent)
        {
            string dir = string.IsNullOrEmpty(forceDir) ? DefaultDir() : forceDir;
            try { DoInstall(dir, null); } catch { }
            return;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new SetupForm());
    }

    public static string DefaultDir()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\ARCA");
    }

    static string ReadRes(string name)
    {
        Assembly asm = Assembly.GetExecutingAssembly();
        using (Stream s = asm.GetManifestResourceStream(name))
        {
            if (s == null) return "";
            using (StreamReader r = new StreamReader(s, Encoding.UTF8))
                return r.ReadToEnd();
        }
    }

    public static void DoInstall(string dir, Action<string> report)
    {
        if (report != null) report("正在清理旧进程…");
        KillApp();

        if (report != null) report("正在释放安装包…");
        string tmp = Path.Combine(Path.GetTempPath(), "arca-setup-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        Directory.CreateDirectory(tmp);
        string z7 = Path.Combine(tmp, "7z.exe");
        string dll = Path.Combine(tmp, "7z.dll");
        WriteRes("sevenzip.exe", z7);
        WriteRes("sevenzip.dll", dll);

        string payload = Path.Combine(BaseDir, "payload.7z");
        if (HasEmbeddedPayload())
        {
            if (report != null) report("正在展开安装数据…");
            payload = MaterializePayload(tmp, report);
        }
        else if (!File.Exists(payload))
        {
            throw new Exception("安装数据缺失：这个 exe 不是完整版安装包，请重新获取完整的 ARCA-Setup-1.4.0.exe。");
        }

        Directory.CreateDirectory(dir);
        if (report != null) report("正在解压程序文件（约 320 MB，需要一两分钟）…");
        ProcessStartInfo psi = new ProcessStartInfo(z7, "x -y -bd -o\"" + dir + "\" \"" + payload + "\"");
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WindowStyle = ProcessWindowStyle.Hidden;
        using (Process p = Process.Start(psi)) { p.WaitForExit(); if (p.ExitCode > 1) throw new Exception("解压失败，代码 " + p.ExitCode); }

        if (report != null) report("正在写入附加文档…");
        CopyRes("disclaimer.txt", Path.Combine(dir, "免责声明.txt"));
        CopyRes("thirdparty.md", Path.Combine(dir, "THIRD-PARTY.md"));
        CopyRes("manual.md", Path.Combine(dir, "使用说明.md"));
        try { WriteRes("uninst.exe", Path.Combine(dir, UninstName)); }
        catch { try { File.Copy(Application.ExecutablePath, Path.Combine(dir, UninstName), true); } catch { } }

        if (report != null) report("正在创建快捷方式…");
        MakeShortcuts(dir);

        if (report != null) report("正在登记卸载信息…");
        WriteUninstallRegistry(dir);

        try
        {
            string marker = string.IsNullOrEmpty(InstallLang) ? "system" : InstallLang;
            File.WriteAllText(Path.Combine(dir, "lang.ini"), marker, Encoding.UTF8);
        }
        catch { }

        try { Directory.Delete(tmp, true); } catch { }
        if (report != null) report("安装完成。");
    }

    static void WriteRes(string res, string path)
    {
        Assembly asm = Assembly.GetExecutingAssembly();
        using (Stream s = asm.GetManifestResourceStream(res))
        {
            if (s == null) throw new Exception("安装程序自身损坏（缺少 " + res + "）");
            using (FileStream f = File.Create(path)) s.CopyTo(f);
        }
    }

    static void CopyRes(string res, string path)
    {
        Assembly asm = Assembly.GetExecutingAssembly();
        using (Stream s = asm.GetManifestResourceStream(res))
        {
            if (s == null) return;
            using (FileStream f = File.Create(path)) s.CopyTo(f);
        }
    }

    const string TrailerMagic = "QPAYLOAD";
    const long TrailerSize = 16;

    static bool FindTrailer(out long offset, out long size)
    {
        offset = 0; size = 0;
        try
        {
            string self = Application.ExecutablePath;
            using (FileStream f = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                long len = f.Length;
                int tailLen = (int)Math.Min(262144, len);
                f.Seek(len - tailLen, SeekOrigin.Begin);
                byte[] tail = new byte[tailLen];
                f.Read(tail, 0, tail.Length);
                for (int i = tail.Length - 24; i >= 0; i--)
                {
                    bool hit = true;
                    for (int k = 0; k < 8; k++) if (tail[i + k] != TrailerMagic[k]) { hit = false; break; }
                    if (!hit) continue;
                    long sz = BitConverter.ToInt64(tail, i + 8);
                    long payloadEnd = len - tailLen + i;
                    long start = payloadEnd - sz;
                    if (sz > 1024 && start > 0) { offset = start; size = sz; return true; }
                }
            }
        }
        catch { }
        return false;
    }

    static bool HasEmbeddedPayload()
    {
        long o, s;
        return FindTrailer(out o, out s);
    }

    static string MaterializePayload(string tmp, Action<string> report)
    {
        string dest = Path.Combine(tmp, "payload.7z");
        string self = Application.ExecutablePath;
        long offset, total;
        if (!FindTrailer(out offset, out total)) throw new Exception("安装数据缺失。");
        using (FileStream f = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.Read))
        using (FileStream outF = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            f.Seek(offset, SeekOrigin.Begin);
            byte[] buf = new byte[1 << 22];
            long done = 0;
            long nextReport = 0;
            while (done < total)
            {
                int n = (int)Math.Min(buf.Length, total - done);
                int read = f.Read(buf, 0, n);
                if (read <= 0) break;
                outF.Write(buf, 0, read);
                done += read;
                if (report != null && done >= nextReport)
                {
                    report("正在展开安装数据 " + (done * 100 / total) + "%");
                    nextReport += total / 20 + 1;
                }
            }
            if (done != total) throw new Exception("安装数据读取不完整，请重新获取安装包。");
        }
        return dest;
    }

    static void KillApp()
    {
        try
        {
            ProcessStartInfo p = new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "taskkill.exe"),
                "/IM Arca.exe /T /F");
            p.UseShellExecute = false; p.CreateNoWindow = true;
            Process.Start(p).WaitForExit();
        }
        catch { }
    }

    static void MakeShortcuts(string dir)
    {
        string exe = Path.Combine(dir, MainRel);
        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        string ps =
            "$w=New-Object -ComObject WScript.Shell;" +
            "foreach($p in @('" + Esc(Path.Combine(desktop, AppName + ".lnk")) + "','" + Esc(Path.Combine(programs, AppName + ".lnk")) + "')){" +
            "  $s=$w.CreateShortcut($p); $s.TargetPath='" + Esc(exe) + "'; $s.WorkingDirectory='" + Esc(Path.GetDirectoryName(exe)) + "';" +
            "  $s.IconLocation='" + Esc(exe) + ",0'; $s.Description='ARCA - everything in one window'; $s.Save(); }";
        RunPowershell(ps);
    }

    static void RemoveShortcuts()
    {
        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        try { if (File.Exists(Path.Combine(desktop, AppName + ".lnk"))) File.Delete(Path.Combine(desktop, AppName + ".lnk")); } catch { }
        try { if (File.Exists(Path.Combine(programs, AppName + ".lnk"))) File.Delete(Path.Combine(programs, AppName + ".lnk")); } catch { }
    }

    static string Esc(string s) { return s.Replace("'", "''"); }

    static void RunPowershell(string script)
    {
        string ps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
        ProcessStartInfo p = new ProcessStartInfo(ps, "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"" + script.Replace("\"", "\\\"") + "\"");
        p.UseShellExecute = false; p.CreateNoWindow = true;
        Process.Start(p).WaitForExit();
    }

    static void WriteUninstallRegistry(string dir)
    {
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\ARCA"))
        {
            k.SetValue("DisplayName", "ARCA");
            k.SetValue("DisplayVersion", AppVersion);
            k.SetValue("Publisher", "草履虫");
            k.SetValue("DisplayIcon", Path.Combine(dir, MainRel));
            k.SetValue("InstallLocation", dir);
            k.SetValue("UninstallString", "\"" + Path.Combine(dir, UninstName) + "\" --uninstall");
            k.SetValue("NoModify", 1, RegistryValueKind.DWord);
            k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            try { k.SetValue("EstimatedSize", 330000, RegistryValueKind.DWord); } catch { }
        }
    }

    static void Uninstall()
    {
        string dir = BaseDir;
        if (!silent)
        {
            string msg = "确定要卸载 ARCA 吗？\r\n\r\n程序目录：" + dir + "\r\n\r\n你的配置（%APPDATA%\\ARCA）会保留，如需彻底清理请安装后手动删除。";
            DialogResult r = MessageBox.Show(msg, "卸载 ARCA", MessageBoxButtons.OKCancel, MessageBoxIcon.Question);
            if (r != DialogResult.OK) return;
        }

        KillApp();
        RemoveShortcuts();
        try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\ARCA"); } catch { }

        string self = Application.ExecutablePath;
        string tmp = Path.Combine(Path.GetTempPath(), "arca-uninst-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".cmd");
        StringBuilder sb = new StringBuilder();
        sb.AppendLine("@echo off");
        sb.AppendLine("ping 127.0.0.1 -n 4 > nul");
        sb.AppendLine("rmdir /s /q \"" + dir + "\"");
        sb.AppendLine("del /f /q \"" + tmp + "\"");
        File.WriteAllText(tmp, sb.ToString(), Encoding.Default);
        ProcessStartInfo p = new ProcessStartInfo("cmd.exe", "/c \"" + tmp + "\"");
        p.UseShellExecute = false; p.CreateNoWindow = true;
        Process.Start(p);
        Application.Exit();
    }
}

class SetupForm : Form
{
    RichTextBox doc;
    CheckBox agree;
    Button next;
    Button cancel;
    TextBox pathBox;
    Label status;
    ProgressBar bar;
    int page = 0;
    Control[] page1, page2, page3;
    CheckBox runNow;
    Button finish;
    ComboBox langBox;
    Label fSub, fL2, fL2b, fL3;
    Button fBrowse, fInstall;

    const string EnNotice =
        "ARCA - Notice & Licenses\r\n\r\n" +
        "1. ARCA is a shell: it does not bundle the five recommended tools. Each tool is downloaded from its own GitHub repository when you click Download.\r\n" +
        "2. All third-party tools keep their original licenses; see THIRD-PARTY.md in the install directory.\r\n" +
        "3. Network access is required for tool downloads and the daily picks list. GitHub may be reached through public mirrors.\r\n" +
        "4. The software is provided \"as is\", without warranty of any kind. You are responsible for complying with local laws and the terms of each third-party project.\r\n" +
        "5. No personal data is collected. API keys you enter for Ponder are stored locally only.";

    public SetupForm()
    {
        Text = "ARCA 安装程序";
        ClientSize = new Size(760, 620);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        BackColor = Color.White;
        Font = new Font("Microsoft YaHei UI", 9f);

        Label logo = new Label();
        logo.Text = "A";
        logo.Font = new Font("Segoe UI", 26f, FontStyle.Bold);
        logo.ForeColor = Color.White;
        logo.BackColor = Color.FromArgb(18, 102, 72);
        logo.TextAlign = ContentAlignment.MiddleCenter;
        logo.SetBounds(28, 24, 46, 46);
        Controls.Add(logo);

        Label t = new Label();
        t.Text = "ARCA  " + Program_Ver();
        t.Font = new Font("Segoe UI", 16f, FontStyle.Bold);
        t.ForeColor = Color.FromArgb(18, 102, 72);
        t.SetBounds(88, 22, 470, 34);
        Controls.Add(t);

        langBox = new ComboBox();
        langBox.DropDownStyle = ComboBoxStyle.DropDownList;
        langBox.SetBounds(566, 24, 166, 26);
        langBox.Items.Add("简体中文");
        langBox.Items.Add("English");
        langBox.Items.Add("跟随系统 / Follow system");
        int li = 2;
        if (!string.IsNullOrEmpty(Program.InstallLang)) li = Program.InstallLang == "en" ? 1 : 0;
        langBox.SelectedIndex = li;
        langBox.SelectedIndexChanged += delegate
        {
            if (langBox.SelectedIndex == 0) Program.InstallLang = "zh-CN";
            else if (langBox.SelectedIndex == 1) Program.InstallLang = "en";
            else Program.InstallLang = "";
            ApplyLang();
        };
        Controls.Add(langBox);

        fSub = new Label();
        fSub.Text = "空壳式工具聚合 · 五个推荐工具按需从 GitHub 安装：LibreTV、Folia、Filee、OpenSpeedy、Pavise";
        fSub.ForeColor = Color.Gray;
        fSub.SetBounds(90, 54, 620, 20);
        Controls.Add(fSub);

        Panel line = new Panel();
        line.BackColor = Color.FromArgb(18, 102, 72);
        line.SetBounds(28, 84, 704, 2);
        Controls.Add(line);

        doc = new RichTextBox();
        doc.ReadOnly = true;
        doc.BorderStyle = BorderStyle.FixedSingle;
        doc.BackColor = Color.FromArgb(245, 248, 245);
        doc.SetBounds(28, 100, 704, 400);
        doc.Text = Program_Doc();
        Controls.Add(doc);

        agree = new CheckBox();
        agree.Text = "我已阅读并同意以上免责声明与许可证条款";
        agree.SetBounds(28, 512, 420, 24);
        agree.CheckedChanged += delegate { next.Enabled = agree.Checked; };
        Controls.Add(agree);

        next = new Button();
        next.Text = "下一步";
        next.SetBounds(600, 552, 132, 36);
        next.BackColor = Color.FromArgb(18, 102, 72);
        next.ForeColor = Color.White;
        next.FlatStyle = FlatStyle.Flat;
        next.Enabled = false;
        next.Click += delegate { GoPage2(); };
        Controls.Add(next);

        cancel = new Button();
        cancel.Text = "取消";
        cancel.SetBounds(470, 552, 110, 36);
        cancel.FlatStyle = FlatStyle.Flat;
        cancel.Click += delegate { Close(); };
        Controls.Add(cancel);

        // page 2
        fL2 = new Label();
        fL2.Text = "选择安装位置";
        fL2.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
        fL2.SetBounds(28, 108, 300, 26);
        fL2.Visible = false; Controls.Add(fL2);

        fL2b = new Label();
        fL2b.Text = "只装外壳本体（约 320 MB）。五个推荐工具默认不预装，装好后在总览页点「下载」从 GitHub 取，落在同一目录的 vendor 下。";
        fL2b.ForeColor = Color.Gray;
        fL2b.SetBounds(28, 134, 700, 20);
        fL2b.Visible = false; Controls.Add(fL2b);

        pathBox = new TextBox();
        pathBox.Text = Program_DefaultDir();
        pathBox.SetBounds(28, 168, 600, 28);
        pathBox.Visible = false; Controls.Add(pathBox);

        fBrowse = new Button();
        fBrowse.Text = "浏览…";
        fBrowse.SetBounds(636, 167, 96, 30);
        fBrowse.FlatStyle = FlatStyle.Flat;
        fBrowse.Visible = false;
        fBrowse.Click += delegate
        {
            FolderBrowserDialog f = new FolderBrowserDialog();
            f.SelectedPath = pathBox.Text;
            if (f.ShowDialog() == DialogResult.OK) pathBox.Text = f.SelectedPath;
        };
        Controls.Add(fBrowse);

        fInstall = new Button();
        fInstall.Text = "开始安装";
        fInstall.SetBounds(600, 552, 132, 36);
        fInstall.BackColor = Color.FromArgb(18, 102, 72);
        fInstall.ForeColor = Color.White;
        fInstall.FlatStyle = FlatStyle.Flat;
        fInstall.Visible = false;
        fInstall.Click += delegate { GoPage3(); };
        Controls.Add(fInstall);

        page2 = new Control[] { fL2, fL2b, pathBox, fBrowse, fInstall };

        // page 3
        fL3 = new Label();
        fL3.Text = "正在安装";
        fL3.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
        fL3.SetBounds(28, 108, 300, 26);
        fL3.Visible = false; Controls.Add(fL3);

        status = new Label();
        status.Text = "准备中…";
        status.SetBounds(28, 150, 700, 22);
        status.Visible = false; Controls.Add(status);

        bar = new ProgressBar();
        bar.Style = ProgressBarStyle.Marquee;
        bar.MarqueeAnimationSpeed = 30;
        bar.SetBounds(28, 180, 704, 16);
        bar.Visible = false; Controls.Add(bar);

        runNow = new CheckBox();
        runNow.Text = "安装完成后立即启动 ARCA";
        runNow.Checked = true;
        runNow.SetBounds(28, 512, 400, 24);
        runNow.Visible = false; Controls.Add(runNow);

        finish = new Button();
        finish.Text = "完成";
        finish.SetBounds(600, 552, 132, 36);
        finish.BackColor = Color.FromArgb(18, 102, 72);
        finish.ForeColor = Color.White;
        finish.FlatStyle = FlatStyle.Flat;
        finish.Visible = false;
        finish.Click += delegate { Finish(pathBox.Text); };
        Controls.Add(finish);

        page3 = new Control[] { fL3, status, bar, runNow, finish };

        ApplyLang();
    }

    void ApplyLang()
    {
        bool en = Program.InstallLang == "en";
        if (string.IsNullOrEmpty(Program.InstallLang))
            en = System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName != "zh";
        Text = en ? "ARCA Setup" : "ARCA 安装程序";
        fSub.Text = en
            ? "Shell-only aggregator · five recommended tools install on demand from GitHub: LibreTV, Folia, Filee, OpenSpeedy, Pavise"
            : "空壳式工具聚合 · 五个推荐工具按需从 GitHub 安装：LibreTV、Folia、Filee、OpenSpeedy、Pavise";
        doc.Text = en ? EnNotice : Program_Doc();
        agree.Text = en ? "I have read and accept the notice and license terms above" : "我已阅读并同意以上免责声明与许可证条款";
        next.Text = en ? "Next" : "下一步";
        cancel.Text = en ? "Cancel" : "取消";
        fL2.Text = en ? "Choose install location" : "选择安装位置";
        fL2b.Text = en
            ? "Shell only (about 320 MB). The five recommended tools are not preinstalled — download them from GitHub on the Overview page; they land under vendor in the same folder."
            : "只装外壳本体（约 320 MB）。五个推荐工具默认不预装，装好后在总览页点「下载」从 GitHub 取，落在同一目录的 vendor 下。";
        fBrowse.Text = en ? "Browse…" : "浏览…";
        fInstall.Text = en ? "Install" : "开始安装";
        fL3.Text = en ? "Installing" : "正在安装";
        if (page == 3 && !en) status.Text = "准备中…";
        if (page == 3 && en) status.Text = "Preparing…";
        runNow.Text = en ? "Launch ARCA when installation finishes" : "安装完成后立即启动 ARCA";
        finish.Text = en ? "Finish" : "完成";
    }

    static string Program_Ver() { return ProgramInfo.Version; }
    static string Program_DefaultDir() { return ProgramInfo.DefaultDir; }
    static string Program_Doc() { return ProgramInfo.Disclaimer; }

    void HidePage1()
    {
        doc.Visible = false; agree.Visible = false; next.Visible = false;
    }

    void GoPage2()
    {
        HidePage1();
        page = 2;
        foreach (Control c in page2) c.Visible = true;
        next.Enabled = true;
    }

    void GoPage3()
    {
        foreach (Control c in page2) c.Visible = false;
        foreach (Control c in page3) c.Visible = true;
        page = 3;
        cancel.Enabled = false;
        string dir = pathBox.Text.Trim();
        System.Threading.ThreadPool.QueueUserWorkItem(delegate
        {
            try
            {
                Program.DoInstall(dir, delegate (string s)
                {
                    try { BeginInvoke(new Action(delegate { status.Text = Program.Tr(s); })); } catch { }
                });
                try { BeginInvoke(new Action(delegate { bar.Style = ProgressBarStyle.Continuous; bar.Value = 100; status.Text = Program.Tr("安装完成。"); finish.Enabled = true; })); } catch { }
            }
            catch (Exception ex)
            {
                try { BeginInvoke(new Action(delegate { status.Text = (Program.InstallLang == "en" ? "Installation failed: " : "安装失败：") + ex.Message; })); } catch { }
            }
        });
        finish.Enabled = false;
    }

    void Finish(string dir)
    {
        if (runNow.Checked)
        {
            try
            {
                ProcessStartInfo p = new ProcessStartInfo(System.IO.Path.Combine(dir, @"Arca.exe"));
                p.WorkingDirectory = dir;
                p.UseShellExecute = true;
                Process.Start(p);
            }
            catch { }
        }
        Close();
    }
}

static class ProgramInfo
{
    public const string Version = "1.4.0";
    public static string DefaultDir
    {
        get { return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\ARCA"); }
    }
    public static string Disclaimer
    {
        get
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream s = asm.GetManifestResourceStream("disclaimer.txt"))
            {
                if (s == null) return "（免责声明缺失）";
                using (StreamReader r = new StreamReader(s, Encoding.UTF8)) return r.ReadToEnd();
            }
        }
    }
}



