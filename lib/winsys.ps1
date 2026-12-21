# Agent Lab: Windows system sampler (read-only, no admin rights, no modules to install).
# Started by lib/winsys.mjs (Node) and rust/src/winsys.rs (Rust) as one long-lived
#   powershell -NoProfile -NonInteractive -EncodedCommand <iex $env:ALAB_WIN_PS>
# only while a browser is connected. Every ALAB_WIN_EVERY ms (default 2000) it prints ONE line of
# JSON on stdout (parsed by parseWinSnap in web/shared/sysparse.mts and its Rust port):
#   {"v":1,"t":<unix ms>,"procs":[[pid,ppid,"name",cpu100ns,workingSetBytes,createdUnixMs],..],
#    "cmd":[[pid,"command line"],..], "disks":[..], "nics":[..], "cpu":{..}, "mem":{..}, "pf":[..],
#    "dimms":[..], "slots":N, "nv":"csv"|null, "nvApps":"csv"|null}
# A line "now" on stdin asks for a quick process-only line ({"quick":1,..}); end of stdin (the
# server went away) ends the loop. Command lines go to the server only (process matching), never
# to browsers. Processes come from NtQuerySystemInformation (one call, a few ms) via a small C#
# class; when Add-Type is not allowed it falls back to CIM Win32_Process.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$every = [int]$env:ALAB_WIN_EVERY
if ($every -lt 200) { $every = 2000 }

