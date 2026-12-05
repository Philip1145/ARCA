using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

static class Program
{
    const string AppName = "ARCA";

    [STAThread]
    static void Main(string[] args)
    {
        bool silent = false;
        foreach (string a in args)
        {
            string la = a.ToLowerInvariant();
            if (la == "/s" || la == "/silent" || la == "--silent") silent = true;
        }

        string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        if (!silent)
        {
            string msg = "确定要卸载 ARCA 吗？\r\n\r\n程序目录：" + dir +
                "\r\n\r\n配置（%APPDATA%\\ARCA）会保留，如需彻底清理请手动删除。";
            DialogResult r = MessageBox.Show(msg, "卸载 ARCA", MessageBoxButtons.OKCancel, MessageBoxIcon.Question);
            if (r != DialogResult.OK) return;
        }

        try
        {
            ProcessStartInfo p = new ProcessStartInfo("taskkill", "/IM Arca.exe /T /F");
            p.UseShellExecute = false; p.CreateNoWindow = true;
            Process.Start(p).WaitForExit();
        }
        catch { }

        try
        {
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            string pub = Environment.GetEnvironmentVariable("PUBLIC");
            if (pub != null) try { File.Delete(Path.Combine(pub, "Desktop", AppName + ".lnk")); } catch { }
            try { File.Delete(Path.Combine(desktop, AppName + ".lnk")); } catch { }
            try { File.Delete(Path.Combine(programs, AppName + ".lnk")); } catch { }
        }
        catch { }

        try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\ARCA"); } catch { }

        string cmd = Path.Combine(Path.GetTempPath(), "arca-uninst-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".cmd");
        StringBuilder sb = new StringBuilder();
        sb.AppendLine("@echo off");
        sb.AppendLine("ping 127.0.0.1 -n 5 > nul");
        sb.AppendLine("rmdir /s /q \"" + dir + "\" > nul 2>&1");
        sb.AppendLine("del /f /q \"" + cmd + "\" > nul 2>&1");
        File.WriteAllText(cmd, sb.ToString(), Encoding.Default);
        ProcessStartInfo cp = new ProcessStartInfo("cmd.exe", "/c \"" + cmd + "\"");
        cp.UseShellExecute = false; cp.CreateNoWindow = true;
        Process.Start(cp);
        Application.Exit();
    }
}
