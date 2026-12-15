$ErrorActionPreference = 'Stop'
try {
$p = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())))
$item = Get-Item -LiteralPath $p -Force
if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { 'failed'; exit }
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class Bin {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Op { public IntPtr hwnd; public uint func; public string from; public string to; public ushort flags; [MarshalAs(UnmanagedType.Bool)] public bool aborted; public IntPtr maps; public string title; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperationW(ref Op op);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetVolumePathNameW(string path, StringBuilder root, uint size);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetVolumeNameForVolumeMountPointW(string root, StringBuilder name, uint size);
  public static string Root(string path) { var b = new StringBuilder(1024); return GetVolumePathNameW(path, b, 1024) ? b.ToString() : null; }
  public static string Volume(string root) { var b = new StringBuilder(100); return GetVolumeNameForVolumeMountPointW(root, b, 100) ? b.ToString() : null; }
  public static bool Recycle(string path) { var op = new Op { func = 3, from = path + "\0\0", flags = 0x40 | 0x10 | 0x4 | 0x400 }; return SHFileOperationW(ref op) == 0 && !op.aborted; }
}
'@
$root = [Bin]::Root($p)
if (-not $root) { 'no-bin'; exit }
$volume = [Bin]::Volume($root)
if (-not $volume -or (New-Object IO.DriveInfo $root).DriveType -ne 'Fixed') { 'no-bin'; exit }
foreach ($hive in 'HKCU:', 'HKLM:') {
  $policy = Get-ItemProperty -LiteralPath "$hive\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer" -ErrorAction SilentlyContinue
  if ($policy -and $policy.NoRecycleFiles -eq 1) { 'no-bin'; exit }
}
$id = [regex]::Match($volume, '\{[^}]+\}').Value
$bin = Get-ItemProperty -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\$id" -ErrorAction SilentlyContinue
if ($bin -and $bin.NukeOnDelete -eq 1) { 'no-bin'; exit }
$room = if ($bin -and $null -ne $bin.MaxCapacity) { [int64]$bin.MaxCapacity * 1MB } else { [int64]((New-Object IO.DriveInfo $root).TotalSize * 0.05) }
$size = [int64]0
foreach ($file in $item.EnumerateFiles('*', [IO.SearchOption]::AllDirectories)) { $size += $file.Length }
if ($size -ge $room) { 'too-big'; exit }
if ([Bin]::Recycle($item.FullName) -and -not (Test-Path -LiteralPath $p)) { 'ok' } else { 'failed' }
} catch { 'failed'; [Console]::Error.WriteLine($_) }