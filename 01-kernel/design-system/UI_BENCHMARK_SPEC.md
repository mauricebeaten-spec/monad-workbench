# Monad Workbench UI 设计规范（Editorial Glass v2.0）

本规范定义了 Monad Workbench 个人工作台的统一视觉与交互基线，对应样式底座 `monad-editorial.css`。

## 1. 字体与排版层级
- **标题衬线体**：`Sitka Display` + `Noto Serif SC`
- **正文与控件无衬线体**：`Segoe UI Variable Text` + `PingFang SC` / `Noto Sans SC`
- **数值对齐**：统计指标、倒计时、金额与预算统一启用 `font-variant-numeric: tabular-nums`

## 2. 玻璃卡片与导航结构
- **毛玻璃卡片**：`18px` 圆角柔和薰衣草调玻璃面板（`.mwb-card` / `.dt-glass`），搭配 `3px` 空间语义色条（`.tone-work`、`.tone-governance`、`.tone-notes`、`.tone-study`、`.tone-family`）
- **桌面侧栏与移动端底栏**：桌面端 `224px` 固定导航侧栏 + `Ctrl+K` 全局命令面板；移动端（`390×844`）自适应切换底部导航栏
- **渐进披露抽屉（`.mwb-drawer`）**：先读后改，同屏默认不超过 2 个长文本输入框，底部固定操作确认栏（`.mwb-decision-bar`）
- **短标识展示**：界面统一展示人类可读短代号（`.mwb-ref-code`），不直接暴露原始 36 位 UUID
