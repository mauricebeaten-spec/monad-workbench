# Monad Workbench 本机冷备与复验

[同批归档工具](../scripts/umi_cold_pair.py) · [主卷只读检查](../scripts/umi_ext4_check.py)

**日常先看最近验过的备份时间。** 本工具只做本机手动冷备，运行前确认工作台已正常退出，期间不要启动工作台。无需启动 WSL。不恢复旧库、不发消息、不改变推送归属，不进入 Obsidian 原库。旧的 C06.4 迁移副本始终单列。

## 在什么条件下运行

- 受信本机，正常使用的 Windows 身份，本地带 ACL 的固定盘，64 位 CPython 3.12.4 或以上。保留至少 6 GiB 可用物理内存和提交余量。压缩归档含内部批次标识上限为 512 MiB。CPU、内存或磁盘不足时先停。
- 不带 PG17 进程、旧 PID、工作台和侧车端口占用。其他测试库工作时也会拒绝，等待其正常退出。只在静止的源目录运行，不对活跃数据库做裸拷贝。不要为了让检查通过而删标记。
- 同一份密文包含指定的 1,536 MiB D362 主卷（Linux PG17、工作台存储、文档对象等）、Windows 侧车 PG17、集群绑定标记与状态目录。符合未完成写入命名的临时文件按原字节另计，绝不作为已提交业务恢复。外置旧快照、单独日志、应用密钥和 Obsidian 原件不参与。整卷可能含日志与空闲块历史资料，整份密文按最高私密级别保管。
- `05-ops/secrets` 仍独立管理。普通归档和普通复验不需要读取该目录。密文使用 [DPAPI 当前用户](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)保护。换机、重装或更换 Windows 账户后不能假定可解。离机副本和独立保管的可信摘要仍需另行验证。

## 只验已有备份

在工作台项目根目录运行。先从独立可信记录核对这次的文件名和密文 SHA-256，再把回执路径指向所需批次。仓内回执和密文在同一设备上，不能抵御两者同时被替换。脚本仅输出汇总。

```powershell
$python = 'python'
$tool = '.\05-ops\scripts\umi_cold_pair.py'
$file = '.\05-ops\backups\drill-reports\umi-cold-20261215T010053Z-dfbbf2d1a8bb.receipt.json'
$saved = Get-Content -LiteralPath $file -Encoding utf8 -Raw | ConvertFrom-Json
$wire = & $python -I -B -X utf8 $tool verify $saved.file $saved.sha256
if ($LASTEXITCODE -ne 0) { throw '验包失败，停止操作。' }
$checked = $wire | ConvertFrom-Json
foreach ($key in 'file','sha256','status','clusters','volume_bytes','files','directories','state_files','pending_files','tree_sha256','source_bytes') {
    if ($null -eq $checked.$key -or $checked.$key -cne $saved.$key) { throw '验包与回执不符。' }
}
$checked | Select-Object status,clusters,volume_bytes,state_files,pending_files
```

要查本机侧车密钥是否仍与包内 Windows 数据相符，可改用 `verify-local-binding`。它只在本机进程内打开固定的侧车密钥做 HMAC 匹配，不打印密钥。结果中的 `windows_binding_verified` 仅说明这一项，不证明 Linux 卷里的主人、任务时点和侧车完全一致。

## 新增冷备与回执

继续使用上面的 `$python` 和 `$tool`。在 PowerShell 7.2 或以上版本中执行。先确认主卷已正常卸载、WSL 发行版和本机工作台均退出，且没有并行冷备或写入任务。执行 `wsl.exe --list --running --quiet` 应无运行中的发行版。工具检查端口、进程、停机标记和两遍源内容，无法替你确认未来不会有人启动工作台。无法维持停机窗口就先等。

```powershell
if ($PSVersionTable.PSVersion -lt [version]'7.2' -or
    !(Test-Path -LiteralPath '.\05-ops\backups\drill-reports' -PathType Container)) {
    throw '先检查 PowerShell 版本和回执目录。'
}
$lines = @(& $python -I -B -S -X utf8 $tool capture)
if ($LASTEXITCODE -ne 0 -or $lines.Count -ne 1) { throw '采集未确认，先检查现场。' }
$first = $lines[0] | ConvertFrom-Json
if ($first.status -cne 'OFFLINE_PAIR' -or $first.clusters -ne 2) { throw '状态不符合，停止。' }
$bytes = [Text.Encoding]::ASCII.GetBytes($lines[0] + "`n")
$sum = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
$second = @(& $python -I -B -S -X utf8 $tool record $first.file $first.sha256 $sum)
if ($LASTEXITCODE -ne 0 -or $second.Count -ne 1 -or $second[0] -cne $lines[0]) {
    throw '登记未确认，检查本批密文和回执，不要重跑采集。'
}
$first | Select-Object status,clusters,volume_bytes,state_files,pending_files
```

- 采集和登记分别在两个进程中执行。`record` 校验新密文权限与摘要，用采集标准在内存解密检查，再和首个进程的原始汇总行比对。保留原样 ASCII 字段顺序、空格与一个换行符。校验一致才排他新建 `05-ops/backups/drill-reports/<同批>.receipt.json`。两项摘要用于核对，不是独立签名。
- 新密文和新回执创建时只授权本机文件所有者、系统与管理员。旧件权限不变，使用 `verify` 复验。普通采集和验包不主动写出明文副本，系统分页或故障转储仍可能留下内存内容。
- 中断、同名冲突或 `NEW_FILE_REQUIRES_INSPECTION` 时先核查当批密文、回执、`.partial.enc` 与 `.receipt.partial.json`。保留现场，不直接改名、覆盖或补造。仅在原始汇总可信、复查通过且确无当批回执及残留时，单独重试登记。
- 再确认工作台仍处于停机状态。用 `monad_recovery_audit.py --verify --compare-umi` 查 `umi_current`，区分密文与回执吻合、停机数据与最近备份一致、实际可恢复三个结论。保留 `umi` 旧镜像缺口。同盘备份不能替代异机恢复验证。

## 恢复边界

- [Linux 文件系统](https://docs.kernel.org/filesystems/ext4/super.html)使用固定 4 KiB 块、指定标签、描述符和受支持的目录布局。只校验必要的[元数据与 CRC](https://docs.kernel.org/filesystems/ext4/checksums.html)、[目录](https://docs.kernel.org/filesystems/ext4/directory.html)、[文件区段](https://docs.kernel.org/filesystems/ext4/ifork.html)、存储根和数据库身份。两套 PG17 复核控制文件、事务状态页长度、关系映射及检查点日志。定向检查不等于 fsck、全量事务重放或逐件打开附件。布局不匹配就拒绝，不改原卷。
- 所有者另行确定在隔离环境恢复时，须先备齐独立受信的密文摘要、隔离目标、本地身份与匹配密钥，禁用外联、自动同步和推送。明确选择 `verify-local-binding <文件名> <摘要> --stage-private-copy` 才会在 `06-runtime/umi-copy-<随机编号>` 新建私有明文副本。操作前确认剩余空间。工具不会切换正式路径、启动 WSL 或恢复推送角色，失败后按报告核查独立目录，不能将未完成副本投入使用。
- 后续仅在可写演练副本上按同版运行时检查 PG17 启动、最近一条已知记录、所属空间、跨台去敏回链、附件、任务增量和提醒归属。记录恢复时点、用时和差异。尚未得到这些证据前，不将本次副本标为整机可恢复。
