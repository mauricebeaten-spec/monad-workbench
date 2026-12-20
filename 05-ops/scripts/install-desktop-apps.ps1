[CmdletBinding()]
param([switch]$RuntimeOnly)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$source = Join-Path $root '01-kernel\desktop-launcher'
$out = Join-Path $root '06-runtime\desktop-apps'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'

[IO.Directory]::CreateDirectory($out) | Out-Null
$stage = Join-Path $out ('build-' + [guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($stage) | Out-Null
try {
    $icoLib = Join-Path $stage 'Icons.dll'
    & $csc '/nologo' '/target:library' "/out:$icoLib" '/r:System.Drawing.dll' (Join-Path $source 'Icons.cs')
    if ($LASTEXITCODE -ne 0) { throw '桌面图标生成器编译失败。' }
    $icons = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($icoLib)).GetType('Monad.Desktop.Icons')
    $iconPath = Join-Path $stage 'UmiDesktop.ico'
    $icons::Save([string]$iconPath)

    $exePath = Join-Path $stage 'UmiDesktop.exe'
    & $csc '/nologo' '/warnaserror+' '/optimize+' '/utf8output' '/codepage:65001' '/platform:x64' '/target:winexe' "/win32icon:$iconPath" "/win32manifest:$(Join-Path $source 'app.manifest')" "/out:$exePath" '/r:System.Windows.Forms.dll' '/r:System.Drawing.dll' (Join-Path $source 'Program.cs')
    if ($LASTEXITCODE -ne 0) { throw 'UmiDesktop 原生编译失败。' }

    Copy-Item -LiteralPath $iconPath -Destination (Join-Path $out 'UmiDesktop.ico') -Force
    Copy-Item -LiteralPath $exePath -Destination (Join-Path $out 'UmiDesktop.exe') -Force

    if (!$RuntimeOnly) {
        $shell = New-Object -ComObject WScript.Shell
        $desktop = [Environment]::GetFolderPath('Desktop')
        if ($desktop) {
            $lnk = $shell.CreateShortcut((Join-Path $desktop 'Monad Workbench.lnk'))
            $lnk.TargetPath = Join-Path $out 'UmiDesktop.exe'
            $lnk.WorkingDirectory = $out
            $lnk.IconLocation = "$(Join-Path $out 'UmiDesktop.ico'),0"
            $lnk.Description = 'Monad Workbench'
            $lnk.Save()
        }
    }
} finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
Write-Output 'Monad Workbench 桌面启动器已编译完成。'
