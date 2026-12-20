# 附录02｜数据模型、状态机与迁移

## A. 分层与约束

数据库名建议mwb_dev、mwb_test、mwb_prod，实际创建前检查是否已存在，禁止接用不明同名库。迁移角色、应用角色、worker角色、备份角色分离。pg-boss使用单独schema，业务代码不直接修改其内部表。

业务表通用列：id UUID；workspace_id UUID；created_at/updated_at timestamptz；row_version bigint（>=1）；created_by UUID；sensitivity enum(S0,S1,S2,S3)；deleted_at timestamptz nullable。客户端不可设置创建者、审计人或任意版本。类型相同并不等于字段用途相同：source_version文本用于外部版本，row_version用于本系统并发控制。

每表有(workspace_id,id)唯一约束，跨对象复合外键约束空间相同。用户授权总览可以跨空间读；跨空间业务外键默认拒绝。复用案例通过SanitizedPublication在目标空间生成新对象，记录原始受控来源、脱敏人、许可；无许可者只能见发布后的内容，不能反向读原件。

## B. 逻辑表与关键字段

| 表 | 关键字段／关系 | 不变量与索引 |
| --- | --- | --- |
| users / sessions / identities | 按认证组件迁移；timezone、timezone_confirmed_at | 关闭公开注册；认证私有字段不返回普通API |
| workspaces | type、name、policy_version、sensitivity_default | 4种type只是种子，不依赖固定UUID |
| memberships | user_id、workspace_id、role、status、auth_epoch | 唯一(workspace,user)；撤权递增epoch |
| devices | user_id、platform、public_device_id、last_seen、permission_report | 不存可用作认证的公开ID；私钥留设备安全存储 |
| captures | input_kind、raw_text／attachment_id、source_id、triage_status | 原文先保存；转化记录目标对象，避免重复转化 |
| tasks | title、status、project_id、owner_id、planned_time、deadline_id、follow_up_time、estimate_minutes | workspace/status/planned索引；硬期限不嵌入普通计划日期 |
| task_transitions | task_id、from、to、actor、reason、source_id | 追加记录，不允许普通PATCH改历史 |
| commitments | task_id、direction、counterparty_ref、promised_time、source_id、verification | counterpart不自动具有系统账户 |
| projects | goal、phase、next_action、blocker、technical_status、acceptance_status、release_status | 三种验收状态独立 |
| resume_notes | project_id、source_versions、summary、next_prompt、confirmed_by | source版本变化标陈旧，不覆盖历史 |
| notes / note_versions | title、current_version_id；content、hash、source_id | 内容版本不可变；多端整篇覆盖需base_version |
| sources | source_system、external_id、source_version、url、published_at、event_at、observed_at、date_semantics、hash | 外部键唯一；不以footer为event_at |
| attachments | object_key、sha256、mime、size、state、policy、source_id | 随机key；SHA不向无权限用户公开；workspace内去重 |
| entity_links | typed source/target、relation | 两端授权和同空间校验；禁止悬挂或借链接越权 |
| event_series | start_local、tzid、rrule、term_range、generation_version、dst_policy | 不保存无限实例；系列结束后不再展开 |
| event_occurrences | series_id、recurrence_key、start_at、end_at、cancelled、override | unique(series,recurrence_key)；历史不随新系列改写 |
| obligations | related_contract_version、kind、source_locator、trigger_condition、candidate_time、confirmed_time、review_status | 只有CONFIRMED进入正式期限调度；更正保留历史 |
| reminder_rules | object_ref、timing、criticality、quiet_override、max_escalations | 相同规则变更递增schedule_version |
| reminder_occurrences | rule_id、event_occurrence_id、due_at、schedule_version、status | 唯一业务键；到期索引(status,due_at) |
| delivery_attempts | occurrence_id、recipient、channel、provider_id、status、attempt_no、timestamps | unique(dedupe_key)；UNKNOWN不可伪装FAILED后无限重发 |
| notification_ack | occurrence_id、actor、ack_type、server_time | 知晓与任务完成分离 |
| device_schedules | device_id、occurrence_id、version、native_int_id、installed_at、cancelled_at | 本地32位ID碰撞检测；回执来自客户端不等于未来必响 |
| handoffs | project_id、session_goal、confirmed_decisions、next_step_text | 项目续接与决策上下文记录 |
| contracts / contract_versions | title、party_refs；version_no、state、attachment_id、approved_for_share | 最终签署版不可被草稿覆盖 |
| finance_items | task_id、period、amount_decimal、currency、payment_stage、source_id、verified_by | 金额numeric；不能把APPROVED改写成PAID |
| capital_milestones | project_id、stage、condition、material_requests、decision_ref | 对外共享材料须版本明确 |
| learning_items / experiments / outcomes | space、course_ref、understanding；hypothesis、method；measured_or_estimated、value、evidence | AI延伸与课程原文分开，估计不是实测 |
| information_items / subscriptions | source_refs、dedupe_cluster、reading_status；query、scope、permission、cadence | 无许可不自动抓取；过期状态可见 |
| search_chunks / embeddings | note_version/source_id、locator、text、model_id、dimension、vector | workspace过滤；模型或维度不兼容须新索引 |
| ai_proposals | action_type、arguments、evidence_refs、input_hash、policy_version、state | 用户确认绑定hash和版本；AI不设CONFIRMED |
| ai_invocations / budget_reservations | role、provider、usage、status；reserved/settled、idempotency | 并发预留原子化；UNKNOWN保留债务 |
| integration_connections / import_runs / external_records | provider、scope、grant；manifest、success_at；source keys | 凭据不写业务JSON；只读外部事实 |
| workspace_counters / change_log | workspace_id,next_seq；seq、entity、version、tombstone | 在事务锁下分配seq；索引(workspace,seq) |
| operations / outbox | user/device/op_id、payload_hash、result；event、published_at | 同一业务事务提交；保留期与离线窗口一致 |
| audit_events / deletion_ledger | actor、scope、action、object_hash；delete/revoke epochs | 不记录密钥／整篇正文；恢复先处理删除和撤权 |

