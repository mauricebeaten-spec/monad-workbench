$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
trap {
  $kind=$_.Exception.GetType().Name -replace '[^A-Za-z0-9]',''
  [Console]::Error.WriteLine(('C04_ENDPOINT_{0}_{1}' -f $kind,$_.InvocationInfo.ScriptLineNumber))
  exit 1
}
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..\..'))
$dir = Join-Path $repoRoot '05-ops\secrets'
$dest = Join-Path $dir 'umi-local-endpoints.json'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$sidType = [Security.Principal.SecurityIdentifier]
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$acl.SetOwner($me)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','Allow'))

function Assert-PrivateFile([string]$name) {
  $item = Get-Item -LiteralPath $name -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'C04_ENDPOINT_LINK'}
  $found = [IO.File]::GetAccessControl($name,[Security.AccessControl.AccessControlSections]'Owner,Access')
  $rules = @($found.GetAccessRules($true,$true,$sidType))
  if (!$found.AreAccessRulesProtected -or $found.GetOwner($sidType).Value -ne $me.Value -or
      $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $me.Value -or
      $rules[0].AccessControlType -ne 'Allow' -or $rules[0].IsInherited -or
      ($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -eq 0 -or
      ($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::WriteData) -eq 0) {throw 'C04_ENDPOINT_ACL'}
}

Assert-PrivateFile (Join-Path $dir 'umi-c02-shadow.env')
$utf8=[Text.UTF8Encoding]::new($false,$true)
$content=[Console]::In.ReadToEnd()
if ($content.Length -gt 2048 -or !$content.Length) {throw 'C04_ENDPOINT_INPUT'}
if ([IO.File]::Exists($dest)) {
  Assert-PrivateFile $dest
  if ([IO.File]::ReadAllText($dest,$utf8) -ceq $content) {exit 0}
}
$tmp=Join-Path $dir ('.umi-local-endpoints-'+[guid]::NewGuid().ToString('N')+'.tmp')
try {
  $stream=[IO.FileStream]::new($tmp,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::Write,
    [IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl)
  try {$bytes=$utf8.GetBytes($content);$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)} finally {$stream.Dispose()}
  Assert-PrivateFile $tmp
  if ([IO.File]::Exists($dest)) {
    Assert-PrivateFile $dest
    [IO.File]::Replace($tmp,$dest,[System.Management.Automation.Language.NullString]::Value)
  } else {[IO.File]::Move($tmp,$dest)}
  Assert-PrivateFile $dest
} finally {if ([IO.File]::Exists($tmp)) {[IO.File]::Delete($tmp)}}
