$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; "sid $sid user $env:USERNAME temp $env:TEMP interactive $([Environment]::UserInteractive)"
$s=[IO.File]::ReadAllText("$pwd\diag\folder.ps1")
foreach($base in $env:TEMP, "$pwd"){
 "=== $base"
 $f="$base\rtest"; New-Item -ItemType Directory -Force "$f\Image" | Out-Null; Set-Content "$f\Image\1.jpg" hello; Set-Content ("$f\Image\"+("v"*180)+".mp4") long
 $root=[IO.Path]::GetPathRoot($f)
 $id=[regex]::Match((mountvol $root /L),'\{[^}]+\}').Value
 Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\$id" -EA SilentlyContinue | fl MaxCapacity,NukeOnDelete
 "before:"; Get-ChildItem "$root`$Recycle.Bin" -Force -Recurse -EA SilentlyContinue | % FullName
 $enc=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($s))
 $in=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('"'+$f.Replace('\','\\')+'"'))
 $i=New-Object Diagnostics.ProcessStartInfo 'powershell.exe',"-NoProfile -NonInteractive -EncodedCommand $enc"
 $i.UseShellExecute=$false;$i.RedirectStandardInput=$true;$i.RedirectStandardOutput=$true
 $p=[Diagnostics.Process]::Start($i);$b=[Text.Encoding]::ASCII.GetBytes($in);$p.StandardInput.BaseStream.Write($b,0,$b.Length);$p.StandardInput.BaseStream.Close();"answer: "+$p.StandardOutput.ReadToEnd();$p.WaitForExit()
 "exists $(Test-Path $f)"; "after:"; Get-ChildItem "$root`$Recycle.Bin" -Force -Recurse -EA SilentlyContinue | % FullName
 Get-ChildItem "$root`$Recycle.Bin" -Force -Recurse -Filter '$I*' -EA SilentlyContinue | % { [Text.Encoding]::Unicode.GetString([IO.File]::ReadAllBytes($_.FullName),28,$_.Length-28) }
}
Get-ItemProperty "HKLM:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer","HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer","HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket" -EA SilentlyContinue | fl
