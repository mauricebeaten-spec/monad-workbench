using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

public static class VaultSnapshot
{
    public sealed class Entry {
        public string path { get; set; }
        public long bytes { get; set; }
        public long modifiedUtcTicks { get; set; }
        public string sha256 { get; set; }
    }
    public sealed class Manifest {
        public string format { get; set; }
        public string date { get; set; }
        public long elapsedMs { get; set; }
        public string[] directories { get; set; }
        public Entry[] files { get; set; }
    }
    sealed class Tree {
        public readonly List<string> Dirs = new List<string>();
        public readonly List<Entry> Files = new List<Entry>();
    }
    // Open the actual object (including any reparse point) before reading it.
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,EntryPoint="CreateFileW")]
    static extern SafeFileHandle Open(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle,out FileInfoNative info);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,EntryPoint="GetFinalPathNameByHandleW")]
    static extern uint FinalPath(SafeFileHandle handle,StringBuilder path,uint length,uint flags);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,EntryPoint="CreateHardLinkW")]
    static extern bool Link(string dest,string existing,IntPtr reserved);
    [StructLayout(LayoutKind.Sequential)]
    struct FileInfoNative {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;
        public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;
    }
    const uint OpenReparse=0x00200000,Sequential=0x08000000,BackupSemantics=0x02000000;
    const int BufferSize=262144;
    static readonly StringComparer Names=StringComparer.Ordinal;
    static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
    static readonly SecurityIdentifier Current=WindowsIdentity.GetCurrent().User;
    static JavaScriptSerializer Json() {return new JavaScriptSerializer {MaxJsonLength=int.MaxValue};}
    static void Ordinary(FileAttributes a) {
        if ((a & FileAttributes.ReparsePoint)!=0) throw new IOException("SNAPSHOT_LINK");
    }
    static FileInfoNative Info(SafeFileHandle h) {
        FileInfoNative i;
        if (!GetFileInformationByHandle(h,out i)) throw new Win32Exception();
        Ordinary((FileAttributes)i.Attributes);
        return i;
    }
    static void CheckPath(SafeFileHandle h,string expected) {
        var name=new StringBuilder(Math.Max(512,expected.Length+16));
        uint count=FinalPath(h,name,(uint)name.Capacity,0);
        if(count==0 || count>=name.Capacity || !String.Equals(name.ToString(),@"\\?\"+expected,StringComparison.OrdinalIgnoreCase))
            throw new IOException("SNAPSHOT_PATH_CHANGED");
    }
    static bool PrivatePayload(string file) {
        var acl=File.GetAccessControl(file);
        if(!Current.Equals(acl.GetOwner(typeof(SecurityIdentifier)))) return false;
        foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier)))
            if(rule.AccessControlType==AccessControlType.Allow && !Current.Equals(rule.IdentityReference)) return false;
        return true;
    }
    static FileStream Read(string file, bool source) {
        var h=Open(file,0x80000000,1,IntPtr.Zero,3,OpenReparse|Sequential,IntPtr.Zero);
        if (h.IsInvalid) {int err=Marshal.GetLastWin32Error();h.Dispose();throw new Win32Exception(err);}
        try {
            var i=Info(h);
            if ((i.Attributes & 16)!=0 || source && i.Links!=1) throw new IOException("SNAPSHOT_FILE_LINK");
            CheckPath(h,file);
            return new FileStream(h,FileAccess.Read,BufferSize,false);
        } catch {h.Dispose();throw;}
    }
    // Keep each source directory pinned against rename/deletion through publication.
    static SafeFileHandle Pin(string dir) {
        var h=Open(dir,0x80,3,IntPtr.Zero,3,OpenReparse|BackupSemantics,IntPtr.Zero);
        if (h.IsInvalid) {int err=Marshal.GetLastWin32Error();h.Dispose();throw new Win32Exception(err);}
        try {if ((Info(h).Attributes & 16)==0) throw new IOException("SNAPSHOT_DIRECTORY");CheckPath(h,dir);return h;}
        catch {h.Dispose();throw;}
    }
    static void Visit(string root,string rel,Tree tree,List<SafeFileHandle> pins) {
        var here=new DirectoryInfo(Path.Combine(root,rel));
        if (pins!=null) pins.Add(Pin(here.FullName));
        foreach(var item in here.EnumerateFileSystemInfos()) {
            Ordinary(item.Attributes);
            var name=Path.Combine(rel,item.Name);
            var child=item as DirectoryInfo;
            if (child!=null) {tree.Dirs.Add(name);Visit(root,name,tree,pins);}
            else tree.Files.Add(new Entry {path=name,bytes=((FileInfo)item).Length,modifiedUtcTicks=item.LastWriteTimeUtc.Ticks});
        }
    }
    static void Match(FileInfoNative i,Entry entry) {
        long length=((long)i.SizeHigh<<32)|i.SizeLow;
        long ft=((long)i.Written.dwHighDateTime<<32)|(uint)i.Written.dwLowDateTime;
        if (i.Links!=1 || length!=entry.bytes || DateTime.FromFileTimeUtc(ft).Ticks!=entry.modifiedUtcTicks)
            throw new IOException("SNAPSHOT_CHANGED");
    }
    static string StreamHash(Stream input,Stream output,byte[] buffer) {
        using(var hash=new SHA256Cng()) {
            int n;
            while ((n=input.Read(buffer,0,buffer.Length))!=0) {
                hash.TransformBlock(buffer,0,n,buffer,0);
                if(output!=null) output.Write(buffer,0,n);
            }
            hash.TransformFinalBlock(buffer,0,0);
            return BitConverter.ToString(hash.Hash).Replace("-","");
        }
    }
    static void Copy(Entry entry,string source,string payload,string priorRoot,
                     IDictionary<string,Entry> previous,byte[] buffer) {
        var dest=Path.Combine(payload,entry.path);
        using(var src=Read(Path.Combine(source,entry.path),true)) {
            Match(Info(src.SafeFileHandle),entry);
            Entry old;
            if(previous.TryGetValue(entry.path,out old) && old.bytes==entry.bytes) {
                entry.sha256=StreamHash(src,null,buffer);
                Match(Info(src.SafeFileHandle),entry);
                if(String.Equals(entry.sha256,old.sha256,StringComparison.OrdinalIgnoreCase)) {
                    var candidate=Path.Combine(priorRoot,entry.path);
                    // Read validates the resolved path. Check file privacy and its
                    // actual bytes before sharing an inode between retained days.
                    if(File.Exists(candidate)) using(var last=Read(candidate,false)) {
                        if(last.Length==entry.bytes && PrivatePayload(candidate) &&
                           StreamHash(last,null,buffer)==entry.sha256 && Link(dest,candidate,IntPtr.Zero)) return;
                    }
                }
                src.Position=0;
            }
            using(var output=new FileStream(dest,FileMode.CreateNew,FileAccess.Write,FileShare.None,BufferSize,FileOptions.SequentialScan)) {
                entry.sha256=StreamHash(src,output,buffer);
            }
            Match(Info(src.SafeFileHandle),entry);
        }
        using(var copied=Read(dest,false))
            if(copied.Length!=entry.bytes || StreamHash(copied,null,buffer)!=entry.sha256) throw new IOException("SNAPSHOT_COPY_DIGEST");
    }
    public static void Build(string source,string stage,string prior,string date) {
        var watch=Stopwatch.StartNew();
        var tree=new Tree();
        var pins=new List<SafeFileHandle>();
        var previous=new Dictionary<string,Entry>(Names);
        var priorRoot=String.IsNullOrEmpty(prior)?null:Path.Combine(prior,"vault");
        try {
            Visit(source,"",tree,pins);
            if(priorRoot!=null) {
                var manifest=Json().Deserialize<Manifest>(File.ReadAllText(Path.Combine(prior,"manifest.json"),Utf8));
                foreach(var e in manifest.files) previous.Add(e.path,e);
            }
            var payload=Directory.CreateDirectory(Path.Combine(stage,"vault")).FullName;
            foreach(var d in tree.Dirs) Directory.CreateDirectory(Path.Combine(payload,d));
            var opts=new ParallelOptions {MaxDegreeOfParallelism=Math.Min(8,Math.Max(2,Environment.ProcessorCount))};
            Parallel.ForEach(tree.Files.OrderByDescending(f=>f.bytes),opts,()=>new byte[BufferSize],
                (entry,loop,buffer)=>{Copy(entry,source,payload,priorRoot,previous,buffer);return buffer;},buffer=>{});
            var after=new Tree();
            Visit(source,"",after,null);
            var files=tree.Files.OrderBy(f=>f.path,Names).ToArray();
            var checkedFiles=after.Files.OrderBy(f=>f.path,Names).ToArray();
            var dirs=tree.Dirs.OrderBy(n=>n,Names).ToArray();
            if(!dirs.SequenceEqual(after.Dirs.OrderBy(n=>n,Names)) || files.Length!=checkedFiles.Length)
                throw new IOException("SNAPSHOT_CHANGED");
            for(int i=0;i<files.Length;i++) {
                var a=files[i];var b=checkedFiles[i];
                if(a.path!=b.path || a.bytes!=b.bytes || a.modifiedUtcTicks!=b.modifiedUtcTicks) throw new IOException("SNAPSHOT_CHANGED");
            }
            var receipt=new Manifest {format="umi-obsidian-snapshot-v1",date=date,elapsedMs=watch.ElapsedMilliseconds,directories=dirs,files=files};
            var bytes=Utf8.GetBytes(Json().Serialize(receipt));
            using(var file=new FileStream(Path.Combine(stage,"manifest.json"),FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                file.Write(bytes,0,bytes.Length);file.Flush(true);
            }
        } finally {foreach(var p in pins) p.Dispose();}
    }
}
