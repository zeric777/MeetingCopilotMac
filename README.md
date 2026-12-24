# MeetingCopilot for Mac

[JWM0203/MeetingCopilot](https://github.com/JWM0203/MeetingCopilot) 的 macOS 适配版：实时转写会议内容，并用你自己的 API Key 生成回答建议。

A macOS port of MeetingCopilot: live transcription plus answer suggestions, using your own API key.

基于上游提交 `337973a`，沿用原版的界面和功能，另外加了下面这些内容。

## 界面预览

> 截图是 App 的真实界面；其中的对话、回答、公司和项目都是虚构示例，不是模型的真实输出。

**主界面**：左边实时转写，中间 DeepSeek，右边 Codex。

![主界面，浅色主题：左边转写，中间 DeepSeek 回答，右边 Codex 回答](docs/images/main-light.png)

![主界面，深色主题](docs/images/main-dark.png)

**项目资料**：填写目标公司、岗位和招聘信息，导入自己的项目资料。

![项目资料面板](docs/images/projects.png)

**一键截屏**：第一次打开截图工具时，绑定你自己的快捷键。

![设置一键截屏快捷键](docs/images/shortcut.png)

## 新增功能

- **本机语音识别**：用 Apple 系统识别，音频不上传。通过 ScreenCaptureKit 读取电脑声音，不需要 BlackHole。
- **两家同时回答**：左边是转写，中间是 DeepSeek，右边是 Codex。两份答案独立显示，一家出错不影响另一家。
- **项目资料按题引用**：导入自己的 Markdown 资料后，只有问到个人经历或项目时才会引用，通用问题不带个人资料。
- **追问接上文**：能识别"其中""刚才说的"这类指代，接着上一个项目回答。
- **目标公司与岗位**：填公司名和职位，联网整理公开资料，也可以粘贴招聘信息。
- **构造示例标注**：资料里没有合适经历时，模型构造的例子会标明"构造示例 · 非资料事实"。
- **一键截屏提问**：第一次打开截图工具时绑定你自己的快捷键，按一下就截图、复制，并自动交给两家模型。
- **离线拼音输入**、答案中英互译、全局快捷键呼出。

## 环境要求

- Apple Silicon，macOS 14 或以上
- Node.js 22 或以上，Xcode Command Line Tools
- DeepSeek API Key；想用 Codex 的话，还需要安装并登录官方 Codex

## 下载和安装

目前没有打包好的安装包，需要在自己的 Mac 上构建一次。打开“终端”，依次运行：

```sh
git clone https://github.com/zeric777/MeetingCopilotMac.git
cd MeetingCopilotMac/app
npm ci
cd ..
bash scripts/build.sh
bash prototypes/capture-compare/build.sh
open .
```

1. 打开 `MeetingCopilot.app`，按向导填入 Key。
2. 打开 `CaptureCompare.app`（截图工具），设置一键截屏快捷键。

这两个 App 要留在这个文件夹里，移走后截图就不能自动交给 MeetingCopilot。

## 一键截屏

- **绑定按键**：第一次打开截图工具，点“设置快捷键”，再按一组你喜欢的键，例如 Control＋2。以后可以点“更改快捷键”重新绑定。
- **按键限制**：需要带 Control、Option，或单独使用 F1–F20。系统或其他软件已经占用的组合会提示你换一组。
- **授权**：点“允许屏幕录制”，在系统设置里打开开关，再重新打开截图工具。
- **使用**：先切到要截的窗口，再按快捷键。MeetingCopilot 开着时，截图会自动发给两家模型；没开时只复制到剪贴板。
- 关闭面板后仍在后台运行；完全退出截图工具后，快捷键失效。

更新代码并重新构建后，macOS 可能要求重新授权。

## 测试

```sh
cd app
npm run typecheck
npm test
```

`bash scripts/verify.sh` 会跑完整流程，包括打包、签名和界面测试，只能在 Mac 上运行。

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
