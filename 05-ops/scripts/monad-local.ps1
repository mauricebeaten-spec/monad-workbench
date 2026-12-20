# Windows PowerShell 5.1+ standalone launcher for Monad Workbench.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Assert-OrdinaryLocation([string]$Path, [bool]$Folder = $false) {
    $p = [IO.Path]::GetFullPath($Path)
    $mask = [IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Offline
    while ($p) {
        $attr = [IO.File]::GetAttributes($p)
        if (($attr -band $mask) -or ([bool]($attr -band [IO.FileAttributes]::Directory) -ne $Folder)) {
            throw "路径包含符号链接或云盘同步映射（如 OneDrive），请将仓库放在普通本地磁盘目录（如 D:\Monad-Workbench）：$Path"
        }
        $p = [IO.Path]::GetDirectoryName($p)
        $Folder = $true
    }
}

function Get-LocalNode {
    foreach ($part in ($env:Path -split ';')) {
        $dir = $part.Trim('"')
        if ($dir -cnotmatch '\A[A-Za-z]:\\') { continue }
        $file = [IO.Path]::Combine($dir, 'node.exe')
        if ([IO.File]::Exists($file)) {
            Assert-OrdinaryLocation $file
            return $file
        }
    }
    throw "未检测到 Node.js（需 Node.js 24.19+）。`n请先执行：winget install OpenJS.NodeJS 或前往 https://nodejs.org 下载安装后重新打开窗口。"
}

function Test-LocalPostgres17([string]$ProjectRoot) {
    $candidates = @(
        $env:UMI_PG_BIN,
        (Join-Path $ProjectRoot '06-runtime\cache\umi\pgsql\bin'),
        (Join-Path $ProjectRoot '06-runtime\cache\sq6\pgsql\bin'),
        'C:\Program Files\PostgreSQL\17\bin',
        'D:\Program Files\PostgreSQL\17\bin'
    )
    if ($env:USERPROFILE) {
        $candidates += (Join-Path $env:USERPROFILE 'scoop\apps\postgresql\current\bin')
    }
    $candidates += (($env:Path -split ';') | ForEach-Object { $_.Trim('"') } | Where-Object { $_ })
    foreach ($dir in $candidates) {
        if (-not $dir) { continue }
        if ([IO.File]::Exists((Join-Path $dir 'pg_ctl.exe')) -and [IO.File]::Exists((Join-Path $dir 'initdb.exe'))) {
            return $dir
        }
    }
    throw ("未检测到 Windows 版 PostgreSQL 17（需包含 initdb.exe 与 pg_ctl.exe）。`n" +
           "可选安装方式（任选其一）：`n" +
           "  1. 命令行安装：winget install PostgreSQL.PostgreSQL.17`n" +
           "  2. 便携版解压：将 PostgreSQL 17 二进制解压至 $ProjectRoot\06-runtime\cache\umi\pgsql\（使 bin 目录位于 pgsql\bin）`n" +
           "  3. 自定义路径：设置环境变量 UMI_PG_BIN 指向 PostgreSQL 17 的 bin 目录")
}

function Test-LocalWsl {
    $wslExe = Join-Path $env:SystemRoot 'System32\wsl.exe'
    if (-not [IO.File]::Exists($wslExe)) {
        throw "未检测到 WSL2 组件。请在管理员 PowerShell 中运行：wsl --install --no-distribution 并重启电脑后再试。"
    }
}

