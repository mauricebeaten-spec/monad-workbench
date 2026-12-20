# Only new, owner-only local test material. Never open an existing file for write.
param([ValidateSet('umi-shadow','umi-c02-shadow','umi-c02-qa')][string]$Name='umi-shadow')
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))
$dir = Join-Path $repoRoot '05-ops\secrets'
[IO.Directory]::CreateDirectory($dir) | Out-Null
$path = Join-Path $dir ($Name + '.env')
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.SetOwner($me)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','Allow'))
$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$rng.Dispose()
$content = [Text.Encoding]::ASCII.GetBytes("UMI=" + [BitConverter]::ToString($bytes).Replace('-',''))
$stream = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write,
  [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $acl)
try { $stream.Write($content,0,$content.Length) } finally { $stream.Dispose() }
