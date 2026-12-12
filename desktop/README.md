# 独立 Windows 应用

桌面应用使用 Windows 原生 WPF 界面，随包携带 Node v24.18.0。最终用户无需安装 Codex、Node、Python 或开发工具。需要 Windows 10/11 x64、系统 .NET Framework 4.8，以及支持 CLI 的嘉立创 EDA 专业版；本机实测 EDA V4.1.117。

## 使用

使用安装包选择新的安装目录，或解压便携 ZIP，双击 HardwareDesignAgent.exe。打开“模型与环境”，配置 DeepSeek 或兼容 API、嘉立创程序位置和设计保存位置。密钥默认仅在本次会话使用；选择记住时以当前 Windows 账户的 DPAPI 加密形式保存。

输入新建设计需求，或选择已有设计填写改版需求。模型只读查询真实器件与工程，计划页列出器件、目标值、连接或保留约束。核对后勾选确认再执行，右侧显示实际步骤。完成后可预览图纸、打开嘉立创工程及制造文件。模型 API 按用户账户计费，程序在本机运行工程操作，不附带模型 Token。

嘉立创程序路径留空时，应用先查找 PATH。没有命中时，它会在常见 Windows 安装目录查找客户端，并可在“模型与环境”点击“选用此路径”。已验证的改版会打开“改版对比”，列出前后铜线、过孔、飞线、DRC、制造文件和可计算的电路参数。打开已有工程时，若文件摘要已变化，界面将对比标为已保存的记录。

每个完成的设计保存为独立 design 文件夹，包含 design.json、circuit.json、可编辑 project、图纸预览、BOM、Gerber 和 verification.json。后续在“选择已有设计”中打开 design.json。用户在 EDA 中改动文件后，原检查状态会显示为待核对，并明确标为上次检查记录。

“打开计划”读取已保存的 desktop-plan.json。计划摘要覆盖展示的器件规格、原文、实际执行定义和基准工程。新建板执行中断后，重启应用，点击“打开生成任务”，选择执行目录中的 task.json，再点击“继续上次生成”。程序从当时确认的计划和草稿创建新副本，补齐缺失的原理图导线或网络标签。原任务保留在原目录。恢复后的 PCB 重新执行布局、布线和检查。改版任务保留独立的执行记录。

“查看示例成品”读取随包的历史 RC 实测结果，界面会标为已保存记录。它不代表本次新执行。

实测覆盖无源 RC 双层板生成，以及锁定旧连接和走线的同封装换料。安装版的“新增测试点示例”已通过真实 DeepSeek Flash 规划、界面核对和嘉立创局部补线。TP1 接到 `OUT`，原有 21 段铜线全部保留，仅新增 5 段。重开后 ERC 错误与警告、飞线及 DRC 违规均为 0，制造包核对通过。隐藏会话未能加载工程时，可在“模型与环境”启用“显示嘉立创执行窗口”。移动旧器件、迁移旧连接、重布旧线和复杂指标会返回待确认。RC 指标按理想空载模型计算。 [桌面模型记录](examples/testpoint-ui/planning-record.json) · [安装版复验](examples/testpoint-ui/result.json)

## 实际界面运行

用 Preview.6 安装版打开已保存的 RC 计划，确认后可以从空工程生成原理图和 PCB。该次桌面实测使用隔离配置，实际完成 21 段铜线和重开检查，ERC 错误、警告、飞线及 DRC 违规均为 0。视频前半段取自实际操作窗口，后半段展示同版本跑过的换料和缺参数案例。 [91 秒桌面演示](examples/desktop-demo/desktop-demo.mp4) · [界面执行记录](examples/desktop-demo/result.json)

没有模型密钥时，可以解压 RC 示例计划，点击“打开计划”，选择 `desktop-plan.json` 并核对后执行。该次新建仍通过本机嘉立创 CLI 生成工程和制造资料。 [RC 示例计划 ZIP](examples/desktop-demo/rc-sample-plan.zip)

已通过桌面按钮载入公开 RC 需求、真实调用 DeepSeek Flash、展示并核对计划、生成空工程、布局布线和关闭重开复验。实际结果为 4 个器件、3 个网络、21 段铜线，ERC 错误与警告、飞线和 DRC 违规均为 0。该次规划与执行使用随包 Node 运行；API 凭据从启动进程环境读取，没有写入安装包或模型记录。

[模型记录](examples/ui-smoke/planning/planning-record.json) · [独立应用运行说明](examples/ui-smoke/run.json) · [可编辑工程](examples/ui-smoke/design/project) · [复验证据](examples/ui-smoke/design/verification.json)

安装版 Preview.1 已校验 55 个随包文件。用安装后的应用执行自然语言换料，将 R1 改为 20 kΩ 并同步 BOM。关闭重开后核对通过，原有 21 段铜线保留，飞线和 DRC 违规均为 0。 [安装校验](examples/package-smoke/run.json) · [换料复验](examples/package-smoke/revision.json)

桌面执行服务已完成 RC 断点恢复联测。复用 7 段导线和 6 个标签，并补齐 1 段导线与 2 个标签。重开后飞线、DRC 违规及 ERC 错误和警告均为 0，完成 BOM 和含通孔钻孔的 Gerber 导出。 [恢复复验](examples/recovery/result.json) · [原理图图元对比](examples/recovery/wiring-comparison.json)

![真实独立应用运行结果](examples/ui-smoke/desktop-preview.jpg)

## 从源码构建

在 Windows 开发环境安装 Node v24.18.0，系统须有 .NET Framework C# 编译器及 WPF 引用程序集。本仓库已保存该 Node 版本的完整许可，来源及组件说明见 [THIRD-PARTY.md](THIRD-PARTY.md)。更新运行时版本时需同步核对许可。

