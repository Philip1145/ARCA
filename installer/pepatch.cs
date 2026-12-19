using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class PePatch
{
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResource(string pFileName, bool bDeleteExistingResources);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool UpdateResource(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, int cbData);
    [DllImport("kernel32", SetLastError = true)]
    static extern bool EndUpdateResource(IntPtr hUpdate, bool fDiscard);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr LoadLibraryEx(string lpFileName, IntPtr hFile, uint dwFlags);
    [DllImport("kernel32", SetLastError = true)]
    static extern bool FreeLibrary(IntPtr hModule);

    delegate bool EnumResTypeProc(IntPtr hModule, IntPtr lpszType, IntPtr lParam);
    delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);
    delegate bool EnumResLangProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, ushort wIDLanguage, IntPtr lParam);

    [DllImport("kernel32", CharSet = CharSet.Unicode)]
    static extern bool EnumResourceTypes(IntPtr hModule, EnumResTypeProc lpfn, IntPtr lParam);
    [DllImport("kernel32", CharSet = CharSet.Unicode)]
    static extern bool EnumResourceNames(IntPtr hModule, IntPtr lpszType, EnumResNameProc lpfn, IntPtr lParam);
    [DllImport("kernel32", CharSet = CharSet.Unicode)]
    static extern bool EnumResourceLanguages(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, EnumResLangProc lpfn, IntPtr lParam);

    const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    const uint LOAD_LIBRARY_AS_IMAGE_RESOURCE = 0x00000020;
    static readonly IntPtr RT_ICON = new IntPtr(3);
    static readonly IntPtr RT_GROUP_ICON = new IntPtr(14);
    static readonly IntPtr RT_VERSION = new IntPtr(16);

    static List<Tuple<IntPtr, ushort>> Collect(string exe, IntPtr type)
    {
        var list = new List<Tuple<IntPtr, ushort>>();
        IntPtr mod = LoadLibraryEx(exe, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
        if (mod == IntPtr.Zero) throw new Exception("LoadLibraryEx failed " + Marshal.GetLastWin32Error());
        try
        {
            EnumResourceNames(mod, type, delegate (IntPtr h, IntPtr t, IntPtr name, IntPtr l)
            {
                EnumResourceLanguages(mod, t, name, delegate (IntPtr h2, IntPtr t2, IntPtr n2, ushort lang, IntPtr l2)
                {
                    list.Add(Tuple.Create(name, lang));
                    return true;
                }, IntPtr.Zero);
                return true;
            }, IntPtr.Zero);
        }
        finally { FreeLibrary(mod); }
        return list;
    }

    static void Align4(Stream s)
    {
        while (s.Length % 4 != 0) s.WriteByte(0);
    }

    static byte[] Node(string key, ushort valueLen, ushort type, byte[] value, byte[][] kids)
    {
        using (var ms = new MemoryStream())
        {
            var w = new BinaryWriter(ms);
            w.Write((ushort)0);
            w.Write(valueLen);
            w.Write(type);
            w.Write(Encoding.Unicode.GetBytes(key));
            w.Write((ushort)0);
            Align4(ms);
            if (value != null) { ms.Write(value, 0, value.Length); Align4(ms); }
            if (kids != null) foreach (var k in kids) { ms.Write(k, 0, k.Length); Align4(ms); }
            w.Flush();
            byte[] d = ms.ToArray();
            d[0] = (byte)(d.Length & 0xFF);
            d[1] = (byte)((d.Length >> 8) & 0xFF);
            return d;
        }
    }

    static byte[] U16(string s) { return Encoding.Unicode.GetBytes(s + "\0"); }

    static byte[] StrNode(string key, string val)
    {
        byte[] v = U16(val);
        return Node(key, (ushort)val.Length, (ushort)1, v, null);
    }

    static byte[] BuildVersion(string app, string desc, string company, string version)
    {
        var ffi = new byte[52];
        var w = new BinaryWriter(new MemoryStream(ffi));
        w.Write(0xFEEF04BDu);
        w.Write(0x00010000u);
        uint ms = (1u << 16) | 2u;
        w.Write(ms);
        w.Write(0u);
        w.Write(ms);
        w.Write(0u);
        w.Write(0x3Fu);
        w.Write(0u);
        w.Write(0x40004u);
        w.Write(1u);
        w.Write(0u);
        w.Write(0u);
        w.Write(0u);

        var strings = new byte[][] {
            StrNode("CompanyName", company),
            StrNode("FileDescription", desc),
            StrNode("FileVersion", version + ".0"),
            StrNode("InternalName", app),
            StrNode("OriginalFilename", app + ".exe"),
            StrNode("ProductName", app),
            StrNode("ProductVersion", version + ".0"),
            StrNode("LegalCopyright", "Copyright © 2026 " + company)
        };
        var table = Node("040904B0", 0, (ushort)1, null, strings);
        var sfi = Node("StringFileInfo", 0, (ushort)1, null, new byte[][] { table });

        var trans = new byte[4];
        BitConverter.GetBytes(0x040904B0u).CopyTo(trans, 0);
        var varChild = Node("Translation", 4, (ushort)0, trans, null);
        var vfi = Node("VarFileInfo", 0, (ushort)1, null, new byte[][] { varChild });

        return Node("VS_VERSION_INFO", 52, (ushort)0, ffi, new byte[][] { sfi, vfi });
    }

    static byte[] StripIco(string icoPath, out List<Tuple<int, int, byte[]>> images)
    {
        byte[] all = File.ReadAllBytes(icoPath);
        int count = BitConverter.ToUInt16(all, 4);
        images = new List<Tuple<int, int, byte[]>>();
        for (int i = 0; i < count; i++)
        {
            int off = 6 + i * 16;
            int w = all[off]; int h = all[off + 1];
            int bytes = BitConverter.ToInt32(all, off + 8);
            int dataOff = BitConverter.ToInt32(all, off + 12);
            byte[] data = new byte[bytes];
            Array.Copy(all, dataOff, data, 0, bytes);
            images.Add(Tuple.Create(w == 0 ? 256 : w, h == 0 ? 256 : h, data));
        }
        return all;
    }

    static int Main(string[] args)
    {
        if (args.Length < 2) { Console.WriteLine("usage: pepatch <exe> <ico>"); return 2; }
        string exe = Path.GetFullPath(args[0]);
        string ico = Path.GetFullPath(args[1]);

        var images = new List<Tuple<int, int, byte[]>>();
        StripIco(ico, out images);

        var oldGroups = Collect(exe, RT_GROUP_ICON);
        var oldIcons = Collect(exe, RT_ICON);

        IntPtr h = BeginUpdateResource(exe, false);
        if (h == IntPtr.Zero) { Console.WriteLine("BeginUpdateResource failed " + Marshal.GetLastWin32Error()); return 3; }

        foreach (var pair in oldGroups) UpdateResource(h, RT_GROUP_ICON, pair.Item1, pair.Item2, null, 0);
        foreach (var pair in oldIcons) UpdateResource(h, RT_ICON, pair.Item1, pair.Item2, null, 0);

        // 写新图标
        for (int i = 0; i < images.Count; i++)
        {
            var im = images[i];
            if (!UpdateResource(h, RT_ICON, new IntPtr(i + 1), 1033, im.Item3, im.Item3.Length))
            { Console.WriteLine("icon write fail " + i); }
        }
        // 组图标
        using (var ms = new MemoryStream())
        {
            var w = new BinaryWriter(ms);
            w.Write((ushort)0); w.Write((ushort)1); w.Write((ushort)images.Count);
            for (int i = 0; i < images.Count; i++)
            {
                var im = images[i];
                w.Write((byte)(im.Item1 >= 256 ? 0 : im.Item1));
                w.Write((byte)(im.Item2 >= 256 ? 0 : im.Item2));
                w.Write((byte)0); w.Write((byte)0);
                w.Write((ushort)1); w.Write((ushort)32);
                w.Write((uint)im.Item3.Length);
                w.Write((ushort)(i + 1));
            }
            w.Flush();
            byte[] grp = ms.ToArray();
            if (!UpdateResource(h, RT_GROUP_ICON, new IntPtr(1), 1033, grp, grp.Length))
                Console.WriteLine("group write fail");
        }

        // 版本信息
        byte[] ver = BuildVersion("ARCA", "ARCA", "草履虫", "1.4.0");
        if (!UpdateResource(h, RT_VERSION, new IntPtr(1), 1033, ver, ver.Length))
            Console.WriteLine("version write fail " + Marshal.GetLastWin32Error());

        if (!EndUpdateResource(h, false)) { Console.WriteLine("EndUpdateResource failed " + Marshal.GetLastWin32Error()); return 4; }

        var fvi = FileVersionInfo.GetVersionInfo(exe);
        Console.WriteLine("product=" + fvi.ProductName + " desc=" + fvi.FileDescription + " ver=" + fvi.FileVersion);
        return 0;
    }
}


