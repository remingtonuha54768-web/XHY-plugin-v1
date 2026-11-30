// Trusted Windows process owner. Business code never holds the Job handle.
// .NET Framework 4.x, C# 5; all process creation uses Win32 (no command shell).
using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;
using System.Security.AccessControl;
using System.Security.Principal;

class JobHost {
    const uint WAIT_TIMEOUT = 258, INFINITE = 0xffffffff;
    const uint SYNCHRONIZE = 0x00100000, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const int ERROR_INVALID_PARAMETER = 87;
    [StructLayout(LayoutKind.Sequential)] struct SA { public int size; public IntPtr descriptor; public int inherit; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct SI {
        public int cb; public string reserved, desktop, title; public uint x,y,xSize,ySize,xChars,yChars,fill,flags;
        public ushort show, reservedSize; public IntPtr reservedPtr, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct SIX { public SI si; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr process, thread; public uint pid, tid; }
    [StructLayout(LayoutKind.Sequential)] struct BASIC {
        public long processTime, jobTime; public uint flags; public UIntPtr minWork, maxWork; public uint processes; public UIntPtr affinity; public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct IO { public ulong r,w,o,rb,wb,ob; }
    [StructLayout(LayoutKind.Sequential)] struct EXT { public BASIC basic; public IO io; public UIntPtr processMemory, jobMemory, peakProcess, peakJob; }
    [StructLayout(LayoutKind.Sequential)] struct ACCOUNT { public long user,kernel,periodUser,periodKernel; public uint faults,total,active,terminated; }
    [StructLayout(LayoutKind.Sequential)] struct CPU { public uint flags, rate; }
    [StructLayout(LayoutKind.Sequential)] struct PORT { public IntPtr key, port; }
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr sa, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int cls,IntPtr data,uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int cls,out ACCOUNT data,uint size,IntPtr ret);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int cls,out EXT data,uint size,IntPtr ret);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int cls,out CPU data,uint size,IntPtr ret);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool result);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref SA sa,uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr h,uint mask,uint flags);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attr,IntPtr value,IntPtr size,IntPtr previous,IntPtr ret);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool CreateProcess(string exe,StringBuilder command,IntPtr psa,IntPtr tsa,bool inherit,uint flags,IntPtr env,string cwd,ref SIX startup,out PI info);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr process,out long creation,out long exit,out long kernel,out long user);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h,uint ms);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern uint SetErrorMode(uint mode);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateIoCompletionPort(IntPtr file,IntPtr port,IntPtr key,uint threads);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetQueuedCompletionStatus(IntPtr port,out uint bytes,out IntPtr key,out IntPtr overlapped,uint ms);

    static readonly object outputLock = new object();
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 2 * 1024 * 1024 };
    static volatile string stopReason;
    static IntPtr job;
    static long stdoutBytes, stderrBytes;
    static void Check(bool ok) { if (!ok) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); }
    static void Emit(object value) { lock(outputLock) { Console.Out.WriteLine(json.Serialize(value)); Console.Out.Flush(); } }
    static void Set<T>(int cls,T value) {
        int size=Marshal.SizeOf(typeof(T)); IntPtr p=Marshal.AllocHGlobal(size);
        try { Marshal.StructureToPtr(value,p,false); Check(SetInformationJobObject(job,cls,p,(uint)size)); } finally { Marshal.FreeHGlobal(p); }
    }
    static void Stop(string reason) { Interlocked.CompareExchange(ref stopReason,reason,null); }
    // Microsoft CRT argv quoting. No shell, expansion, or interpolated command language.
    static string Quote(string value) {
        if (value.IndexOf('\0')>=0) throw new Exception("NUL argument");
        StringBuilder b=new StringBuilder("\""); int slashes=0;
        foreach(char c in value) {
            if(c=='\\') { slashes++; continue; }
            if(c=='"') { b.Append('\\',slashes*2+1); b.Append(c); }
            else { b.Append('\\',slashes); b.Append(c); } slashes=0;
        }
        b.Append('\\',slashes*2); return b.Append('"').ToString();
    }
    static Thread Pump(IntPtr handle,string type,int budget) {
        Thread t=new Thread(()=> {
            try {
                using(var stream=new FileStream(new SafeFileHandle(handle,true),FileAccess.Read,8192,false)) {
                    byte[] buffer=new byte[8192]; int count;
                    while((count=stream.Read(buffer,0,buffer.Length))>0) {
                        long total=type=="stdout" ? Interlocked.Add(ref stdoutBytes,count) : Interlocked.Add(ref stderrBytes,count);
                        if(total>budget) { Stop(type=="stdout" ? "stdoutBudget" : "stderrBudget"); break; }
                        Emit(new { type=type, data=Convert.ToBase64String(buffer,0,count) });
                    }
                }
            } catch { Stop("transportClosed"); }
        }); t.IsBackground=true; t.Start(); return t;
    }
    static int Number(Dictionary<string,object> c,string key,int min,int max) {
        int v=Convert.ToInt32(c[key]); if(v<min||v>max) throw new Exception("Invalid budget"); return v;
    }
    static int IdentifyProcess(string[] argv) {
        int pid;
        if (!int.TryParse(argv[1],out pid) || pid<=0) { Emit(new {state="unknown"}); return 0; }
        IntPtr process=OpenProcess(SYNCHRONIZE|PROCESS_QUERY_LIMITED_INFORMATION,false,pid);
        if (process==IntPtr.Zero) {
            int error=Marshal.GetLastWin32Error();
            Emit(new {state=error==ERROR_INVALID_PARAMETER ? "exited" : "unknown"}); return 0;
        }
        try {
            uint wait=WaitForSingleObject(process,0);
            if (wait==0) { Emit(new {state="exited"}); return 0; }
            long creation,exit,kernel,user;
            if (wait!=WAIT_TIMEOUT || !GetProcessTimes(process,out creation,out exit,out kernel,out user)) {
                Emit(new {state="unknown"}); return 0;
            }
            // Keep the UTC tick format used in existing task and store lock records.
            string ticks=DateTime.FromFileTimeUtc(creation).Ticks.ToString(System.Globalization.CultureInfo.InvariantCulture);
            Emit(new {state=argv.Length==3 && argv[2]!=ticks ? "exited" : "alive",ticks=ticks}); return 0;
        } catch { Emit(new {state="unknown"}); return 0; }
        finally { CloseHandle(process); }
    }
    static int Main(string[] argv) {
        if(argv.Length==2 && argv[0]=="secure") {
            try {
                var acl=new DirectorySecurity(); acl.SetAccessRuleProtection(true,false);
                acl.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
                new DirectoryInfo(argv[1]).SetAccessControl(acl); return 0;
            } catch { return 1; }
        }
        if(argv.Length>=2 && argv[0]=="identity") return IdentifyProcess(argv);
        SetErrorMode(0x0001|0x0002|0x8000);
        // Detached guardians have redirected handles but no console; OutputEncoding's console API throws there.
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)) { AutoFlush=true });
        Console.SetIn(new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false)));
        IntPtr owner=IntPtr.Zero,port=IntPtr.Zero; PI child=new PI(); Mutex lease=null;
        string report=null; bool created=false, resumed=false; uint exitCode=259; string cleanup="unknown";
        int nativeError=0; List<uint> notifications=new List<uint>(); uint active=0; ulong peakMemory=0;
        Thread stdout=null,stderr=null; Stopwatch clock=Stopwatch.StartNew();
        try {
            if(argv.Length!=1) throw new Exception("Expected config file");
            if(new FileInfo(argv[0]).Length>1024*1024) throw new Exception("Config budget");
            var config=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(argv[0],Encoding.UTF8));
            report=(string)config["report"];
            int ownerPid=Number(config,"ownerPid",1,int.MaxValue), timeout=Number(config,"timeoutMs",1,86400000);
            int memory=Number(config,"memoryMiB",16,65536), processes=Number(config,"maxProcesses",1,128);
            int slots=Number(config,"maxParallel",1,128), cpu=Number(config,"cpuRate",1,10000);
            string leaseKey=(string)config["leaseKey"];
            if(!System.Text.RegularExpressions.Regex.IsMatch(leaseKey,"^[a-f0-9]{64}$")) throw new Exception("Invalid lease key");
            owner=OpenProcess(SYNCHRONIZE,false,ownerPid); Check(owner!=IntPtr.Zero);
            if(WaitForSingleObject(owner,0)!=WAIT_TIMEOUT) throw new Exception("Owner exited");
            for(int i=0;i<slots;i++) {
                var candidate=new Mutex(false,"Local\\XhyF2-"+leaseKey+"-"+i);
                bool taken=false; try { taken=candidate.WaitOne(0); } catch(AbandonedMutexException) { taken=true; }
                if(taken) { lease=candidate; break; } candidate.Dispose();
            }
            if(lease==null) { stopReason="parallelLimit"; throw new Exception("No invocation slot"); }
            job=CreateJobObject(IntPtr.Zero,null); Check(job!=IntPtr.Zero);
            var limits=new EXT(); limits.basic.flags=0x2000|0x200|0x8; // kill-on-close, Job memory, active-process limit
            limits.basic.processes=(uint)processes; limits.jobMemory=(UIntPtr)((ulong)memory*1024*1024);
            Set(9,limits); Set(15,new CPU {flags=1|4,rate=(uint)cpu});
            port=CreateIoCompletionPort(new IntPtr(-1),IntPtr.Zero,IntPtr.Zero,1); Check(port!=IntPtr.Zero);
            Set(7,new PORT {key=new IntPtr(1),port=port});
            EXT actual; Check(QueryInformationJobObject(job,9,out actual,(uint)Marshal.SizeOf(typeof(EXT)),IntPtr.Zero));
            if(actual.basic.flags!=limits.basic.flags||actual.basic.processes!=(uint)processes||actual.jobMemory!=limits.jobMemory) throw new Exception("Limits not applied");
            CPU actualCpu; Check(QueryInformationJobObject(job,15,out actualCpu,(uint)Marshal.SizeOf(typeof(CPU)),IntPtr.Zero));
            if(actualCpu.flags!=5 || actualCpu.rate!=(uint)cpu) throw new Exception("CPU limit not applied");
            SA sa=new SA {size=Marshal.SizeOf(typeof(SA)),inherit=1};
            IntPtr inputR=IntPtr.Zero,inputW=IntPtr.Zero,outputR=IntPtr.Zero,outputW=IntPtr.Zero,errorR=IntPtr.Zero,errorW=IntPtr.Zero;
            bool attrsInit=false,inputWOwned=false,outputROwned=false,errorROwned=false;
            try {
                Check(CreatePipe(out inputR,out inputW,ref sa,0)); inputWOwned=true;
                Check(CreatePipe(out outputR,out outputW,ref sa,0)); outputROwned=true;
                Check(CreatePipe(out errorR,out errorW,ref sa,0)); errorROwned=true;
                Check(SetHandleInformation(inputW,1,0)); Check(SetHandleInformation(outputR,1,0)); Check(SetHandleInformation(errorR,1,0));
                IntPtr size=IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
                IntPtr attrs=Marshal.AllocHGlobal(size),jobs=Marshal.AllocHGlobal(IntPtr.Size),handles=Marshal.AllocHGlobal(IntPtr.Size*3);
                IntPtr env=IntPtr.Zero;
                try {
                    Check(InitializeProcThreadAttributeList(attrs,2,0,ref size)); attrsInit=true;
                    Marshal.WriteIntPtr(jobs,job);
                    Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x2000D),jobs,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
                    Marshal.WriteIntPtr(handles,0,inputR); Marshal.WriteIntPtr(handles,IntPtr.Size,outputW); Marshal.WriteIntPtr(handles,IntPtr.Size*2,errorW);
                    Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero));
                    var variables=(Dictionary<string,object>)config["env"]; var keys=new List<string>(variables.Keys); keys.Sort(StringComparer.OrdinalIgnoreCase);
                    StringBuilder block=new StringBuilder(); foreach(string key in keys) {
                        string val=(string)variables[key]; if(key.IndexOfAny(new char[]{'\0','='})>=0||val.IndexOf('\0')>=0) throw new Exception("Invalid environment");
                        block.Append(key).Append('=').Append(val).Append('\0');
                    }
                    block.Append('\0'); env=Marshal.StringToHGlobalUni(block.ToString());
                    string exe=(string)config["executable"]; if(!Path.IsPathRooted(exe)) throw new Exception("Absolute executable required");
                    StringBuilder cmd=new StringBuilder(Quote(exe)); foreach(object arg in (System.Collections.ArrayList)config["args"]) cmd.Append(' ').Append(Quote((string)arg));
                    SIX startup=new SIX(); startup.si.cb=Marshal.SizeOf(typeof(SIX)); startup.si.flags=0x100; startup.si.input=inputR; startup.si.output=outputW; startup.si.error=errorW; startup.attributes=attrs;
                    // Job membership is assigned by the kernel during creation, before any thread executes.
                    Check(CreateProcess(exe,cmd,IntPtr.Zero,IntPtr.Zero,true,0x00080000|0x08000000|0x400|4,env,(string)config["cwd"],ref startup,out child)); created=true;
                } finally {
                    if(attrsInit) DeleteProcThreadAttributeList(attrs);
                    Marshal.FreeHGlobal(attrs); Marshal.FreeHGlobal(jobs); Marshal.FreeHGlobal(handles);
                    if(env!=IntPtr.Zero) Marshal.FreeHGlobal(env);
                    if(inputR!=IntPtr.Zero) { CloseHandle(inputR); inputR=IntPtr.Zero; }
                    if(outputW!=IntPtr.Zero) { CloseHandle(outputW); outputW=IntPtr.Zero; }
                    if(errorW!=IntPtr.Zero) { CloseHandle(errorW); errorW=IntPtr.Zero; }
                }
                bool member; Check(IsProcessInJob(child.process,job,out member)); if(!member) throw new Exception("Job membership missing");
                Emit(new { type="started",pid=child.pid,guardianPid=Process.GetCurrentProcess().Id,memoryMiB=memory,maxProcesses=processes,cpuRate=cpu,atomicJobAssignment=true });
                outputROwned=false; stdout=Pump(outputR,"stdout",8*1024*1024);
                errorROwned=false; stderr=Pump(errorR,"stderr",64*1024);
                inputWOwned=false; IntPtr localInputW=inputW;
                var commands=new Thread(()=> {
                    try {
                        using(var input=new FileStream(new SafeFileHandle(localInputW,true),FileAccess.Write,8192,false)) {
                            while(true) {
                                // Bounded read, including malformed input without a newline.
                                StringBuilder line=new StringBuilder(); int c;
                                while((c=Console.In.Read())>=0 && c!='\n') { if(line.Length>=1500000) throw new Exception(); line.Append((char)c); }
                                if(c<0) { Stop("ownerDisconnected"); return; }
                                var command=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(line.ToString());
                                if((string)command["type"]=="terminate") { Stop("terminated"); return; }
                                if((string)command["type"]!="write") throw new Exception();
                                byte[] data=Convert.FromBase64String((string)command["data"]); if(data.Length>1024*1024) throw new Exception();
                                input.Write(data,0,data.Length); input.Flush();
                            }
                        }
                    } catch { Stop("transportClosed"); }
                }); commands.IsBackground=true; commands.Start();
            } finally {
                if(inputR!=IntPtr.Zero) CloseHandle(inputR);
                if(outputW!=IntPtr.Zero) CloseHandle(outputW);
                if(errorW!=IntPtr.Zero) CloseHandle(errorW);
                if(inputWOwned && inputW!=IntPtr.Zero) CloseHandle(inputW);
                if(outputROwned && outputR!=IntPtr.Zero) CloseHandle(outputR);
                if(errorROwned && errorR!=IntPtr.Zero) CloseHandle(errorR);
            }
            if(WaitForSingleObject(owner,0)!=WAIT_TIMEOUT) { Stop("ownerExited"); }
            else { Check(ResumeThread(child.thread)!=uint.MaxValue); resumed=true; }
            while(stopReason==null && WaitForSingleObject(child.process,0)==WAIT_TIMEOUT) {
                uint message; IntPtr key,pid;
                if(GetQueuedCompletionStatus(port,out message,out key,out pid,20)) {
                    if(notifications.Count<128) notifications.Add(message);
                    if(message==3||message==9||message==10) Stop("resourceExceeded");
                }
                if(WaitForSingleObject(owner,0)!=WAIT_TIMEOUT) Stop("ownerExited");
                if(clock.ElapsedMilliseconds>=timeout) Stop("deadlineExceeded");
            }
        } catch(System.ComponentModel.Win32Exception e) { nativeError=e.NativeErrorCode; Stop("isolationUnavailable"); }
        catch { Stop("isolationUnavailable"); }
        finally {
            if(job!=IntPtr.Zero) {
                TerminateJobObject(job,0xe0000001); // Normal completion also reclaims all descendants.
                var end=Stopwatch.StartNew();
                while(end.ElapsedMilliseconds<5000) {
                    ACCOUNT accounting;
                    if(!QueryInformationJobObject(job,1,out accounting,(uint)Marshal.SizeOf(typeof(ACCOUNT)),IntPtr.Zero)) break;
                    active=accounting.active;
                    if(active==0) { cleanup="verified"; break; } Thread.Sleep(10);
                }
                EXT usage; if(QueryInformationJobObject(job,9,out usage,(uint)Marshal.SizeOf(typeof(EXT)),IntPtr.Zero)) peakMemory=usage.peakJob.ToUInt64();
                if(port!=IntPtr.Zero) {
                    uint message; IntPtr key,pid;
                    while(GetQueuedCompletionStatus(port,out message,out key,out pid,0)) {
                        if(notifications.Count<128) notifications.Add(message);
                        if(message==3||message==9||message==10) { if(stopReason==null) Stop("resourceExceeded"); }
                    }
                }
            } else if(!created) cleanup="not-started";
            if(created) { WaitForSingleObject(child.process,1000); GetExitCodeProcess(child.process,out exitCode); }
            if(stdout!=null && !stdout.Join(2000)) cleanup="unknown";
            if(stderr!=null && !stderr.Join(2000)) cleanup="unknown";
            if(child.thread!=IntPtr.Zero) CloseHandle(child.thread); if(child.process!=IntPtr.Zero) CloseHandle(child.process);
            if(job!=IntPtr.Zero) CloseHandle(job); if(port!=IntPtr.Zero) CloseHandle(port); if(owner!=IntPtr.Zero) CloseHandle(owner);
            if(lease!=null) { lease.ReleaseMutex(); lease.Dispose(); }
        }
        var result=new { type="exit",pid=child.pid,guardianPid=Process.GetCurrentProcess().Id,created=created,resumed=resumed,exitCode=exitCode,reason=stopReason,
            cleanupStatus=cleanup,activeProcesses=active,peakJobMemory=peakMemory,notifications=notifications,stdoutBytes=stdoutBytes,stderrBytes=stderrBytes,nativeError=nativeError };
        try {
            if(report!=null) {
                byte[] bytes=new UTF8Encoding(false).GetBytes(json.Serialize(result));
                using(var fs=new FileStream(report+".tmp",FileMode.Create,FileAccess.Write,FileShare.None)) { fs.Write(bytes,0,bytes.Length); fs.Flush(true); }
                File.Move(report+".tmp",report);
            }
        } catch { }
        try { Emit(result); } catch { }
        return created && cleanup=="verified" ? 0 : 1;
    }
}
