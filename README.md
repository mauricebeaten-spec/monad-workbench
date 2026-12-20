# Monad Workbench

本地优先（Local-First）的个人 AI 工作台与生产力操作系统。聚焦**日常行动闭环、多空间事务管理、Obsidian 本地笔记联动、商务谈判演练与科学决策复盘**。所有数据默认存储在你自己的电脑本地 PostgreSQL 17 与 Markdown 笔记库中，API 密钥与个人记录绝不上传第三方平台。

---

## 一、功能概览

### 1. 四大工作空间 + 个人总览
- **核心工作**：业务推进、客户沟通、关键项目与交付节点。
- **专业事务**：合同版本、法务期限、财务核验与重要事项台账（`/professional`）。
- **随手记**：日常闪念、语音/文字速记捕获、待分拣任务收件箱。
- **学习成长**：课程笔记、方法论沉淀与实践跟进。
- 支持一键切换空间范围，以及按 `Ctrl + K`（Mac 键盘习惯亦支持命令唤起）打开全局命令面板快速跳转与搜索。

### 2. 日常行动闭环
- **今日面板（`/today`）**：聚焦至多 3 项今日核心重点、到期提醒、速记多行拆分与语音/文字 AI 智能分拣（先本地预览，确认后才落库）。
- **任务、日历与等待（`/tasks` · `/calendar` · `/waiting`）**：严格区分「个人计划」与「对外承诺」，清晰追踪「我在等谁」与「谁在等我」。
- **项目与知识库（`/projects` · `/knowledge`）**：管理项目目标、阻塞与下一步行动，检索关联文档。

### 3. Umi 总控台与四大数字幕僚（`/umi`）
- **Umi 私人大管家**：自动汇总早/晚简报，支持开启「低精力模式」折叠非紧急事项，专注当天底线交付。
- **商业红队反方**：挑战关键假设、推演反证条件，支持绑定累计试错预算敞口与固定复盘日期，到期对照实际结果复盘。
- **高难对话模拟（谈判幕僚）**：内置 4 类商务谈判场景的中英双语逐轮对抗演练、实时压价谈判与五维量表评分：
  1. **客户报价与压价谈判**（比较口径 / 试行条件 / 审批施压）
  2. **合同条款与范围变更谈判**（验收标准 / 范围追加 / 责任边界）
  3. **渠道合作与账期授信谈判**（延长账期 / 返点与承诺 / 逾期对账）
  4. **跨文化商务合作与对齐**（异步与时差 / 直接异议 / 会议纪要）
- **经济学与战略思维镜（复盘助手）**：五步目标拆解 + 机会成本 / 边际收益 / 回本周期计算器，可一键转为待复盘决策记录。

### 4. 本地隐私门禁与 Obsidian 双向保护
- **隐私门禁（Privacy Gate）**：所有发往云端大模型的文本与多模态请求均先经过本地隐私门禁检测（自动拦截密钥、证件号、未脱敏敏感凭证），支持发送前预览确认。
- **Obsidian 只读保护**：关联你本地的 Obsidian 笔记库后，原有笔记 **100% 只读检索**；工作台导出的周简报、决策日志、语音/文字私记仅写入笔记库下的 `Umi-归档/` 子目录，且遇到手工修改过的文件会自动拒绝静默覆盖。

---

## 二、系统环境要求（Windows 10 / 11 x64）

从 GitHub 下载或克隆仓库前，请确认电脑满足以下 3 项基础环境：

### 1. 启用 WSL2（Windows Subsystem for Linux 2）
工作台核心数据库运行在内置的离线 Linux 隔离沙箱中（离线运行包已随仓库内置于 `06-runtime/cache/umi-foundation/tools/`，**无需额外配置 Ubuntu 发行版，也无需联网拉取镜像**）。

检查是否已启用 WSL2：
```powershell
wsl --status
```
若尚未启用，以**管理员身份**打开 PowerShell 执行以下命令并重启电脑即可：
```powershell
wsl --install --no-distribution
```