function Invoke-Pnpm([string]$NodeExe, [string]$WorkDir, [string]$CacheDir, [string[]]$PnpmArgs) {
    $nodeDir = [IO.Path]::GetDirectoryName($NodeExe)
    $pnpmCmd = $null
    foreach ($part in ($env:Path -split ';')) {
        $dir = $part.Trim('"')
        if ($dir -cnotmatch '\A[A-Za-z]:\\') { continue }
        $candidate = [IO.Path]::Combine($dir, 'pnpm.cmd')
        if ([IO.File]::Exists($candidate)) { $pnpmCmd = $candidate; break }
    }
    $corepackCmd = [IO.Path]::Combine($nodeDir, 'corepack.cmd')
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.UseShellExecute = $false
    $psi.WorkingDirectory = $WorkDir
    if ($pnpmCmd) {
        $psi.FileName = $pnpmCmd
        $psi.Arguments = ($PnpmArgs -join ' ')
    } elseif ([IO.File]::Exists($corepackCmd)) {
        $psi.FileName = $corepackCmd
        $psi.Arguments = 'pnpm ' + ($PnpmArgs -join ' ')
    } else {
        throw '未找到 pnpm 或 corepack，请先在终端执行 corepack enable 或 npm i -g pnpm。'
    }
    $psi.EnvironmentVariables['COREPACK_ENABLE_DOWNLOAD_PROMPT'] = '0'
    $psi.EnvironmentVariables['npm_config_cache'] = (Join-Path $CacheDir 'npm')
    $p = [Diagnostics.Process]::Start($psi)
    if (!$p) { throw '无法启动 pnpm 构建进程。' }
    try {
        $p.WaitForExit()
        if ($p.ExitCode -ne 0) { throw "前端依赖安装或编译失败（退出码 $($p.ExitCode)）。" }
    } finally {
        $p.Dispose()
    }
}

$allowedFlags = @('--open', '--no-open', '--isolated-browser', '--stop', '--status', '--serve')
$flags = @()
foreach ($arg in $args) {
    if ($arg -ceq 'Umi') { continue }
    if ($arg -notin $allowedFlags -or $arg -in $flags) {
        throw "不支持的启动参数：$arg（可选：--open, --no-open, --isolated-browser, --stop, --status）"
    }
    $flags += $arg.ToLowerInvariant()
}
if (!$flags.Count) { $flags += '--open' }

$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
Assert-OrdinaryLocation $project $true

$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($project))
if ($drive.AvailableFreeSpace -lt 256MB) {
    throw '当前磁盘剩余空间不足 256 MB，请先清理空间后再启动。'
}

$cacheRoot = Join-Path $project '06-runtime\cache\umi'
[IO.Directory]::CreateDirectory((Join-Path $cacheRoot 'npm')) | Out-Null
[IO.Directory]::CreateDirectory((Join-Path $cacheRoot 'tmp')) | Out-Null
Assert-OrdinaryLocation $cacheRoot $true

$appDir = Join-Path $project '02-domains\umi\ps01-umi-os'
$entryFile = Join-Path $appDir 'local\c02-start.mjs'
Assert-OrdinaryLocation $entryFile
$nodeExe = Get-LocalNode

if ('--stop' -notin $flags -and '--status' -notin $flags) {
    Test-LocalWsl
    [void](Test-LocalPostgres17 $project)
    $hasModules = [IO.Directory]::Exists((Join-Path $appDir 'node_modules\pg'))
    $hasDist = [IO.File]::Exists((Join-Path $appDir 'apps\web\dist\index.html'))
    if (!$hasModules) {
        Write-Host '首次运行：正在安装工作台依赖，请稍候（约 30-90 秒）...'
        Invoke-Pnpm $nodeExe $appDir $cacheRoot @('install')
    }
    if (!$hasDist) {
        Write-Host '首次运行：正在编译工作台前端界面，请稍候...'
        Invoke-Pnpm $nodeExe $appDir $cacheRoot @('run', 'build')
    }
}

$psi = [Diagnostics.ProcessStartInfo]::new()
$psi.UseShellExecute = $false
$psi.WorkingDirectory = $appDir
$psi.FileName = $nodeExe
$psi.Arguments = '"' + $entryFile + '" ' + ($flags -join ' ')

$vars = $psi.EnvironmentVariables
foreach ($name in 'NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE') { [void]$vars.Remove($name) }
$vars['NODE_DISABLE_COMPILE_CACHE'] = '1'
$vars['TSX_DISABLE_CACHE'] = '1'
$vars['npm_config_cache'] = Join-Path $cacheRoot 'npm'
$vars['TMP'] = Join-Path $cacheRoot 'tmp'
$vars['TEMP'] = Join-Path $cacheRoot 'tmp'
$vars['VITE_CJS_IGNORE_WARNING'] = 'true'

$child = [Diagnostics.Process]::Start($psi)
if (!$child) { throw '无法启动工作台进程。' }
try {
    $child.WaitForExit()
    exit $child.ExitCode
} finally {
    $child.Dispose()
}
