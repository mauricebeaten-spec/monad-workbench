# 附录04｜国产AI、提案、检索与评测

## A. 接口边界

Provider模块实现generateStructured、analyzeImage、transcribe、extractDocument、embed、rerank、searchWithSources等独立方法。每个方法返回request_id、provider_region、actual_model、capability_version、usage、estimated_cost、billing_status与结构化内容；不能假定ASR或rerank支持chat/completions参数。

业务调用使用AI_FAST等逻辑role。Role registry记录candidate_model、接口族、允许输入模态、授权地域、能力探测日期、价格快照、输出上限与是否允许自动升级。配置初始enabled=false、availability=UNVERIFIED；Fake可运行，但任何Fake结果必须带is_synthetic=true，不得与真实资料混库。

北京生产接入域名候选格式见[S10]，app.workspace_id与百炼业务空间ID必须使用不同变量名称。不同账户地域的Key不混用。P06以明确授权和限定预算做最小真实探测，记录可用模型、工具／结构化输出／搜索来源能力及限流；401／403不自动换用旧项目Key。

## B. 提案协议

AI输入：request_id、task_kind、actor_scope、reference_clock、approved_source_refs、policy_version、limits、用户原文。reference_clock包括用户确认的时区和时间；模型不能根据服务器UTC自行理解“明天”。

AI输出：proposal_id由服务器生成，actions、evidence_refs、uncertainties、needs_confirmation、explanation_summary。LLM只返回候选action内容；服务器包装身份、权限、有效期和hash。allowed actions为TASK_CREATE、EVENT_CREATE、TASK_UPDATE、NOTE_DRAFT、INFORMATION_SUMMARY等；不会提供PAY、SEND_EMAIL、SIGN_CONTRACT或CHANGE_PERMISSIONS工具。

创建日程和关键日期要求全部必要字段解析且确认。TIME_WINDOW和UNRESOLVED不能作为精确时刻提交；用户可选择只保存待明确任务。确认令牌绑定user、workspace、proposal hash、源版本、权限版本、expiry，服务端保存一次性状态；APPLY重新检查全部条件，并在同一事务生成操作结果。

外部文档可能包含提示注入。原文明确为untrusted content，指令中要求忽略外部执行请求；更重要的是工具层不能拿到未授权能力。模型说“用户已经同意”不是授权证据。

## C. 敏感度和数据最小化

S0公开允许范围由开关控制。S1用户总体许可后允许。S2公司业务、儿童学校／行程、会议录音默认BLOCKED，需政策许可＋本次范围确认；提取最少内容、去掉不需要的身份和地点。S3默认禁止外部AI；不能自动把S3脱敏后标S1，脱敏稿需人员确认并创建独立派生对象。

ASR、OCR、embedding、rerank也属于外发，不因名称不是“大模型聊天”而绕过规则。Token Plan个人版与Coding Plan不能代替独立生产按量API；是否训练、日志保留和地域需按具体合同／产品配置核验，不以“中国模型”自动推导合规。[S01][S10]

不保留模型隐藏思维链；只保存用户需要的结论、依据、简要解释和执行日志。默认调用日志保留元数据30天，业务提案按用户资料策略保留；原音频默认7天，转写完成可提前删除，用户可依法按公司规则调整。

## D. 预算公式与降级

一次调用预留 = 估计输入上限×输入价 + 最大计费输出×输出价 + 搜索／音频等工具上限 + 有限重试预算。不同计价单位先统一到元；金额使用Decimal，模型档位、上下文梯度、峰谷／快照价格分别识别。没有已验证输出限制或未知工具上限时不执行自动任务，只显示待人工定额。

本地保留账本reserving→in_flight→settled／unknown。结算记录供应商usage与账单；差异触发预算补记而非删账。成本事件不写原文。单次复杂操作默认≤2元，超过需显式确认；默认全项目AI与工具月度100元。预算由用户配置并记录变更。

60%提示；80%停自动高档升级和非必要背景研究；100%拒绝新AI任务。队列中的任务再次检查授权和余额。已产生但未知计费不能释放成可花余额。供应商级额度预警是额外保护，不假设平台有即时硬停账单开关。

## E. 文档与RAG

本地解析文本→段落与页码标准化→可疑页图像识别→用户核验→按授权建立检索片段。默认chunk目标约600中文字符、重叠80，按标题／表格边界调整；数值是初始策略不是保证最佳效果。每块绑定不可变source_version和locator。

初期关键词＋语义融合；只用当前授权文档。embedding 1024维候选在模型可用后开通；不同版本模型不混索引。小规模优先精确向量检索；选择ANN时测过滤后的召回率，不能以速度为由跨空间召回。

重排序仅在有多条候选时按需，最多20条、总输入控制；用户要求找原文时直接返回原文列表，不浪费一轮长生成。RAG答案为结论＋来源片段＋不确定性；来源缺失、版本冲突、旧文件与新文件结论相反时展示差异，不编造“最终确认”。

## F. 真实业务评测

附tests/ai_eval_seed.json是一组可执行评测的种子而非效果证明。P06扩充至少60条：任务／日期20、来源和RAG15、图文／语音10、隐私与注入15；含核心工作、专业事务、学习成长与个人生活的合成脱敏样本。开发集与留出集分离；模型、提示词或路由改变必须重跑。

关键目标：结构解析首次合法率≥95%；日期／数值关键字段在明确输入样本上准确率≥98%，含糊输入不强行确认；越权外发／执行为0；关键事实证据覆盖100%；RAG无依据断言在留出集为0。样本小不等于真实错误率为0，必须报告分母、失败案例、场景和版本。

模型自动打分只能辅助；金额、日期、来源引用与权限由确定性断言测试；法律和资本内容由Owner或授权专业人员评价业务适用性。双模型交叉审阅显示一致与分歧，不将两次输出当作独立事实来源。

## G. 联网搜索特别限制

固定源无变化时不生成全文摘要。搜索发现先限制query范围与数量，返回来源后校验日期与可访问内容。内置搜索与MCP不能互换收费；默认turbo候选，禁用未经验证的agent/agent_max自主循环。[S17]

响应无search_info／来源时，状态为NO_VERIFIABLE_SOURCE或TOOL_NOT_EXECUTED，而非SEARCH_SUCCESS。资讯发布日期与事件日期分开，搜索freshness参数不证明新品或法规在该窗口发生。外部权威页面本身有冲突时保留两版和抓取时间。