### 2. 安装 Node.js（需 `24.19.0` 及以上版本）
检查当前版本：
```powershell
node -v
```
若未安装或版本低于 `v24.19`，可通过 `winget` 一键安装（或前往 [nodejs.org](https://nodejs.org/) 下载最新 Current 版）：
```powershell
winget install OpenJS.NodeJS
```
启用内置包管理器 `corepack`（只需执行一次）：
```powershell
corepack enable
```

### 3. 安装 PostgreSQL 17（Windows x64 版）
工作台本地助理扩展库（人脉跟进、决策台账、谈判记录等）使用本机独立端口的 PostgreSQL 17 实例（自动初始化在仓库私有目录，**无需你在安装时启动全局 Windows 服务，也不会干扰你电脑上已有的数据库**）。

任选以下一种方式即可：
- **方式 A（推荐，命令行一键安装）**：
  ```powershell
  winget install PostgreSQL.PostgreSQL.17
  ```
  默认安装路径 `C:\Program Files\PostgreSQL\17\bin` 会被工作台自动识别。
- **方式 B（免安装便携版）**：
  下载 [EnterpriseDB PostgreSQL 17 Windows x64 二进制压缩包](https://www.enterprisedb.com/download-postgresql-binaries)，解压后放入仓库内的 `06-runtime\cache\umi\pgsql\`（确保 `initdb.exe` 与 `pg_ctl.exe` 位于 `06-runtime\cache\umi\pgsql\bin\`）。
- **方式 C（自定义路径）**：
  如果你将 PostgreSQL 17 安装在其他位置，设置系统环境变量 `UMI_PG_BIN` 指向其 `bin` 目录即可（例如 `D:\Apps\PostgreSQL\17\bin`）。

---

## 三、从 GitHub 下载与安装步骤

> **重要提示**：出于本地数据库文件锁与安全校验要求，请将仓库放在**普通本地磁盘路径**（如 `D:\Monad-Workbench` 或 `C:\Projects\monad-workbench`），**不要放在 OneDrive 同步目录、网络映射盘或符号链接目录中**。

### 第 1 步：克隆（或下载解压）仓库
```powershell
git clone https://github.com/mauricebeaten-spec/monad-workbench.git D:\Monad-Workbench
cd D:\Monad-Workbench
```
*（如果你通过 GitHub 页面点击 `Code -> Download ZIP` 下载，直接解压到 `D:\Monad-Workbench` 即可。）*

### 第 2 步：一键启动（首次运行自动安装依赖并编译）
直接双击仓库根目录下的 **`启动个人工作台.bat`**。

首次启动时，脚本会自动完成以下初始化（全程无需手动建库或配密码）：
1. 自动安装前端与服务依赖（`pnpm install`，约 30–90 秒）；
2. 自动编译生产级前端界面（`pnpm run build`）；
3. 在本地生成专属随机数据库密钥种子（保存在本地 `05-ops/secrets/`，不会上传）；
4. 自动初始化 PostgreSQL 17 数据库表结构（约 10–15 秒）；
5. 自动打开默认浏览器进入 `http://localhost:4349/today` 并完成本地免密登录。

> 如果你希望手动预装依赖与编译，也可以在 PowerShell 中执行：
> ```powershell
> cd D:\Monad-Workbench\02-domains\umi\ps01-umi-os
> corepack pnpm install
> corepack pnpm run build
> ```

---

## 四、个性化配置指南（全部可选）

即使不做任何配置，工作台的任务、日程、等待、思维镜测算、决策日志、高难对话结构化演练与本地归档均可**开箱离线使用**。如需接入云端大模型或绑定你自己的 Obsidian 笔记库，按需配置以下项目即可：

### 1. 配置云端多模态 AI 大模型（OpenAI / Gemini / 阿里云百炼）

1. 进入 `05-ops/secrets/` 目录，将模板文件 `monad-ai-connectors.example.json` 复制一份并重命名为 **`monad-ai-connectors.local.json`**：
   ```powershell
   Copy-Item .\05-ops\secrets\monad-ai-connectors.example.json .\05-ops\secrets\monad-ai-connectors.local.json
   ```
2. 用编辑器打开 `05-ops/secrets/monad-ai-connectors.local.json`，按你的网络方式填写 API Key：

   - **场景 A：本机可直接访问海外 HTTPS（或已开启全局 TUN 模式）**
     保持 `"allow_direct_overseas_tls": true`，对应服务商设为 `"use_proxy": false` 且 `"direct_tls": true`：
     ```json
     {
       "schema": "monad.ai_connectors.v3",
       "billing": { "usd_to_cny": 7.25 },
       "network": {
         "allow_direct_overseas_tls": true,
         "overseas_http_proxy": "http://127.0.0.1:7890"
       },
       "providers": {
         "openai": {
           "enabled": true,
           "api_key": "sk-你的OpenAI密钥",
           "base_url": "https://api.openai.com/v1",
           "use_proxy": false,
           "direct_tls": true
         },
         "gemini": {
           "enabled": true,
           "api_key": "AIza你的Gemini密钥",
           "base_url": "https://generativelanguage.googleapis.com/v1beta",
           "use_proxy": false,
           "direct_tls": true
         },
         "bailian": {
           "enabled": false,
           "tier": "emergency_fallback_only",
           "use_proxy": false,
           "api_key": "sk-你的阿里云百炼DashScope密钥（可选）",
           "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1"
         }
       }
     }
     ```
   - **场景 B：通过本机 HTTP 代理端口访问 OpenAI / Gemini（例如 `127.0.0.1:7890`）**
     将 `network.overseas_http_proxy` 改为你的本地代理端口（如 `"http://127.0.0.1:7890"`），并将 `openai` / `gemini` 的 `"use_proxy"` 设为 `true`（同时去掉或设为 `"direct_tls": false`）。
   - 不使用的服务商直接将 `"enabled"` 设为 `false` 即可。
3. 保存后无需重启数据库，直接在工作台进入 **「Umi 总控台 → AI 模型路由与额度流水」**，即可在线拉取可用模型目录，并为 5 个业务槽位（高频初筛、深度推理、双语与谈判演练、视觉 OCR、语音转写）指定默认模型，同时实时查看每次调用的 Token 与费用估算流水。

### 2. 自定义你的称呼与绑定本地 Obsidian 笔记库

支持通过 Windows 用户环境变量自定义（设置后重新启动一次工作台即可生效）：

| 环境变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `UMI_OWNER_NAME` | `Alex` | 工作台右上角及简报中显示的你的称呼 |
| `UMI_NOTES_ROOT` | `<仓库根目录>\04-vault\umi` | 你的本地 Obsidian 笔记库根目录（原有笔记只读检索；新增归档自动写入该目录下的 `Umi-归档\` 子文件夹） |
| `UMI_PG_BIN` | 自动探测 | 自定义 PostgreSQL 17 `bin` 目录路径（仅在未安装到默认位置时需要） |

在 PowerShell 中永久设置个人称呼与 Obsidian 路径示例：
```powershell
[Environment]::SetEnvironmentVariable('UMI_OWNER_NAME', '你的名字', 'User')
[Environment]::SetEnvironmentVariable('UMI_NOTES_ROOT', 'D:\Obsidian\我的笔记库', 'User')
```

### 3. 自定义 AI 助理人设与沟通风格
编辑 [`02-domains/umi/ps01-umi-os/UMI_PERSONA_SPEC.md`](02-domains/umi/ps01-umi-os/UMI_PERSONA_SPEC.md) 中的「你服务的人」，即可把行业背景、核心目标与汇报偏好改成最贴合你个人习惯的设定。

---

## 五、日常使用与运维命令

| 操作 | 方法 |
| --- | --- |
| **启动并打开工作台** | 双击根目录 `启动个人工作台.bat` |
| **工作台已运行时再次唤起页面** | 在黑框窗口按 `回车`，或再次双击 `启动个人工作台.bat` |
| **正常关闭后台服务** | 在启动窗口输入 `q` 后按 `回车`，或运行 `powershell -ExecutionPolicy Bypass -File .\05-ops\scripts\monad-local.ps1 --stop` |
| **仅启动后台服务（不自动打开浏览器）** | `powershell -ExecutionPolicy Bypass -File .\05-ops\scripts\monad-local.ps1 --no-open` |
| **使用独立无痕浏览器窗口打开** | `powershell -ExecutionPolicy Bypass -File .\05-ops\scripts\monad-local.ps1 --isolated-browser` |
| **在 Windows 桌面生成独立快捷图标** | `powershell -ExecutionPolicy Bypass -File .\05-ops\scripts\install-desktop-apps.ps1`（编译原生启动器并在桌面生成 `Monad Workbench` 图标） |
| **全局命令与快捷键** | 在工作台任意页面按 `Ctrl + K` 快速搜索任务、笔记、切换工作空间或唤起 Umi 幕僚 |

---

## 六、目录结构说明

```text
Monad-Workbench/
├── 01-kernel/                  # 核心底座：多模态 AI 网关、隐私门禁、静默健康监工、Editorial 设计系统
├── 02-domains/umi/ps01-umi-os/ # 工作台主程序（React 19 + Vite 前端、Fastify API、PG17 SQL 迁移与领域层）
├── 03-agents/skills/           # 内置方法论技能说明（红队反证、经济学权衡、跨文化商务礼仪、高难谈判演练）
├── 04-vault/umi/               # 默认本地 Markdown / Obsidian 归档目录（个人归档文件默认不入 Git）
├── 05-ops/                     # 启动器脚本、桌面快捷方式编译脚本与本地密钥模板（05-ops/secrets/）
├── 06-runtime/                 # 内置 WSL 离线运行工具包与本地运行期日志/缓存目录
└── 启动个人工作台.bat           # Windows 一键启动入口
```

---

## 七、常见问题排查（FAQ）

1. **双击启动提示「路径包含符号链接或云盘同步映射」？**
   请确认仓库没有放在 OneDrive 托管的「桌面 / 文档」目录或软链接路径下，将其移动到 `D:\Monad-Workbench` 等普通本地磁盘目录即可。
2. **提示 `PG17_BIN_NOT_FOUND` 或未检测到 PostgreSQL 17？**
   按上文「二、3」执行 `winget install PostgreSQL.PostgreSQL.17`，或将便携版 PostgreSQL 17 解压到 `06-runtime\cache\umi\pgsql\bin\`。
3. **浏览器提示登录已过期或直接输入网址显示未登录？**
   出于本机零信任安全设计，工作台使用一次性本地票据登录，不支持直接手输裸网址登录。请双击 `启动个人工作台.bat`（或在已开启的控制台窗口按一次 `回车`），系统会自动签发新票据并打开页面。
4. **修改前端源码后如何重新编译？**
   在 `02-domains/umi/ps01-umi-os` 目录执行：
   ```powershell
   corepack pnpm run typecheck
   corepack pnpm run build
   ```
   编译完成后重启一次工作台并按 `Ctrl + F5` 刷新浏览器即可。
5. **如何运行自动化测试？**
   在 `02-domains/umi/ps01-umi-os` 目录执行：
   ```powershell
   corepack pnpm test
   ```
