# 06-runtime · 本机运行区

本目录存放工作台在本地运行期间生成的编译产物、缓存与日志，均已被 `.gitignore` 忽略，不纳入版本控制。

| 子目录 | 用途 |
|---|---|
| `desktop-apps/` | Windows 原生桌面启动器 `UmiDesktop.exe` 与图标（可通过 `05-ops/scripts/install-desktop-apps.ps1` 重新编译） |
| `cache/` | 本地包管理缓存、临时构建文件与离线工具目录 |
| `logs/` | AI 模型路由偏好、调用用量流水（`ai-usage-ledger.jsonl`）与健康监工运行信号 |
| `shadow/` | 本地运行隔离快照占位目录 |
