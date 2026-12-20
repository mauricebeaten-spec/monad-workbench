# 01-kernel/privacy-gate — 四字段脱敏收件与反提示词注入网关

适用于外部来源同步到个人工作台（`umi`）的待办行动提示。个人工作台仅接收脱敏后的四个固定字段（`source_domain`、`codename_summary`、`due_at`、`deep_link`），不保存实名客户、价格、合同条款或原始附件。

- `flatJSON`：拒绝重复 JSON 键、嵌套结构、非安全整数与超长负载；
- `checkSensitive`：拦截单价、成本、密码、Token、邮箱及自定义敏感词；
- `untrustedInput`：将不可信外部文本进行实体转义与标签隔离。