$cs = @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class AlabWin {
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int c, IntPtr b, int l, out int r);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int c, IntPtr b, int l, out int r);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int a, bool i, int p);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static Dictionary<string, string> cmdCache = new Dictionary<string, string>();
  public static void Esc(StringBuilder sb, string s) {
    sb.Append('"');
    foreach (char c in s ?? "") {
      if (c == '"' || c == '\\') sb.Append('\\').Append(c);
      else if (c < 0x20 || c > 0x7e) sb.Append("\\u").Append(((int)c).ToString("x4"));
      else sb.Append(c);
    }
    sb.Append('"');
  }
  static string Cmd(int pid) {
    IntPtr h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if (h == IntPtr.Zero) return null;
    IntPtr b = Marshal.AllocHGlobal(65536);
    try {
      int r;
      if (NtQueryInformationProcess(h, 60, b, 65536, out r) != 0) return null; // ProcessCommandLineInformation
      int l = Marshal.ReadInt16(b, 0) & 0xffff; IntPtr s = Marshal.ReadIntPtr(b, 8);
      return s == IntPtr.Zero ? "" : Marshal.PtrToStringUni(s, l / 2);
    } finally { Marshal.FreeHGlobal(b); CloseHandle(h); }
  }
  static bool Want(string n) { n = n.ToLowerInvariant(); return n == "node.exe" || n == "claude.exe"; }
  // "procs":[[pid,ppid,"name",cpu100ns,ws,createdMs],..],"cmd":[[pid,"cmd"],..]  (x64 / arm64 layout)
  public static string Snap() {
    int len = 1 << 20; IntPtr buf = IntPtr.Zero;
    for (int i = 0; i < 6; i++) {
      buf = Marshal.AllocHGlobal(len); int r;
      if (NtQuerySystemInformation(5, buf, len, out r) == 0) break;
      Marshal.FreeHGlobal(buf); buf = IntPtr.Zero; len = Math.Max(len * 2, r + 65536);
    }
    if (buf == IntPtr.Zero) return null;
    var rows = new List<long[]>(); var names = new List<string>();
    try {
      long off = 0;
      while (true) {
        IntPtr p = new IntPtr(buf.ToInt64() + off);
        int next = Marshal.ReadInt32(p, 0);
        long pid = Marshal.ReadIntPtr(p, 0x50).ToInt64();
        if (pid != 0) {
          int nl = Marshal.ReadInt16(p, 0x38) & 0xffff; IntPtr np = Marshal.ReadIntPtr(p, 0x40);
          long ct = Marshal.ReadInt64(p, 0x20);
          rows.Add(new long[] { pid, Marshal.ReadIntPtr(p, 0x58).ToInt64(), Marshal.ReadInt64(p, 0x28) + Marshal.ReadInt64(p, 0x30),
            Marshal.ReadIntPtr(p, 0x90).ToInt64(), ct > 0 ? (ct - 116444736000000000L) / 10000 : 0 });
          names.Add(np == IntPtr.Zero ? "" : Marshal.PtrToStringUni(np, nl / 2));
        }
        if (next == 0) break;
        off += next;
      }
    } finally { Marshal.FreeHGlobal(buf); }
    var sb = new StringBuilder(rows.Count * 48); var byPid = new Dictionary<long, int>();
    for (int i = 0; i < rows.Count; i++) byPid[rows[i][0]] = i;
    sb.Append("\"procs\":[");
    for (int i = 0; i < rows.Count; i++) {
      if (i > 0) sb.Append(',');
      sb.Append('[').Append(rows[i][0]).Append(',').Append(rows[i][1]).Append(','); Esc(sb, names[i]);
      sb.Append(',').Append(rows[i][2]).Append(',').Append(rows[i][3]).Append(',').Append(rows[i][4]).Append(']');
    }
    sb.Append("],\"cmd\":[");
    var live = new HashSet<string>(); bool first = true;
    for (int i = 0; i < rows.Count; i++) {
      int pi; bool parentWanted = byPid.TryGetValue(rows[i][1], out pi) && Want(names[pi]);
      if (!Want(names[i]) && !parentWanted) continue;
      string k = rows[i][0] + ":" + rows[i][4]; live.Add(k);
      string c;
      if (!cmdCache.TryGetValue(k, out c)) { c = Cmd((int)rows[i][0]); if (c != null && c.Length > 4000) c = c.Substring(0, 4000); cmdCache[k] = c; }
      if (c == null) continue;
      if (!first) sb.Append(','); first = false;
      sb.Append('[').Append(rows[i][0]).Append(','); Esc(sb, c); sb.Append(']');
    }
    sb.Append(']');
    if (cmdCache.Count > 2 * live.Count + 256) { var old = new List<string>(cmdCache.Keys); foreach (var k in old) if (!live.Contains(k)) cmdCache.Remove(k); }
    return sb.ToString();
  }
}
'@
$native = $false
if ([IntPtr]::Size -eq 8) { try { Add-Type -TypeDefinition $cs -Language CSharp -ErrorAction Stop; $native = $true } catch { $native = $false } }
$cim = $null
try { $cim = New-CimSession -ErrorAction Stop } catch { $cim = $null }
function Q($class, $ns = 'root/cimv2', $prop = $null) {
  $a = @{ ClassName = $class; Namespace = $ns; ErrorAction = 'SilentlyContinue' }
  if ($prop) { $a.Property = $prop }
  if ($cim) { $a.CimSession = $cim }
  Get-CimInstance @a
}
function J($v) { if ($null -eq $v) { 'null' } else { ConvertTo-Json -InputObject $v -Compress -Depth 4 } }
function S([string]$s) { $sb = New-Object Text.StringBuilder; if ($native) { [AlabWin]::Esc($sb, $s) } else { [void]$sb.Append((ConvertTo-Json -InputObject $s -Compress)) }; $sb.ToString() }
$epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
function NowMs { [long]([DateTime]::UtcNow - $epoch).TotalMilliseconds }

