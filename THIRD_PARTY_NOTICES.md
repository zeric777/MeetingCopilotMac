# 上游与许可

正式应用直接基于 [JWM0203/MeetingCopilot](https://github.com/JWM0203/MeetingCopilot)，冻结提交337973a0a2e34424fb541a158d89533b5c4514cd。上游Apache License 2.0、作者/版权和README保留在app/；Mac修改包括native/mac、electron/macNative.ts、Codex适配、双答界面、项目资料、联网搜索及平台配置，详见docs/feature-parity.md。

原有第三方运行依赖随原Electron产品打包；没有下载ASR模型。Apple系统框架由macOS提供；Codex调用本机官方程序，不改其程序或复制他处订阅令牌。

## 离线拼音词库（2026-10-26）

来源：dongyuwei/web-pinyin-ime，固定提交ee505cf7bab43cf70dcc2540579027aea432f28a。词库源于Android PinyinIME，采用Apache License 2.0；原始词库Git blob为05222277786bb929d00cf2a4f25cd9120e872ae9。

原始NOTICE与LICENSE保留在app/resources/pinyin/vendor，随应用作为resources/pinyin/vendor发布。应用仅将词库解析为每键最多128项的本地JSON，摘要见manifest；没有接入原站UI、React17、lodash或dawg-lookup，不执行远程代码。输入源桥、查词和界面由本移植项目实现。
