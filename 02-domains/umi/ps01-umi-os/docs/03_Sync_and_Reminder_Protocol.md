# 附录03｜同步、时间与提醒协议

## A. 操作与事务

写操作入口是版本化API。所有业务写入，无论来自页面、导入、AI确认或worker，都通过同一领域服务。浏览器／设备请求使用Idempotency-Key；同步批量中的每个operation另有operation_id。作用域唯一键为(user_id, device_id, operation_id)，device_id必须属于当前会话用户。payload使用规范化JSON后哈希；同键不同哈希返回409 IDEMPOTENCY_MISMATCH。

单操作：校验身份与空间权限→取幂等记录或占位→检查base_version→锁定workspace_counter→领域校验与更新→row_version+1→分配change_seq→写change_log和outbox→写操作结果→一次事务提交。失败不得留下业务成功但无同步日志的记录。

连续操作可能依赖本地未同步版本。客户端同实体只允许一个in-flight，后续更改先存在本地操作队列；前序成功后用服务器返回version重建后续base_version。批次中同实体操作保持顺序；前项冲突使依赖项DEPENDENCY_BLOCKED，不阻止无关实体操作。

POST /sync/push整体可返回200但必须逐项结果APPLIED、DUPLICATE、CONFLICT、REJECTED或DEPENDENCY_BLOCKED。客户端不得把HTTP200当全部成功。所有错误保留可诊断code，脱敏message不包含无权限对象详情。

## B. Cursor安全

变更日志的sequence必须反映同空间已提交顺序。普通bigserial可在事务提交前分配，不能单独作为无漏项的同步水位。采用workspace_counter行锁使该空间写事务序列化；一个用户规模下此约束可接受。获取多个空间锁时固定排序，避免死锁；跨空间写仅限显式发布流程。

首次同步：REPEATABLE READ下读取授权对象与counter水位，构建固定的bootstrap manifest；如分页，使用已物化且加密／私有的snapshot_id，每页内容固定，TTL15分钟。最后一页仍使用同一水位，不用实时查询凑不同快照。manifest不含S3原件和未获缓存许可的S2正文。客户端完成全部页本地事务后保存cursor，再拉取之后增量。

增量：GET /sync/pull?workspace_id=...&cursor=...&limit=500，返回changes、next_cursor、has_more、auth_epoch。仅服务端出具的cursor可用。变化缺项、撤权或客户端不认识schema时不得盲目推进水位。SSE /sync/events只推space＋最新水位提示，断开不丢业务数据。

默认change_log与幂等操作保留90天；tombstone至少保留相同窗口。客户端离线超过窗口返回410 RESET_REQUIRED，先导出／保留本地未同步草稿，再重建快照；不得重放未核验90天前的操作。政策撤销独立长周期ledger用于恢复安全。

## C. 删除、权限变化与缓存

空间membership.auth_epoch变化使旧缓存授权失效。恢复连接先拉身份／授权元数据再发离线数据；用户已被撤权则拒绝上传并提供本机私有草稿处理提示，不把旧数据重新写回被撤权空间。注销清理IndexedDB对应账户、service worker业务缓存、推送绑定和本地通知。

Web缓存默认仅S0/S1近期文字与日历摘要；S2默认不缓存原文；S3原文永不缓存。离线设备已持有的数据不能被保证即时收回，此限制写入设置说明。