# Processes (+ command lines of node / claude and their direct children) as a JSON fragment.
$cmdCache = @{}
function ProcFrag {
  if ($native) { $f = [AlabWin]::Snap(); if ($f) { return $f } }
  $all = @(Q 'Win32_Process' 'root/cimv2' @('ProcessId', 'ParentProcessId', 'Name', 'KernelModeTime', 'UserModeTime', 'WorkingSetSize', 'CreationDate', 'CommandLine'))
  $names = @{}; foreach ($x in $all) { $names[[long]$x.ProcessId] = [string]$x.Name }
  $p = New-Object Collections.Generic.List[string]; $c = New-Object Collections.Generic.List[string]
  foreach ($x in $all) {
    $id = [long]$x.ProcessId; if ($id -eq 0) { continue }
    $cr = 0; if ($x.CreationDate) { $cr = [long]($x.CreationDate.ToUniversalTime() - $epoch).TotalMilliseconds }
    $p.Add("[$id,$([long]$x.ParentProcessId),$(S $x.Name),$([long]$x.KernelModeTime + [long]$x.UserModeTime),$([long]$x.WorkingSetSize),$cr]")
    $want = '^(node|claude)\.exe$'
    if (($x.Name -match $want -or $names[[long]$x.ParentProcessId] -match $want) -and $null -ne $x.CommandLine) {
      $cl = [string]$x.CommandLine; if ($cl.Length -gt 4000) { $cl = $cl.Substring(0, 4000) }
      $c.Add("[$id,$(S $cl)]")
    }
  }
  '"procs":[' + ($p -join ',') + '],"cmd":[' + ($c -join ',') + ']'
}

# Static parts, read once (memory slots, CPU model) or now and then (disk models, page files).
$cpuModel = $null
try { $cpuModel = ((Get-ItemProperty 'HKLM:\HARDWARE\DESCRIPTION\System\CentralProcessor\0').ProcessorNameString -replace '\s+', ' ').Trim() } catch {}
$dimms = @(Q 'Win32_PhysicalMemory' | ForEach-Object {
    [ordered]@{ loc = [string]$_.DeviceLocator; bank = [string]$_.BankLabel; size = [long]$_.Capacity; type = [int]$_.SMBIOSMemoryType;
      speed = [int]$_.Speed; conf = [int]$_.ConfiguredClockSpeed; maker = [string]$_.Manufacturer; part = [string]$_.PartNumber;
      rank = [int]$_.Attributes; mv = [int]$_.ConfiguredVoltage }
  })
$slots = 0; foreach ($a in @(Q 'Win32_PhysicalMemoryArray')) { $slots += [int]$a.MemoryDevices }
$nv = $null
$cmdNv = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
if ($cmdNv) { $nv = $cmdNv.Source } elseif (Test-Path "$env:SystemRoot\System32\nvidia-smi.exe") { $nv = "$env:SystemRoot\System32\nvidia-smi.exe" }
$nvMedia = $true
$diskInfo = @{}; $pf = @(); $mhz = $null; $nvApps = $null

$stdin = New-Object IO.StreamReader([Console]::OpenStandardInput())
$read = $stdin.ReadLineAsync()
function Out($line) { try { [Console]::Out.WriteLine($line); [Console]::Out.Flush(); $true } catch { $false } }

