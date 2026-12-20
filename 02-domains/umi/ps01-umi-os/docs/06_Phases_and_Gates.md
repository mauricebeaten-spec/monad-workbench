# 附录06｜Codex实施阶段、命令和阶段门禁

## 全程规则

只在明确的本项目目录工作。先读取AGENTS、主规格、附录、contracts和tests；冲突记录ADR，不靠猜测。没有用户明确Git指令，不init、commit、push、PR或修改.git配置。不得读取或复用其他MVP密钥、数据库、正式自动化、运行状态文件。缺云账户不阻止本地Fake开发；但Fake不能算LIVE通过。

目标目录：apps/web、apps/api、apps/worker、apps/android（需要时）；packages/domain、contracts、ui、adapters；db/migrations；tests/unit、integration、e2e、device、ai；ops；docs。pnpm workspace为候选，P00确认工具环境后锁定。Node依赖版本通过当前官方支持情况与组合测试确定。

产品脚本统一目标：pnpm dev、build、typecheck、lint、test、test:integration、test:e2e、test:ai:fake、test:ai:live、db:migrate、db:verify、doctor、backup:verify。它们是Codex必须实现的命令，不是当前规格包已有应用可运行的声明。当前包只有python scripts/validate_pack.py可检验规格一致性。

## P00｜只读核对与开工报告

输入：整个规格包；用户当前工作目录。动作：列出目录与保护对象，确认不是MVP-04/05目录；记录OS、Node、包管理器、Docker、Android构建工具可用性；验证contracts与需求追踪；列依赖／许可候选；评估手机提醒路径、云端地域、账户与预算未知项。不得调用用户付费服务。

交付：P00_READINESS.md、DEPENDENCY_LOCK_PLAN.md、OPEN_DECISIONS.md和本阶段结果JSON。没有账户时标LOCAL_READY_WITH_LIVE_GATES，继续提出可执行P01工作，不报告整个项目阻塞。P00不自动批准生产，不变更主规格承诺。用户提供CODEX_START_PROMPT后本次只完成P00，停止等待阶段授权。

## P01｜骨架、界面和安全基础

建立独立本地数据库和迁移；实现Owner引导、会话、四空间、membership与RLS；实现AppFlowy风格Token、导航、设置和状态组件；建立API契约生成与测试链。引导数据仅合成，鉴权不允许以固定用户ID跳过。

验收：首次启动、重启持久、错误配置拒启、权限隔离、无Key入前端、基础移动布局。保留完整启动命令与截图。只截图没有后端不算P01完成。

## P02｜收件、任务、时间和项目

实现原文保存、转对象、任务状态、老板反馈闭环、等待视图；重复日历、单次例外、时间冲突、法务候选期限；项目和续接记录；OpenAPI与领域类型同步。先完成确定性逻辑，AI只作为Fake提案占位。

验收：原文不因AI失败丢失；硬期限不被普通计划拖动修改；时区确认、月末、DST和系列拆分；同一输入转化不重复；两种截止分别显示。

## P03｜专业事务模板

实现合同版本、义务核验、财务阶段与资本材料清单。协作空间可仅使用测试账户，但必须真实鉴权与状态转换。

验收：货币精度与数值不由LLM计算；合同签署版保护；已确认法律期限独立留存审计。

## P04｜同步与可靠提醒

实现幂等操作、版本冲突、workspace序列、固定快照、增量、离线outbox、撤权清理；outbox→scheduler→delivery完整链路；Windows网页／PWA与Android实机通知。薄壳作为默认原生能力候选，接口适配可以替换但不得省略实测。

验收：所有sync/reminder安全用例；真实手机30个关键提醒样本与场景矩阵；服务器关闭、权限变化、过期按钮、恢复后补查。设备未到位只允P04_LOCAL_PASS＋DEVICE_BLOCKED，不得标总体PASS。取得真实设备的必要许可后再测试，不擅自推送到第三人。

## P05｜文档、会议、学习与Core试用

实现上传隔离、版本、文本提取、基础中文检索、会议笔记和行动确认、专题学习与实践应用记录、导出和删除。依赖AI时可以Fake但原始资料流程完整。

Core发布需P01—P05适用测试及P07的权限、提醒、备份、安全子门禁通过，由Owner确认仅为Core试用。未完成P06不得宣传AI、实时信息或全集成可用。

## P06｜百炼AI与真实信息闭环

真实账户许可后做最小探测并锁模型／价格／能力；实现结构提案、确认、ASR、OCR、embedding、rerank、成本账本与熔断；建立信息源授权清单、公开新信息发现、去重和变化检测；接入一个已授权既有MVP成果来源以验证完整适配器。

验收：至少60条分场景AI评测；真实新增信息从发现到行动的证据；真实新记录与既有版本去重；用量与预算对账；模型失败时核心系统正常。未批准的MVP适配器显示NOT_CONNECTED，且不妨碍已授权部分运行；不可声称全部MVP已集成。

## P07｜生产验收与交接

独立安全与权限复测、目标负载压测、备份恢复、真实双端演练；至少7个实际使用日试用记录，包含一个周期性事项变更和一个连续多日项目续接。该时间是未来验收采样要求，不是本次交付耗时承诺。

通过后生成UAT_REPORT、DEVICE_REPORT、RESTORE_REPORT、COST_REPORT、DEPLOYMENT_RUNBOOK和KNOWN_LIMITATIONS。生产上线仍需单独批准：地域和资料许可、域名、账户、预算、运维责任、主提醒方式、是否停用旧提醒。不得让Codex根据测试PASS自行上线。

## 阶段输出格式

固定包含：阶段；实际新增／修改／删除；命令与退出码；对应需求ID与测试ID；自动／人工／真实服务的证据；失败和阻塞；未执行外部动作；是否修改其他项目（应为NO）；下一步；需要的最小授权。不得用“全部完成”掩盖未跑测试，也不得反复只生成文档不实现已授权阶段。

## 变更控制

修改数据隔离、提醒通道、主视觉、成本上限、AI外发策略、数据库、技术栈或MVP边界都须ADR及Owner确认。普通实现细节可在不改变合同前提下由工程团队决定，并更新锁文件。变更后重跑受影响用例，保留旧基线与迁移说明。