Service worker采用应用壳静态缓存＋业务显式IndexedDB，不对/api/*、签名附件URL或AI响应做通用缓存。版本升级不自动抛弃outbox。多标签页采用leader选举／广播协调，但服务端幂等仍为最终保障。

## D. 时间规则

DATE_ONLY在DB使用date与tzid（用于业务解释），不是timestamptz。ZONED_DATETIME同时保存明确UTC instant、本地字符串与IANA时区；服务端校验该时刻offset一致。TIME_WINDOW包含明确起止，未选择提醒时刻之前不生成精确提醒。UNRESOLVED只保留原文及缺失原因。

RRule首版支持DAILY、WEEKLY、MONTHLY、INTERVAL、BYDAY、BYMONTHDAY、COUNT／UNTIL、例外与学期起止。COUNT和UNTIL互斥；“最后一天”使用明确BYMONTHDAY=-1；31号在无31号月份默认SKIP并在预览展示，也可用户选择LAST_DAY，不能无提示转换。V1不支持的复杂规则拒绝并保留原始导入，不近似替换。

事件key采用(series_id, recurrence_local_date_time, tzid)稳定标识；单次改期仍保持原recurrence_key。拆“本次及之后”旧系列增加结束边界、新系列记录supersedes_series_id；过去出勤／完成与金额不重算。工作日／节假日只来自用户确认表或获授权来源；法律工作日计算另设适用规则确认。

## E. Outbox与调度

业务事务写outbox REMINDER_PLAN_CHANGED。分发器从outbox读取并交给pg-boss，使用event_id幂等。即使pg-boss与数据库同机，也不能假设跨库外部调用有事务保证。提醒与AI队列分worker或保留独立并发，所有AI超时不得阻塞提醒worker。

Scheduler每15秒扫描即将到期的持久occurrence；一般任务可在恢复后汇总。missed_policy由提醒类型确定且预先告知用户。

Delivery幂等键：occurrence_id＋recipient_user_id＋channel＋schedule_version。首投创建记录；同一键重试保留attempt history。提供方明确拒绝可指数退避，最多2次；超时且无结果则UNKNOWN，先使用provider_id查状态，查不到则按渠道风险策略决定人工提示或受控重试，不声称exactly once。

完成、取消、期限更正、责任交接：事务内增加schedule_version并使旧version无效。发送前复核当前版本；设备同步得到新manifest后取消旧native_id；旧按钮点击使用版本验证，过期动作返回STALE_ACTION，不回滚最新业务状态。

## F. 本地提醒适配

默认Android候选为Capacitor薄壳；生产打包静态前端，不用server.url加载任意远程页面取得原生权限。远程域名只用于白名单API。应用安装、签名保管与更新策略在P04记录，用户设备与浏览器能力以实际测试为准。

客户端取未来14天获授权的critical manifest，最多128条单次本地计划，超出时按最早时间滚动并显示coverage_until；上限是设计策略，按实际插件与系统能力调整。每条有occurrence_id、schedule_version、due_at、最小通知文案、类型、deep_link；本地分配32位native_id并检测碰撞，不简单截断UUID。

精确闹钟权限、通知权限、对应channel状态、勿扰等已知条件分别显示。插件可能降级为不精确调度，因此必须检查warning／结果，不能只看Promise已resolve。重启后从本地持久manifest重建；权限撤销后状态标DEGRADED，恢复授权后重新安装；私密空间／强制停止等不能可保证的环境明确说明。[S11][S12]

相邻关键提醒受系统节流时，合并为一张列出多个独立事项的卡片，保留每项动作和原计划时间；不能以合并消除其中事项。未验证的设备不自动成为主提醒设备。FCM如存在仅为附加通道，不以Google服务为全部Android的必要前提。[S16]

## G. 回执与责任

回执类别：SERVER_SUBMITTED、CLIENT_INSTALLED、CLIENT_REPORTED_SHOWN、USER_ACKNOWLEDGED、BUSINESS_COMPLETED。只有真正得到对应证据才填写。CLIENT_INSTALLED是设备自报已安装，不是“未来一定显示”。没有CLIENT_REPORTED_SHOWN的环境显示UNKNOWN，不推断用户看过。

Snooze仅调整本用户下一次提示，不改任务截止或对方提醒。关闭某设备通知不关闭整个用户的任务。完成共享任务需权限并同步。

## H. 测试与上线

测试范围：正常在线、弱网、断网、两端并发、同键重试、跨实体依赖、事务逆序提交、cursor过期、撤权、导入重放、重启、睡眠、强制停止、权限撤销、时钟偏差、调课、过期通知点击和灾难恢复。机器测试和实机测试分开报告。

生产门禁：指定主手机实测；已同步关键提醒在明确支持条件下达到目标；未支持状态可见；原提醒系统的停用由使用者本人另行确认。无法提供这些证据，只能发布LIMITED_PILOT，不能称可靠提醒正式完成。

## I. 离线责任和认证边界

接手确认、权限调整、外部分享、AI确认和法务期限确认默认需要在线事务。离线可记录本地意图，但界面必须显示“待服务器确认，原责任仍未转移”，不能在本机单方面宣布接手。关机／强制停止不保证告警可见，用户在进入设置和下次启动时看到的诊断不能被报告为故障发生时已实时通知。

变更流对visibility变化产生该用户范围的新增或撤销投影；授权epoch不一致必须先重建允许集合。项目主数据库允许一个空间多个可见范围，但数据获取绝不能只判断workspace membership而忽略OWNER_ONLY。
