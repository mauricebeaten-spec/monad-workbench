# 05-ops/secrets — 本地凭证目录（严禁提交到 Git）

1. 本目录除 `README.md`、`.gitkeep` 与 `*.example.json` 模板外，其余所有本地密钥与环境种子文件均已被根目录 `.gitignore` 与 `.rgignore` 屏蔽。
2. 如需接入云端大模型，请将 `monad-ai-connectors.example.json` 复制为 `monad-ai-connectors.local.json`，并在本地填入你自己的 API Key。
3. 工作台首次启动时会自动在本目录生成本机数据库与会话种子文件（如 `umi-c02-shadow.env`），请勿手动分享或提交到任何公开代码仓库。
