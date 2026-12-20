# [1] 工作台 · 关库备份的页头复验

**先选要回答的问题。** 已经有一份个人台备份时，用本工具检查主卷和侧车。只查旧批次时选 `verify-archive`。还想核对是否与当前静止文件匹配，才选 `verify-current`。需要创建新备份或另核绑定时，见[冷备手册](UMI_COLD_PAIR.md)。

## 准备

- 在受信任的 Windows 本机使用制作备份时的 Windows 身份和受信的 64 位 CPython 3.12.4 或以上版本。检查前关闭无关耗内存的任务。工具要求至少 6 GiB 可用物理内存及提交余量，检查期间仍可能因其他负载中止。
- 先取得单独保管的密文文件名、密文 SHA-256 和原始回执 SHA-256。两个摘要均为 64 位小写十六进制。仅有来源不明的文件时，不能直接重算摘要假作原始记录。仓内记录与原件可能同时被替换。
- 仅适用受限权限的本机冷备。要求原始规范化回执逐字节相符，旧格式、权限或换行差异均可能导致拒绝。保留旧件。不要重编码、修改访问权限或补造回执。
- 程序不接受路径、应用密钥或数据库口令。只在 `05-ops/backups` 和其 `drill-reports` 下寻找指定两件。原有独立密钥、笔记库、其他域和外部存储均不参与。不会启动 WSL、挂载镜像、监听端口、解包到磁盘或发送消息。系统分页、休眠与转储由 Windows 管理。

## 只读操作

在项目根目录打开 PowerShell，先确认 `python` 为上述可信解释器。每次只检查一批。

```powershell
$tool = '.\05-ops\scripts\verify_umi_pair.py'
$archive = Read-Host '可信记录中的工作台 .enc 文件名，不含目录'
$encrypted = Read-Host '可信记录中的密文 SHA-256'
$receipt = Read-Host '可信记录中的回执 SHA-256'
& python -I -B -S -X utf8 $tool verify-archive $archive $encrypted $receipt
if ($LASTEXITCODE -ne 0) { throw '未验证该备份，请保留原件并查明原因' }
```

如需比对当前源，先确认工作台及侧车正常退出、主卷已卸载、没有其他 PostgreSQL 进程或临时维护任务。确保期间无人重新开台或写入。不要结束进程、删 PID 或重置日志。保留上一段的变量，再执行下面两行。

```powershell
& python -I -B -S -X utf8 $tool verify-current $archive $encrypted $receipt
if ($LASTEXITCODE -ne 0) { throw '当前比对未通过，请保留全部版本' }
```

| 结果 | 可以确认 | 建议动作 |
|---|---|---|
| `ARCHIVE_ONLY`，退出码 0 | 这一批密文、回执与下述有限检查一致。没有比对日常文件 | 继续按需核对时效 |
| `CURRENT_MATCH`，退出码 0 | 两轮内容摘要及多次目录采样与这一批一致 | 记下核对时间。仅对静止源的采样负责 |
| `CURRENT_DIFFERS` | 当前源摘要和原始回执记载不同。此时本次可能尚未验证包内页头 | 核实新写入，另验历史包，必要时新增同批冷备 |
| `SOURCE_CHANGED`、`PID_MARKER_PRESENT` 或 `APPLICATION_BUSY` | 状态变化或无法确认静止 | 办公结束、正常退出后重新判断 |
| 其他错误、退出码 2 或中断 | 该项没有完整结论 | 先核对批次、身份、软件版本、资源与布局。切勿回写原卷 |

## 看到通过仍要注意

1. 只覆盖这套 1,536 MiB D362 主卷及同批 Windows 侧车。复用原有的卷标、配置标识、集群身份、映射、正常关库、检查点记录和状态目录检查。中断文件保留计数，不能当作已完成事项。不会检查另存的绑定密钥。
2. `checked_pages` 统计通过普通关系页头检查的非零页。`zero_pages` 单列整页为零的数量，不能凭它判断某张表正常。检查页边界、标志及布局，不验证行语义、索引、页校验和或附件可打开性。Linux 检查指定关系、控制文件和日志之间的数据块重用，不覆盖其他文件或所有文件系统元数据。ext4 读取器不支持的布局和单件超过 32 MiB 等情况可能被拒绝，仅据此不能判断原件损坏。
3. `wal_segments` 是已核对名称、时间线和长度的标准日志段数。另查检查点所在段首及该页保留标志、检查点之后的日志尾部。更早的日志段未逐条验证。详见 [PG17 内部标志定义](https://github.com/postgres/postgres/blob/REL_17_STABLE/src/include/access/xlog_internal.h)。
4. `checksums_enabled` 只描述控制文件设置。原子快照、页校验、绑定验证、真实回放在此工具中均为假。即使两轮采样一致，也不能排除并发改写或证明异机恢复。另见 [PG17 页结构](https://www.postgresql.org/docs/17/storage-page-layout.html)、[文件级备份要求](https://www.postgresql.org/docs/17/backup-file.html)、[数据校验和](https://www.postgresql.org/docs/17/checksums.html)与 [ext4 文件映射](https://docs.kernel.org/filesystems/ext4/ifork.html)。