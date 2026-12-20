param([Parameter(Mandatory)][string]$LegacyWork)
$ErrorActionPreference = 'Stop'
$sourceRoot = (Resolve-Path -LiteralPath $LegacyWork).Path
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..\..'))
$cache = Join-Path $repoRoot '06-runtime\cache\umi-foundation\tools'
$pins = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'tools.json') | ConvertFrom-Json -AsHashtable
New-Item -ItemType Directory -Force -Path $cache | Out-Null
foreach ($file in $pins.Keys) {
    $folder = if ($file.StartsWith('node-')) { 'cloud-restore-resume-20261101-01' } else { 'p04-d211-sync-pull-admission-20261118-01' }
    $target = Join-Path $cache $file
    if (Test-Path -LiteralPath $target) {
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash -ne $pins[$file]) { throw "缓存校验失败 $file" }
        continue
    }
    $source = Join-Path (Join-Path $sourceRoot $folder) $file
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash -ne $pins[$file]) { throw "原离线工具校验失败 $file" }
    [IO.File]::Copy($source, $target, $false)
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash -ne $pins[$file]) { throw "复制校验失败 $file" }
}
Write-Output '四个离线工具均已核对。'
