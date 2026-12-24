# 原版对齐

基准为JWM0203/MeetingCopilot提交337973a0a2e34424fb541a158d89533b5c4514cd；文件清单及SHA256见upstream-manifest.json，自动结果见../build/port-parity.json。

| 原功能 | Mac版处理 | 验证边界 |
| --- | --- | --- |
| 主面板/双栏/提词/顶部按钮 | 原App、CSS、转写与回答组件不改 | 源码摘要＋实际包浅深色截图 |
| 手动/划词/持续自动回答 | 原实现，文字请求可接DeepSeek/Codex | 原测试＋Codex假进程；真实回复待验 |
| 中文/英文UI与回答语言/主题/字号/HUD | 原实现保留 | 原测试＋打包界面；长时待验 |
| 多会话/更名/删除/资料保存 | 原实现保留 | 原测试；真实资料未读写 |
| 简历/JD导入与PDF/Word解析 | 原解析/本机文件对话框保留 | 上游虚构PDF/docx测试 |
| 行翻译/滚动备忘/DeepSeek预热 | 原流程保留；Codex走同文字入口，专属KV预热跳过 | 原测试＋协议替身；真实费用/质量待验 |
| 截图选区/视觉问答 | 原截屏/选区/视觉提供方保留 | 原测试与代码对照，权限/真实视觉待验 |
| 多ASR/独立麦克风/对方通道 | 原后端全部保留，另增Apple本机桥接；默认SCK电脑音频 | 双路/PCM/取消替身；真实识别与资源待验 |
| 五步向导/配置/服务测试/诊断 | 原结构保留，平台选项与Mac推荐方案适配 | 原测试＋五步打包截图 |
| 托盘/全局热键/隐藏/开机选项 | 原逻辑保留 | 原测试；本机长期/登录项人工待验 |
| 隐身/录屏排除 | 原开关保留 | macOS不保证与Windows同效，不声称全覆盖 |

当前8处原渲染文件变更：audio/micCapture.ts、components/SettingsPanel.tsx、i18n.tsx、onboarding/OnboardingApp.tsx、onboarding/i18n.ts及Provider/Connection/Complete三个步骤。仅音频桥接、后端选项和平台说明，没有另做主界面或CSS。