## C. 状态机

Task：INBOX→READY或CANCELLED；READY→IN_PROGRESS、WAITING、DONE、CANCELLED；IN_PROGRESS→WAITING、SUBMITTED、DONE、CANCELLED；WAITING→READY、IN_PROGRESS、SUBMITTED、DONE、CANCELLED；SUBMITTED→IN_PROGRESS、WAITING、DONE、CANCELLED；DONE→READY（reopen）须原因；CANCELLED→READY（restore）须原因。所有转移有权限、版本与合法前态校验。普通事项可直接完成；老板交办require_feedback=true时必须经过SUBMITTED并记录反馈，或Owner显式豁免并写理由。

Obligation.review_status：EXTRACTED→NEEDS_REVIEW→CONFIRMED→SUPERSEDED；也可REJECTED。CONFIRMED的日期变更创建新确认版本而非改原记录；正式提醒只引用当前确认版本。NEEDS_REVIEW可以有独立“核验提醒”，其文案不能表现为既定法定期限。

AIProposal：PROPOSED→CONFIRMED→APPLIED；PROPOSED可REJECTED／EXPIRED／STALE。CONFIRMED和APPLIED在一次业务提交事务完成或留下可重放的事务操作记录；故障重试不能二次新建。生成器只能写PROPOSED，不能从模型返回内容接受其他状态。

Attachment：UPLOADING→QUARANTINED→READY／REJECTED→DELETED。HEAD元数据、大小、MIME和hash不匹配不进入READY。对外签名下载只给READY且已授权对象。

Information：UNREAD→READ／SAVED／ACTIONED／ARCHIVED。ACTIONED保存关联任务，不要求删除原文。重复来源进入同cluster不是删除证据。

## D. 数据策略与迁移

日期格式和JSON形状见contracts/domain.schema.json；服务端还需校验IANA时区、真实日历日期、时区与offset一致、状态转移、同空间外键和证据存在。JSON Schema合法只是第一层。

迁移使用expand→backfill→validate→contract；删除列与不可逆转换必须有独立批准。PWA保持当前及上一个API协议版本兼容期；超出兼容期阻止上传旧格式，但保留离线草稿可导出。任何迁移不得要求清空用户数据解决错误。

先B-tree索引workspace＋状态＋时间、change cursor与幂等键；中文检索使用明确分词／ngram策略并基准测试；向量初期可精确检索，只有数据量与评测要求时加入HNSW。正式DDL由Codex按本表和Schema生成并用临时数据库跑迁移、回滚与隔离测试，不把本规格表格当作已运行的SQL。

## E. 个人可见性与共享

业务对象增加visibility=OWNER_ONLY或WORKSPACE_MEMBERS，默认OWNER_ONLY。普通空间成员资格不自动看到Owner个人未共享笔记；RLS与应用同时检查membership、visibility以及owner/created_by。共享事项仅在Owner明确选择共享后可被协作空间成员查看。

职责owner与内容created_by不同；转交责任不自动分享全部关联附件。跨空间或跨人员链接不放大读取权限。Sync projection必须带可见性版本，权限改变触发撤销／新增投影，不能仅发普通内容变更。

读取API的RecordResponse是封套，不是万能写入接口。P01必须为每种projection_schema生成并测试对应响应DTO；初期离线写支持Capture、Task、Event和Note，其余流程需要在线提交。手机仍可在线执行全部核心功能，不能将“可移动使用”误解释为全部流程必须离线。

## F. 一般截止与法务义务的分离

新增通用deadlines表：id、workspace_id、kind(INTERNAL/EXTERNAL_COMMITMENT/CONTRACT/LEGAL)、current_confirmed_version、time_value、source_ref、linked_obligation_id nullable。tasks.deadline_id引用此表，不直接要求每个任务关联合同。创建普通任务可以同时提交deadline_spec，服务器同事务创建一般截止；deadline_spec与非空deadline_id互斥。

合同或程序性义务确认后由领域服务产生对应Deadline；法律期限必须通过Obligation确认/更正流程，不接受一般DeadlineChange接口绕过来源核验。候选义务可以来自合同、程序通知或监管来源，因此contract_version_id可空但source_ref必需。

JSON Schema中的default只是声明，服务端必须显式填入并测试visibility、初始状态与版本。提醒schedule_version始终由服务器分配，不由创建请求指定。

定向共享使用entity_grants表记录workspace、entity_type、entity_id、recipient、read/write范围、expiry与授权来源。可见性变更同步递增受影响用户／空间的授权epoch，撤权在/me或空间授权端点可获知，不依赖已撤权内容自己的变更行。
