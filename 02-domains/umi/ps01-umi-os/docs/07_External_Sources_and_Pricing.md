# 附录07｜官方依据、价格快照与决策说明

核验日期：2026-09-12。只使用官方文档／项目为技术与报价事实依据。以下不是账户可用性、真实性能、通知送达或业务质量的验证记录。用户需求以已确认对话为依据；系统限制、阈值与流程是本规格的工程决策。

## A. 官方来源

### [S01] 百炼产品与数据使用条款说明
来源：https://help.aliyun.com/zh/model-studio/what-is-model-studio
核验摘要：按量API、团队与个人套餐的数据条款不同；必须核实具体生产方案。

### [S02] Qwen3.8-Flash官方模型页
来源：https://help.aliyun.com/zh/model-studio/qwen3-8-flash
核验摘要：北京文本输入0.8元/M、输出2.7元/M；支持的模态与工具需账户探测。

### [S03] Qwen3.7-Plus官方模型页
来源：https://help.aliyun.com/zh/model-studio/qwen3-7-plus
核验摘要：北京输入≤256K：输入2元/M、输出8元/M；长输入有不同梯度。

### [S04] DeepSeek-V4-Pro官方模型页
来源：https://help.aliyun.com/zh/model-studio/deepseek-v4-pro
核验摘要：本规格算例使用别名页面北京12元/M输入、24元/M输出，不混用快照峰谷价。

### [S05] Qwen3.8-Max官方模型页
来源：https://help.aliyun.com/zh/model-studio/qwen3-8-max
核验摘要：北京12元/M输入、36元/M输出；高档模型按需启用。

### [S06] Qwen3.5-OCR官方模型页
来源：https://help.aliyun.com/zh/model-studio/qwen3-5-ocr
核验摘要：北京0.5元/M输入、2元/M输出；本规格仍要求优先本地文本提取。

### [S07] Qwen3-ASR-Flash官方模型页
来源：https://help.aliyun.com/zh/model-studio/qwen3-asr-flash
核验摘要：北京按音频秒计价0.00022元/秒；10小时的单纯转写为7.92元。

### [S08] Qwen3.7文本向量Flash官方页
来源：https://help.aliyun.com/zh/model-studio/qwen3-7-text-embedding-flash
核验摘要：北京0.125元/M输入；支持多种维度，规格候选1024维。

### [S09] Qwen3.7文本重排序官方页
来源：https://help.aliyun.com/zh/model-studio/qwen3-7-text-rerank
核验摘要：北京0.5元/M输入；排序上下文与token计算单独验证。

### [S10] 百炼地域与接入域名
来源：https://help.aliyun.com/zh/model-studio/regions
核验摘要：区分接入地域、数据存储、推理范围和业务空间专属域名。

### [S11] Capacitor Local Notifications
来源：https://capacitorjs.com/docs/apis/local-notifications
核验摘要：Android通知与精确闹钟权限、调度降级、Doze和本地ID约束。

### [S12] Android官方闹钟调度文档
来源：https://developer.android.com/develop/background-work/services/alarms
核验摘要：系统闹钟、权限、休眠与适用能力；不能据此保证任意设备状态必达。

### [S13] pg-boss官方项目
来源：https://github.com/timgit/pg-boss
核验摘要：PostgreSQL后台队列可用于减少独立组件；外部副作用仍需业务幂等。

### [S14] MDN本地存储配额与清理
来源：https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
核验摘要：浏览器存储有配额和清理条件，持久化不能代替服务端备份。

### [S15] pgvector官方项目
来源：https://github.com/pgvector/pgvector
核验摘要：在PostgreSQL中提供向量查询；索引、过滤与资源需要基准验证。

### [S16] FCM Android官方接入说明
来源：https://firebase.google.com/docs/cloud-messaging/android/get-started
核验摘要：Google服务环境条件；不得将FCM当作所有Android唯一通道。

### [S17] 百炼内置联网搜索
来源：https://help.aliyun.com/zh/model-studio/web-search
核验摘要：北京turbo 3元/千次、max 4元/千次，加模型输入；不同模型策略和MCP不是同一契约。

### [S18] PostgreSQL Row Security Policies
来源：https://www.postgresql.org/docs/current/ddl-rowsecurity.html
核验摘要：RLS与owner/superuser/BYPASSRLS边界，应用角色需约束。

### [S19] 主流轻量应用服务器公开价格参考
来源：https://www.aliyun.com/product/swas
核验摘要：入门2核4GB轻量服务器月付公开参考价；不是实际下单或续费保证。

### [S20] Caddy Automatic HTTPS
来源：https://caddyserver.com/docs/automatic-https
核验摘要：可自动获取续期证书；DNS、端口和证书状态仍需配置与监控。

## B. 当前价格的使用规则

报价使用北京地域公开原价，不计免费额度、缓存命中、Batch或限时折扣。供应商页面与快照版本可能不一致，P06必须按实际调用ID、地域、上下文梯度、计费单位与账户配置重新确认。一个角色切换到同名系列的另一个快照也要重新定价和评测。

内置搜索与MCP是独立服务；不能将某个搜索价格套到另一个接口上。网站可访问不等于授权抓取；模型支持结构化输出也不等于每次返回均符合业务Schema。

存储20元、域名8元、监控7元是正常月预算预留，不是供应商价格引用。附件下载、请求、版本保留和数据库备份重复存储都应进账。模型算例详见config/cost-model.example.json和reports/cost-estimate.json。

## C. 本规格的关键决策

采用AppFlowy视觉参考但不fork其产品；采用Vite+React网页而不是SSR作为必需项；PostgreSQL承载事务、队列和可选向量；后台提醒与AI作业隔离；Android以已验证本地能力补足PWA；不因框架可用宣称实机可靠；AI提案与业务执行分离。

这些是针对单人／小规模本地优先场景的设计取舍，不是上述供应商共同认证的架构。未来资料政策或多人规模改变时，应通过架构决策记录（ADR）复核。