```powershell
./desktop/build-desktop.ps1 -Output desktop/dist/my-build -Version 0.1.0-preview.7
./desktop/package-desktop.ps1 -ApplicationFolder desktop/dist/my-build
```

构建不会覆盖现有输出目录。生成原生 EXE、随包运行环境、便携 ZIP 与自解包安装程序。安装程序只写入新选择的目录，不覆盖已有安装；源码和运行组件许可随包提供。

build-info.json 记录源码基准提交、工作区是否有未提交修改，以及实际分发文件的 SHA-256。打包前会核对完整文件清单；文件变化、增加或缺失时要求重新构建。

可在新的工作区目录验证安装包，不写入系统安装位置：

```powershell
./desktop/verify-package.ps1 -ApplicationFolder desktop/dist/my-build -Target desktop/runs/install-test -Report desktop/runs/install-test.json
```

## 使用安装版复跑案例

在源码根目录运行以下命令，路径指向已经解包的应用。示例使用嘉立创专业版 V4.1.117。五个案例运行同一安装版自带的 Node 和程序模块。

```powershell
$env:LCEDA_SHOW_WINDOWS = '1'
$app = (Resolve-Path 'desktop/runs/install-test').Path
& (Join-Path $app 'runtime/node.exe') desktop/verification/replay-release.ts $app desktop/runs/release-replay
```

脚本把保存的真实 DeepSeek 回复交给安装版规划器，实跑新建 RC 板、用同一块新板换料，以及缺参澄清。两个 555 案例从同一标准基准分别执行 R7 换料与局部补线，复验既有铜线和过孔。结果保存在 `desktop/runs/release-replay/release-replay.json`，同目录还有每次计划和执行的工程证据。该流程无需模型密钥。 [实时模型流程](../eda-generation/README.md)

Preview.6 已完成同版本复跑。RC 板生成 21 段铜线，换料后逐段保留铜线，缺参数案例停在待确认。两份原理图均由本次安装版直接导出，回放中的操作时间来自这次执行记录。 [三例记录](examples/release-replay/result.json) · [操作记录](examples/release-replay/execution.txt) · [72 秒实测回放](examples/release-replay/hardware-agent-replay.mp4)

本机有 FFmpeg 时，可以把实际输入、工程预览和核对结果做成视频回放。

```powershell
./desktop/verification/render-replay-video.ps1 -ReplayFolder desktop/runs/release-replay -OutputFolder desktop/runs/replay-video
```

对已有记录重新导出原理图预览，可运行 `desktop/verification/reexport-replay-previews.ts`，传入回放目录和新输出目录。生成视频时用 `-SchematicPreviews` 指向该输出目录。

## 多模型评测

评测实时调用模型，用同一份嘉立创网表、BOM 和真实器件库查询记录作工具数据。用例覆盖新建 RC 板、缺参澄清、同封装换料、局部补线及超范围拦截。报告记录用例摘要、提交、首轮计划通过率、耗时、Token 用量和服务返回的模型标识。首轮通过表示模型第一次给出完整计划或澄清结果时就符合预期，期间可以调用工具。

| 厂商 | 本机凭据环境变量 | 默认模型 |
| --- | --- | --- |
| DeepSeek | `DEEPSEEK_API_KEY` | `deepseek-flash` |
| 通义千问 | `DASHSCOPE_API_KEY` | `qwen3.5-plus` |
| 智谱 | `ZHIPUAI_API_KEY` | `glm-4.5-air` |

如需替换模型或服务地址，可分别设置 `DEEPSEEK_MODEL`、`DASHSCOPE_MODEL`、`ZHIPUAI_MODEL`，或同前缀的 `_BASE_URL`。每次请求默认等待 90 秒，通过 `EDA_AGENT_TIMEOUT_MS` 配置。工具调用轮按厂商兼容格式发送，最终结果仍由本地规则校验。 [DeepSeek 接口](https://api-docs.deepseek.com/api/create-chat-completion/) · [通义千问接口](https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions) · [智谱接口](https://docs.bigmodel.cn/api-reference/模型-api/对话补全)

```powershell
node desktop/verification/benchmark-models.ts desktop/runs/model-smoke --providers deepseek
```

最终对照使用同一提交构建的安装版，并在该提交下执行全部厂商。工具会验证安装清单与用例提交的一致性，每次使用新报告目录。缺少某厂商的本机凭据时，该厂商在报告里标记为待配置。

```powershell
$app = (Resolve-Path 'desktop/runs/install-test').Path
& (Join-Path $app 'runtime/node.exe') desktop/verification/benchmark-models.ts desktop/runs/final-model-benchmark --install $app
```

## 开发测试

开发测试可将配置与设计数据隔离在工作区：

```powershell
./desktop/dist/my-build/HardwareDesignAgent.exe --profile "$PWD/desktop/runs/profile" --workspace "$PWD/desktop/runs/workspace"
node --test desktop/*.test.ts eda-generation/*.test.ts eda-acceptance/*.test.ts
```

安装本机嘉立创专业版后，可以用下面的命令复现原理图断点恢复。脚本会为 RC 示例创建新副本，模拟一段导线和另一处网络标签尚未写入，调用桌面应用的本机执行服务续跑，并在重开后逐项比对原草稿的图元和最终工程。

```powershell
$env:LCEDA_SHOW_WINDOWS = '1'
node desktop/verification/interrupted-generation.ts
```

配置默认保存在本机 LocalAppData/HardwareDesignAgent，设计默认保存在 Documents/HardwareDesignAgent。安装目录中不保存用户密钥或生成任务。

#嘉立创EDA AI生态热身赛