$tick = 0
while ($true) {
  $t0 = [Diagnostics.Stopwatch]::StartNew()
  $t = NowMs
  $procs = ProcFrag
  if ($tick % 30 -eq 0) {
    $diskInfo = @{}
    foreach ($d in @(Q 'MSFT_PhysicalDisk' 'root/Microsoft/Windows/Storage')) { $diskInfo[[string]$d.DeviceId] = @{ model = [string]$d.FriendlyName; bus = [int]$d.BusType; size = [long]$d.Size } }
    if (-not $diskInfo.Count) { foreach ($d in @(Q 'Win32_DiskDrive')) { $diskInfo[[string]$d.Index] = @{ model = [string]$d.Model; bus = 0; size = [long]$d.Size } } }
    $pf = @(Q 'Win32_PageFileUsage' | ForEach-Object { [ordered]@{ name = [string]$_.Name; size = [long]$_.AllocatedBaseSize; used = [long]$_.CurrentUsage } })
  }
  $disks = @(Q 'Win32_PerfRawData_PerfDisk_PhysicalDisk' | Where-Object { $_.Name -ne '_Total' } | ForEach-Object {
      $n = [string]$_.Name; $i = ($n -split ' ')[0]; $inf = $diskInfo[$i]
      [ordered]@{ id = $n; model = $(if ($inf) { $inf.model } else { $null }); bus = $(if ($inf) { $inf.bus } else { 0 }); size = $(if ($inf) { $inf.size } else { 0 });
        rb = [long]$_.DiskReadBytesPerSec; wb = [long]$_.DiskWriteBytesPerSec; ro = [long]$_.DiskReadsPerSec; wo = [long]$_.DiskWritesPerSec }
    })
  $nics = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.NetworkInterfaceType -ne 'Loopback' -and $_.NetworkInterfaceType -ne 'Tunnel' } | ForEach-Object {
      $s = $null; try { $s = $_.GetIPStatistics() } catch {}
      [ordered]@{ name = $_.Name; desc = $_.Description; type = [string]$_.NetworkInterfaceType; up = ([string]$_.OperationalStatus -eq 'Up'); speed = [long]$_.Speed;
        rx = $(if ($s) { [long]$s.BytesReceived } else { 0 }); tx = $(if ($s) { [long]$s.BytesSent } else { 0 }) }
    })
  $m = Q 'Win32_PerfRawData_PerfOS_Memory'
  $mem = $null
  if ($m) { $mem = [ordered]@{ standby = [long]$m.StandbyCacheCoreBytes + [long]$m.StandbyCacheNormalPriorityBytes + [long]$m.StandbyCacheReserveBytes; free = [long]$m.FreeAndZeroPageListBytes;
      modified = [long]$m.ModifiedPageListBytes; pool = [long]$m.PoolNonpagedBytes + [long]$m.PoolPagedResidentBytes; avail = [long]$m.AvailableBytes } }
  if ($tick % 5 -eq 0) {
    $pi = @(Q 'Win32_PerfFormattedData_Counters_ProcessorInformation' 'root/cimv2' @('Name', 'PercentProcessorPerformance', 'ProcessorFrequency') | Where-Object { $_.Name -match '^\d+,\d+$' } |
      Sort-Object { [int](($_.Name -split ',')[0]) }, { [int](($_.Name -split ',')[1]) })
    $mhz = @($pi | ForEach-Object { [int][Math]::Round([double]$_.ProcessorFrequency * [double]$_.PercentProcessorPerformance / 100) })
  }
  $nvOut = $null
  if ($nv -and $env:ALAB_NV_QUERY) {
    $q = if ($nvMedia) { $env:ALAB_NV_QUERY_MEDIA } else { $env:ALAB_NV_QUERY }
    $o = & $nv "--query-gpu=$q" '--format=csv,noheader,nounits' 2>$null
    if ($LASTEXITCODE -ne 0 -and $nvMedia) { $nvMedia = $false; $o = & $nv "--query-gpu=$($env:ALAB_NV_QUERY)" '--format=csv,noheader,nounits' 2>$null }
    if ($LASTEXITCODE -eq 0) { $nvOut = (@($o) -join "`n") }
    if ($tick % 3 -eq 0) { $a = & $nv "--query-compute-apps=$($env:ALAB_NV_APPS)" '--format=csv,noheader,nounits' 2>$null; $nvApps = $(if ($LASTEXITCODE -eq 0) { @($a) -join "`n" } else { $null }) }
  }
  $line = '{"v":1,"t":' + $t + ',' + $procs + ',"disks":' + (J $disks) + ',"nics":' + (J $nics) + ',"cpu":' + (J ([ordered]@{ model = $cpuModel; mhz = $mhz })) +
    ',"mem":' + (J $mem) + ',"pf":' + (J $pf) + ',"dimms":' + (J $dimms) + ',"slots":' + $slots + ',"nv":' + (J $nvOut) + ',"nvApps":' + (J $nvApps) + ',"native":' + $(if ($native) { 'true' } else { 'false' }) + '}'
  if (-not (Out $line)) { break }
  $tick++
  # wait for the next tick; a "now" line on stdin asks for a quick process snapshot meanwhile
  $quit = $false
  while ($true) {
    $left = $every - $t0.ElapsedMilliseconds
    if ($left -le 0) { break }
    if ($read.Wait([int]$left)) {
      $req = $read.Result
      if ($null -eq $req) { $quit = $true; break }
      if ($req.Trim() -eq 'now') { if (-not (Out ('{"v":1,"quick":1,"t":' + (NowMs) + ',' + (ProcFrag) + '}'))) { $quit = $true; break } }
      $read = $stdin.ReadLineAsync()
    }
  }
  if ($quit) { break }
}
