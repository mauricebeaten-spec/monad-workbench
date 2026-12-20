# P02 本机启动与人工验收

在本项目根目录 PowerShell 执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Workbench.ps1 start
```

打开 http://127.0.0.1:5177/today，使用原 Owner。已有页面刷新加载 P02。无需重新 init、bootstrap、seed 或重建数据库；本轮迁移和数据保留的实际结果见 `evidence/manual-upgrade.json`。

脚本固定使用项目 Node 24.21.0。三个环境分离，地址全部为 `127.0.0.1`：

| 用途 | 数据库 | Web / API |
|---|---|---|
| 个人日常试用 | mwb_dev | 5177 / 4317 |
| 集成自动化 | mwb_test | 5179 / 4319（通常进程内 API） |
| 浏览器自动化 | mwb_e2e | 5178 / 4318 |

PostgreSQL 端口 55436。`Q:` 仅为经目录身份验证的本项目路径别名；盘符冲突会拒绝继续，不覆盖其他盘映射。

如需查看本机初始化凭据，可在本地执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Workbench.ps1 access
```

该命令打开原私有文件。不要将密码、恢复码、连接、会话或删除日志密钥发到聊天、截图或报告。

## 人工走查

1. 保留单一空间选择器。个人总览是查看范围；快记默认保存 Capture，必须显示实际保存空间，正文优先。
2. 收件箱原文可以手工处理为 Task、Event、Note、Project。原 Capture 保留，目标内容由人填写；来源失权或删除后显示不可访问。
3. Task 使用统一七状态，老板交办、承诺与等待均复用 Task。“已提交待反馈”不等于完成；完成/取消后的重开必须说明理由。反馈保护只能通过明确反馈或完成时的显式豁免满足。
4. 计划、截止、提醒意图、跟进、汇报时间彼此独立。日期型期限不显示午夜；定时项保留原时区。提醒只存意图，没有设备通知、Web Push、FCM 或 Android 投递。
5. Today 重点由你明确选择，最多三项；下一次必须行动来自实际计划/硬约定及准备出发时间。聚焦单空间仍提示其他可访问空间的硬约定。
6. 日历支持月/周/列表。重复日程编辑或删除选择本次、本次及以后、整个系列。冲突只提示事实，由你决定保留或改时间。
7. 项目保存目标、阶段、阻碍及下一步；续接只追加，不覆盖历史。项目回收不删除独立任务；永久删除后关联任务保留并解绑。
8. Ctrl+K 搜有权工作台内容；N 只在非输入、非中文组词时快记；Ctrl+Enter 保存。手机视口采用全屏详情，不能等同 Android 真机。
9. P02 对象进入同一个回收站和永久删除框架。单条明确确认，批量和清空输入“删除”。永久删除无法从工作台恢复。本轮自动化只删除测试库合成对象，个人数据由使用者本人决定。

## 验证、重启和停止

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Workbench.ps1 verify
powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Workbench.ps1 restart
powershell -NoProfile -ExecutionPolicy Bypass -File .\ops\Workbench.ps1 stop
```

`verify` 仅向 mwb_test / mwb_e2e 写自动化数据；人工库只读业务指纹比对。测试角色没有人工库连接权。start/restart 不注入业务资料。新报告在 `outputs/P02/evidence`，旧 P01/R2/R3/R4/R4.1 报告保留。

验证包含静态类型、lint、unit、集成/权限/安全/恢复、10k Task/20k occurrence 性能、空库及重复迁移、错误配置拒启、网络边界、实际重启、Edge E2E、build、秘密扫描、原生 200% 缩放。需运行数分钟，密集合成流程保留限流间隔；失败读对应 verify 日志，不把跳过或未执行计为 PASS。

## 备份与恢复门禁

P02 前备份留在私有 `.local/backups/p02-before-migration`，未上传。日常启动无需迁移；迁移器校验角色、实例、用途与历史 SHA256。不要删除 `.local`、数据库、Owner、旧迁移或删除日志，也不要运行旧 seed。

恢复沿用 R4 手册：先恢复到隔离库，持有独立删除日志的最新已核验 head，再运行 `ops/restore-purge-guard.ts`。它重放已确认永久删除身份、清理旧内容，并撤销旧快照授权和会话；不会自动开放恢复环境。日志缺失、落后或未决时拒绝开放，不能重建日志绕过。

P02 的正文、版本、期限/状态历史、来源、续接和系列实例进入同一清理路径。最小删除凭据不含正文。在线删除不承诺所有磁盘、备份、外部导出即时擦除；备份按保留策略处理，尚未启用自动到期清理。

AI Fake，真实联网搜索/通知/外发/生产关闭。阶段工程结果等待使用者人工验收后推进。
