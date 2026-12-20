# 四态静默失效监工

判断一次任务的证据是否够用。默认保守处理，**缺项记待核，406 绝不能归为无变化**。

## 判断次序

1. **任务失效**。漏跑、执行失败、时间或计数不合法、分母与事先给定的任务基准不符、没有有效对象，或超过两个新鲜度窗口。
2. **质量下降**。只有部分材料、缺指标、出现 406、基线不全、超过一个窗口、重复使用采集凭据、费用超预算，或已有到期转化机会却无转化。此状态即使没有新增也不能声明无变化。
3. **有效核查后真实无变化**。全部目标新鲜、有效、可比、有证据，九项指标无异常，实质变动数为零。
4. **正常运行**。同样满足核查条件，至少一项出现实质变动。

## 如何接入

调用 `diagnose(run, policy, now)`，`now` 默认为当前毫秒时间戳。预先独立设置 `policy.expected`、`max_age_seconds`、`api_budget`。计费单位统一为人民币分。计数必须是非负安全整数。观察范围内确实为零才填 0，未测用 null。截止漏跑时传空凭据。可显式传 `failed: true`。

| 指标 | 运行凭据与口径 |
|---|---|
| 数据新鲜度 | 本次核查 UTC 时间 observed_at 与评估时间之差，禁止未来或不存在的日期 |
| 采集覆盖率 | attempted / expected，有尝试记录的目标数 / 预定目标数。只能说明尝试过 |
| 有效率 | valid / attempted，要求实际取得符合本任务标准的材料 |
| 连续重复率 | repeat_runs / window_runs，连续重复使用旧凭据的轮数 / 观察轮数。新鲜抓取但内容相同不计重复 |
| 实质新增率 | added / compared，符合任务变动定义的对象数 / 可比对象数。可比目标不足会降级 |
| 证据完整性 | evidenced / valid，材料可追溯的有效目标数占比 |
| 结构可解析性 | parsed / attempted |
| API 成本异常 | api_cost 与独立预算 api_budget 比较 |
| 下游业务转化 | converted / opportunities，仅计已到复核点的机会。两项均为 0 时显示无到期机会 |

`http406` 是本轮被拒请求次数，可能一对象多页，不能与对象数相减。其他访问失败应扣减对应有效/可比数。`expected` 必须与独立基准相同。汇总数据来源必须可信，算法不能证明上游没有造假。

## 命令行与本机例子

CLI 从标准输入接收一条平面 JSON，参数为独立基准的 JSON。原文解析拒绝同名键、科学记数、非整数与精度损失。退出码 0 表示通过，1 表示下降，2 表示失效。项目根目录的 PowerShell 7 可运行以下受控示例。

```powershell
$policy = '{"expected":1,"max_age_seconds":60,"api_budget":0}'
$run = @{
  observed_at=[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
  expected=1; attempted=1; parsed=1; valid=1; evidenced=1; compared=1
  added=0; http406=0; repeat_runs=0; window_runs=2
  api_cost=0; opportunities=0; converted=0
}
$run | ConvertTo-Json -Compress | node 01-kernel/silent-watchdog/watchdog.mjs $policy
```

[本机适配](local-cards.mjs) 在影子版运行时每 10 秒复查两份指定开发卡。新鲜度窗口 25 秒，超过 50 秒失效。核对卡号、标题、顺序、三节正文和 SHA-256。忽略空行、换行样式和冗余空格。“新增”仅计算规范化文字发生变化的卡片，无语义或经营结果判断。第一次或中断后缺乏完整基线时先降级。停机后不再采集。未安装计划任务。

这是本机试验的阈值，不代表所有工作流的服务标准。
