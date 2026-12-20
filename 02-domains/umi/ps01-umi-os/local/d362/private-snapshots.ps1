param([ValidateSet('qa','desktop')][string]$Mode)
$ErrorActionPreference = 'Stop'
$appRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$repoRoot = [IO.Path]::GetFullPath((Join-Path $appRoot '..\..\..'))
$base = if ($Mode -eq 'qa') { Join-Path $repoRoot '06-runtime\cache\umi-foundation' } else {
  Join-Path $appRoot '.local-c02-workbench'
}
$dir = Join-Path $base 'legacy-snapshots'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
for ($cursor = [IO.DirectoryInfo]::new($base); $cursor; $cursor = $cursor.Parent) {
  if (!$cursor.Exists -or ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'C063_SNAPSHOT_LOCATION' }
}
if (!(Test-Path -LiteralPath $dir)) {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true,$false)
  $acl.SetOwner($sid)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
  [void][IO.Directory]::CreateDirectory($dir,$acl)
}
$item = Get-Item -LiteralPath $dir -Force
$acl = [IO.Directory]::GetAccessControl($dir)
$rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
  !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or
  $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow' -or
  $rules[0].FileSystemRights -ne 'FullControl' -or $rules[0].InheritanceFlags -ne 'ContainerInherit,ObjectInherit') { throw 'C063_SNAPSHOT_DACL' }
