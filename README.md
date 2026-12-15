# Zotero 文献梳理助手

[![Latest release](https://img.shields.io/github/v/release/C71i/zotero-literature-bridge)](https://github.com/C71i/zotero-literature-bridge/releases/latest)
[![License](https://img.shields.io/github/license/C71i/zotero-literature-bridge)](LICENSE)

> **当前版本：v2.11.1** · 面向 Zotero 的论文全文处理插件，整合 PDF 解析、证据导向的知识提取、全文翻译与文献归档。

## 项目简介

文献梳理助手将论文解析、AI 阅读辅助和结果归档整合到 Zotero 工作流中。插件优先复用文献条目下已有的全文 Markdown；缺少 Markdown 时调用 MinerU 解析 PDF；随后按需调用 DeepSeek 或其他 OpenAI 兼容接口提取研究素材或翻译全文，最终生成 Markdown 文件并关联至原文献条目。

```text
Zotero 文献 → 全文 Markdown / MinerU PDF 解析
           → 分块处理 → AI 接口分析或翻译 → 结构校验
           → 本地 Markdown 文件 + Zotero 子附件
```

## 当前版本能力

- **全文来源识别与复用**：从文献条目或 Markdown 附件启动任务；优先复用现有全文，避免重复解析。仅在没有可用 Markdown 时使用 MinerU 解析 PDF。
- **多接口 AI 配置**：默认使用 DeepSeek 官方接口，也可在设置中填写其他 OpenAI 兼容的 API 请求地址、API Key 和模型名称；支持基础 `/v1` 地址或完整的 `.../chat/completions` 地址，并可为兼容接口选择推理强度（默认关闭推理）。
- **结构化知识提取**：默认聚焦概念定义、被引理论与数据、研究范式、方法名称和生理机制等可复用内容；可切换综合快读模式，并通过设置控制分析栏目、详略和引用数量。
- **引用证据回查**：提取可核验的原文片段，匹配正文引文与文末参考文献；保留可识别的引用编号、DOI 和出处信息。无法可靠匹配时提示核查，不将猜测当作事实。
- **全文 Markdown 翻译**：将 MinerU 解析后的 Markdown 分块翻译为简体中文，尽量保留标题、链接、代码、公式和表格结构。译文写入原文件夹或用户指定目录，并作为 Markdown 子附件添加到对应 Zotero 条目。
- **批量分析与导出**：多选文献后按顺序处理；可批量导出分析笔记，任务窗口显示当前阶段并允许停止后续任务。
- **断点续跑与错误诊断**：分析片段写入本地检查点，失败后可继续已完成任务；错误日志记录脱敏后的阶段、状态和计数信息，辅助排查网络、超时及格式错误。
- **可定制与可配置**：可调整分析内容，记住导出目录；支持更换插件管理器中显示的名称和图标。

## 工程设计

- **长文本处理**：按段落与长度拆分全文，分块调用模型并合并结果，降低单次上下文与输出长度压力。
- **流式通信与任务控制**：支持 SSE 流式和一次性 JSON 响应，展示阶段进度；分别识别等待超时、正文停滞、请求结束和用户取消。
- **模型输出验证**：检查结构化字段、引用对应关系、翻译行数、链接占位符与表格列结构。可恢复的翻译格式错误会自动拆分当前文本块并重试。
- **安全归档**：原始 Markdown 保留不动；译文先完成并通过校验，再写入新文件并导入 Zotero。重名文件自动编号，不覆盖已有文件。

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 插件开发 | TypeScript、Zotero 插件接口、XPCOM |
| PDF 解析 | MinerU API v4 |
| 文本分析与翻译 | DeepSeek / OpenAI 兼容 Chat Completions API、SSE / JSON |
| 数据与文件 | JSON 结构化输出、Markdown、本地检查点、Zotero 附件 API |
| 构建 | Node.js、npm、zotero-plugin-scaffold |

## 安装与配置

1. 从 [GitHub Releases](https://github.com/C71i/zotero-literature-bridge/releases/latest) 下载当前版本安装包。
2. 在 Zotero 的“工具 → 插件”中安装 XPI，并重启 Zotero。
3. 在 Zotero 设置中打开“文献梳理助手”，按需配置 API 请求地址、模型名称和 API Key。默认地址为 DeepSeek 官方接口；使用其他服务时可填写如 `https://your-api-endpoint.com/v1` 的基础地址或完整 `.../chat/completions` 地址。已有全文 Markdown 时无需 MinerU Token；只有需要解析 PDF 时才需填写 MinerU Token。
4. 选中文献或全文 Markdown 附件，右键打开“文献梳理助手”子菜单，选择分析、翻译或导出功能。

插件面向 Zotero 10.0.6–10.0.x。API 密钥保存在本机 Zotero 首选项中，界面会遮挡输入，但本地首选项文件未加密。脱敏日志不记录密钥、论文正文、标题或原始响应。

## 构建

需要 Node.js 与 npm：

```powershell
npm install
npm run build
```

生成安装包：`.scaffold/build/文献梳理助手.xpi`

## 使用边界

- 分析和翻译会将所选全文文本发送给配置的 AI 服务，并产生相应 API 用量。
- 非 DeepSeek 接口会使用通用 Chat Completions 参数，不发送 DeepSeek 专用参数，默认附带 `reasoning_effort: none` 以节省输出长度；若服务商不支持该参数，请在设置中改为“不指定”。模型需返回最终文本内容，具体模型和接口能力以服务商为准。
- 任务按顺序执行，不并行发送；停止操作不能保证服务端已接收的请求立即停止或不计费。
- 引用、DOI、原文摘录与章节位置仍需人工核验；OCR 质量、Markdown 转换质量及参考文献格式会影响结果。
- 翻译保留 Markdown 结构，但不翻译图片内容。将译文保存到不同目录时，相对图片链接可能需要同时复制资源。
- 分析检查点保存在本机 Zotero 数据目录，不属于 Zotero 同步附件；日志仅在用户配置目录后保存。

## 项目实践价值

该项目围绕论文阅读中的重复解析、长文本超限、模型输出不稳定、批量失败难续跑和结果归档分散等问题，构建了从全文输入到知识提取、翻译、校验和附件管理的完整处理链路。工程重点在于复用已有数据、控制长任务风险、保证生成文件可追溯，并使失败状态便于定位。

### 简历描述参考

**Zotero 文献梳理助手｜TypeScript**

- 开发 Zotero 插件，集成 MinerU PDF 解析与 OpenAI 兼容 AI 流式接口，实现论文全文知识提取、Markdown 翻译及 Zotero 附件归档。
- 面向长文本实现分块请求、进度与取消控制、本地检查点续跑，以及结构化输出校验和异常翻译分块恢复。
- 设计全文 Markdown 优先复用、可配置分析栏目和脱敏错误日志，提升重复任务效率与故障可诊断性。

性能和成本收益如需量化，建议依据实际处理数据补充，不使用未经测量的指标。

## 许可

本项目基于 [Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template) 初始化，采用 AGPL-3.0-or-later。分发修改版时请遵循该许可要求。
