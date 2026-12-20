#requires -Version 5.1
[CmdletBinding()]
param([string]$FixtureRoot, [string]$FixtureDate)
$ErrorActionPreference='Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop') {throw 'SNAPSHOT_WINDOWS_POWERSHELL_51'}
$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')

$repoRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..\..'))
$day=[TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow,'China Standard Time').Date
if ($FixtureRoot) {
    $root=[IO.Path]::GetFullPath($FixtureRoot)
    $allowedPrefix=[IO.Path]::Combine($repoRoot,'06-runtime\cache\umi\vault-snapshot-tests') + '\'
    if (!$root.StartsWith($allowedPrefix,[StringComparison]::OrdinalIgnoreCase) -or ([IO.Path]::GetFileName($root) -notmatch '^[a-f0-9]{32}$')) {throw 'SNAPSHOT_FIXTURE_ROOT'}
    if ($FixtureDate) {$day=[DateTime]::ParseExact($FixtureDate,'yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)}
    $source=Join-Path $root 'vault'
    $store=Join-Path $root 'snapshots'
} else {
    if ($FixtureDate) {throw 'SNAPSHOT_FIXTURE_DATE'}
    $source=if ($env:UMI_NOTES_ROOT) {[IO.Path]::GetFullPath($env:UMI_NOTES_ROOT)} else {[IO.Path]::Combine($repoRoot,'04-vault\umi')}
    if (![IO.Directory]::Exists($source)) { exit 0 }
    $store=[IO.Path]::Combine($repoRoot,'06-runtime\cache\umi\obsidian-snapshots')
}
$who=[Security.Principal.WindowsIdentity]::GetCurrent().User
$utf8=[Text.UTF8Encoding]::new($false,$true)
function Ordinary([string]$file) {
    $attrs=[IO.File]::GetAttributes($file)
    if ($attrs -band [IO.FileAttributes]::ReparsePoint) {throw 'SNAPSHOT_LINK'}
}
function CheckTree([string]$dir) {
    while ($dir) {Ordinary $dir; $dir=[IO.Path]::GetDirectoryName($dir)}
}
function PrivateStore {
    $parent=[IO.Path]::GetDirectoryName($store)
    if (![IO.Directory]::Exists($parent)) { $null=[IO.Directory]::CreateDirectory($parent) }
    CheckTree $parent
    if (![IO.Directory]::Exists($store)) {
        $acl=[Security.AccessControl.DirectorySecurity]::new()
        $acl.SetOwner($who)
        $acl.SetAccessRuleProtection($true,$false)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        $null=[IO.Directory]::CreateDirectory($store,$acl)
    }
    Ordinary $store
    $acl=[IO.Directory]::GetAccessControl($store)
    $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $who -or $rules.Count -ne 1) {throw 'SNAPSHOT_ACL'}
    $rule=$rules[0]
    if ($rule.IdentityReference -ne $who -or $rule.AccessControlType -ne 'Allow' -or
        $rule.FileSystemRights -ne 'FullControl' -or [int]$rule.InheritanceFlags -ne 3 -or $rule.PropagationFlags -ne 'None') {throw 'SNAPSHOT_ACL'}
}
function Owned([string]$dir,[string]$expectedDate) {
    Ordinary $dir
    $manifest=Join-Path $dir 'manifest.json'
    if (![IO.File]::Exists($manifest)) {return $false}
    Ordinary $manifest
    try {$result=[IO.File]::ReadAllText($manifest,$utf8) | ConvertFrom-Json}
    catch [System.ArgumentException] {return $false}
    return $result.format -ceq 'umi-obsidian-snapshot-v1' -and $result.date -ceq $expectedDate -and $null -ne $result.files
}
function CheckRemoval([string]$dir) {
    Ordinary $dir
    foreach ($item in [IO.DirectoryInfo]::new($dir).EnumerateFileSystemInfos()) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'SNAPSHOT_LINK'}
        if ($item -is [IO.DirectoryInfo]) {CheckRemoval $item.FullName}
    }
}
# A marker written inside our private stage survives a crash during construction
# or pruning. Remove the marker last, so another launch can resume cleanup.
function Cleanup([string]$dir,[string]$tag) {
    $full=[IO.Path]::GetFullPath($dir)
    if ([IO.Path]::GetDirectoryName($full) -cne $store -or [IO.Path]::GetFileName($full) -cne $tag -or
        $tag -cnotmatch '^\.(pending|pruning)-[0-9a-f]{32}$') {throw 'SNAPSHOT_BOUNDARY'}
    Ordinary $full
    $marker=Join-Path $full '.snapshot-owner'
    if (![IO.File]::Exists($marker)) {return}
    Ordinary $marker
    if ([IO.File]::ReadAllText($marker,$utf8) -cne $tag.Substring($tag.IndexOf('-')+1)) {return}
    CheckRemoval $full
    foreach ($entry in [IO.DirectoryInfo]::new($full).EnumerateFileSystemInfos()) {
        if ($entry.Name -ceq '.snapshot-owner') {continue}
        if ($entry -is [IO.DirectoryInfo]) {[IO.Directory]::Delete($entry.FullName,$true)} else {[IO.File]::Delete($entry.FullName)}
    }
    [IO.File]::Delete($marker)
    [IO.Directory]::Delete($full)
}
PrivateStore
$date=$day.ToString('yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)
$lockFile=Join-Path $store '.snapshot.lock'
if ([IO.File]::Exists($lockFile)) {Ordinary $lockFile}
try {$lock=[IO.File]::Open($lockFile,'OpenOrCreate','ReadWrite','None')}
catch [IO.IOException] {
    if (($_.Exception.HResult -band 65535) -in 32,33) {return}
    throw
}
try {
    $dest=Join-Path $store $date
    $days=@()
    foreach ($d in [IO.DirectoryInfo]::new($store).EnumerateDirectories()) {
        if ($d.Name -cmatch '^\.(pending|pruning)-[0-9a-f]{32}$') {Cleanup $d.FullName $d.Name}
        elseif ($d.Name -cmatch '^\d{4}-\d\d-\d\d$') {$days+=$d}
    }
    if ([IO.Directory]::Exists($dest)) {
        if (!(Owned $dest $date)) {throw 'SNAPSHOT_UNOWNED'}
    } else {
        CheckTree $source
        $last=$null
        foreach ($d in ($days | Sort-Object Name -Descending)) {
            if ($d.Name -lt $date -and (Owned $d.FullName $d.Name)) {$last=$d.FullName;break}
        }
        if (!('VaultSnapshot' -as [type])) {
            Add-Type -Path (Join-Path $PSScriptRoot 'VaultSnapshot.cs') -ReferencedAssemblies System.Core,System.Web.Extensions
        }
        $id=[Guid]::NewGuid().ToString('N')
        $tag='.pending-'+$id
        $stage=Join-Path $store $tag
        $null=[IO.Directory]::CreateDirectory($stage)
        [IO.File]::WriteAllText((Join-Path $stage '.snapshot-owner'),$id,$utf8)
        try {
            [VaultSnapshot]::Build($source,$stage,$last,$date)
            [IO.Directory]::Move($stage,$dest)
        } finally {if ([IO.Directory]::Exists($stage)) {Cleanup $stage $tag}}
    }
    foreach ($d in $days) {
        $parsed=[DateTime]::MinValue
        if (![DateTime]::TryParseExact($d.Name,'yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture,'None',[ref]$parsed)) {continue}
        if ($parsed -ge $day.AddDays(-29) -or !(Owned $d.FullName $d.Name)) {continue}
        $marker=Join-Path $d.FullName '.snapshot-owner'
        if ([IO.File]::Exists($marker)) {
            Ordinary $marker
            $id=[IO.File]::ReadAllText($marker,$utf8)
            if ($id -cnotmatch '^[a-f0-9]{32}$') {throw 'SNAPSHOT_UNOWNED'}
        } else {
            $id=[Guid]::NewGuid().ToString('N')
            [IO.File]::WriteAllText($marker,$id,$utf8)
        }
        $tag='.pruning-'+$id
        $retired=Join-Path $store $tag
        [IO.Directory]::Move($d.FullName,$retired)
        Cleanup $retired $tag
    }
} finally {$lock.Dispose()}
