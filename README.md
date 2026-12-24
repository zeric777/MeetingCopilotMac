# MeetingCopilot for Mac

[JWM0203/MeetingCopilot](https://github.com/JWM0203/MeetingCopilot) 的 macOS 适配版：实时转写会议内容，并用你自己的 API Key 生成回答建议。

A macOS port of MeetingCopilot: live transcription plus answer suggestions, using your own API key.

基于上游提交 `337973a`，沿用原版的界面和功能，另外加了下面这些内容。

## 新增功能

- **本机语音识别**：用 Apple 系统识别，音频不上传。通过 ScreenCaptureKit 读取电脑声音，不需要 BlackHole。
- **两家同时回答**：左边是转写，中间是 DeepSeek，右边是 Codex。两份答案独立显示，一家出错不影响另一家。
- **项目资料按题引用**：导入自己的 Markdown 资料后，只有问到个人经历或项目时才会引用，通用问题不带个人资料。
- **追问接上文**：能识别"其中""刚才说的"这类指代，接着上一个项目回答。
- **目标公司与岗位**：填公司名和职位，联网整理公开资料，也可以粘贴招聘信息。
- **构造示例标注**：资料里没有合适经历时，模型构造的例子会标明"构造示例 · 非资料事实"。
- **截图提问**：截图复制到剪贴板后，自动交给两家模型。
- **离线拼音输入**、答案中英互译、全局快捷键呼出。

## 环境要求

- Apple Silicon，macOS 14 或以上
- Node.js 22 或以上，Xcode Command Line Tools
- DeepSeek API Key；想用 Codex 的话，还需要安装并登录官方 Codex

## 构建

```sh
cd app
npm ci
cd ..
bash scripts/build.sh
```

构建完成后，在项目根目录打开 `MeetingCopilot.app`，按向导填入 Key 即可。

测试：

```sh
cd app
npm run typecheck
npm test
```

`bash scripts/verify.sh` 会跑完整流程，包括打包、签名和界面测试，只能在 Mac 上运行。

`prototypes/capture-compare` 是独立的截图小工具（Control＋2 截图并复制），用 `bash prototypes/capture-compare/build.sh` 构建。

## 隐私

- 仓库里不含任何 API Key。Key 在应用里填写，由系统加密存储，只保存在你的电脑上。
- 会话、简历和项目资料保存在 `~/Library/Application Support/MeetingCopilotMac/`。
- 提问时，问题和相关资料会发给你启用的模型服务商。开启双答时，两家都会收到。
- 联网整理公司资料时，搜索词只包含公司名和职位；已保存的招聘信息会发给 DeepSeek 用于整理。

## 已知限制

- "隐身"开关使用 macOS 的窗口内容保护，不保证在所有录屏或共享软件里都不可见。
- 模型可能答错，使用前请自己核对。
- 请只在规则允许的场合使用，并在录音或转写前征得对方同意。不要用于考试或禁止使用辅助工具的面试。

## 许可

沿用上游的 [Apache License 2.0](LICENSE)。上游作者 JWM0203，修改说明和第三方来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
