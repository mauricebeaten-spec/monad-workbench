# 多模态 AI 网关规范（`01-kernel/ai-gateway`）

个人工作台所有文本推理、结构化抽取、视觉文档识别（OCR）与语音转写调用统一经由 `01-kernel/ai-gateway/gateway.mjs` 路由与计费记账。

## 1. 密钥与配置隔离
- **本地密钥配置文件**：`05-ops/secrets/monad-ai-connectors.local.json`（可从同目录 `monad-ai-connectors.example.json` 复制填写，已被 `.gitignore` 严格排除）。
- **无密钥离线演练模式**：未配置真实密钥或显式指定 `deterministic_stub` 时，网关自动回退至本地确定性离线存根，不发起任何外部网络请求。

## 2. 五大功能槽位与单次切换
- `FAST_TRIAGE`：高频待办与随手记初筛
- `DEEP_REASONING_AND_LEGAL`：决策假设复盘、红队挑战与深度分析
- `BILINGUAL_COPY_AND_ROLEPLAY`：中英双语商务草稿与高难对话模拟
- `VISION_OCR_AND_INSPECTION`：图片与表格结构化识别
- `AUDIO_TRANSCRIBE`：语音备忘录转写

工作台既支持按槽位保存默认模型并在线刷新可用模型目录，也支持在各个 AI 抽屉内单次临时切换模型（`override: { provider, model }`）并记录耗时与估算费用流水（`06-runtime/logs/ai-usage-ledger.jsonl`）。

## 3. 隐私边界与本地笔记保护
- 网关强制校验输入分类（`classification`），遇到受限分类自动阻断外发（`AI_PRIVACY_BLOCKED`）。
- 本地笔记目录默认只读检索，工作台新增归档仅写入专属 `Umi-归档/` 子目录。
