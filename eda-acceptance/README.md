# 嘉立创 EDA 硬件设计 Agent（开发中）

项目目标是独立运行的硬件设计 Agent，支持从需求生成可编辑原理图、完成 PCB 布局布线，并在改版后复验。RC 单例的模型规划与生成布线已通过实测，自动增量改版与独立桌面界面继续开发。 [立项目标](立项目标.md) · [生成模块](../eda-generation/README.md)

当前可运行的是改版验收模块。将两份已保存的嘉立创 EDA `.eprj3` 工程和一份改版需求交给程序，先核对原句和检查项，再执行本地验收，输出逐项结论与证据。 [验收模块测试](验收表.md) · [演示脚本](演示脚本.md)

#嘉立创EDA AI生态热身赛

## 原文与检查项核对

模型输出按顺序为每项检查附上 `sources` 原文引用。程序逐句展示需求、对应检查项和授权范围，缺少整句引用或引用与原文不同都会标为待处理。引用只证明能找到对应文字，工程师仍需核对语义、否定条件和授权范围。

首次解析和旧计划均返回退出码 `3`，表示待确认。使用 `--save-plan <新文件.json>` 保存候选计划。核对后用 `--confirm-plan <核对摘要>` 明确确认，随后用 `--plan` 运行验收。确认记录保存在计划旁的 `.approval.json` 文件，绑定完整需求、检查项、原文引用和基准数据，任一内容变动都须再次确认。带澄清问题或缺少原文引用的计划需先补充。

以下本地例子读取已有 EDA 导出快照，展示 C2 计划。示例的检查项沿用此前 DeepSeek 输出，原文引用由本次开发补充。查看核对结果后，将命令中的摘要替换成屏幕上显示的完整摘要。

```powershell
$baseline = 'eda-cli-validation/catalog-mismatch/recheck-exports/baseline'
$revision = 'eda-cli-validation/catalog-mismatch/recheck-exports/corrected'
$planFile = 'eda-cli-validation/catalog-mismatch/recheck-review-plan.json'
$saved = Get-Content -LiteralPath $planFile -Raw -Encoding UTF8 | ConvertFrom-Json
$catalog = 'eda-cli-validation/catalog-mismatch/catalog.json'
node eda-acceptance/agent-cli.ts $baseline $revision $saved.requirement $catalog --plan $planFile --review-plan --format markdown
# 逐项核对后，填写显示的完整摘要
node eda-acceptance/agent-cli.ts $baseline $revision $saved.requirement $catalog --plan $planFile --confirm-plan '<核对摘要>' --format markdown
node eda-acceptance/agent-cli.ts $baseline $revision $saved.requirement $catalog --plan $planFile --format markdown
```

确认命令只保存该计划的本地确认记录，实际验收由下一次命令执行。 [核对示例](demo-reports/c2-review.md)

## 三组工程案例

使用 Node.js 24、支持 CLI 的嘉立创 EDA 专业版桌面客户端和模型凭据 `DEEPSEEK_API_KEY`。本项目使用 V4.1.117 实测。将 `eda-acceptance` 与 `eda-cli-validation` 放在同一个项目根目录，然后从该根目录在 PowerShell 执行整段命令。

```powershell
node eda-acceptance/agent-cli.ts --case material --save-plan 'material-plan.json' --format markdown
node eda-acceptance/agent-cli.ts --case material --plan 'material-plan.json' --review-plan --format markdown
# 核对后，填写显示的完整摘要
node eda-acceptance/agent-cli.ts --case material --plan 'material-plan.json' --confirm-plan '<核对摘要>' --format markdown
node eda-acceptance/agent-cli.ts --case material --plan 'material-plan.json' --format markdown
```

| 案例 | 预期结论 | 输入工程 |
| --- | --- | --- |
| `renumber` | 位号重排获准，SDA/SCL 连线通过 | [I²C 基准版](../eda-cli-validation/i2c/projects/baseline/i2c-acceptance-1796449335781.eprj3) → [纯重排版](../eda-cli-validation/i2c/projects/renumbered/i2c-acceptance-1796449335781.eprj3) |
| `swap` | 位号重排获准，P102-1 和 P102-2 接反 | [I²C 基准版](../eda-cli-validation/i2c/projects/baseline/i2c-acceptance-1796449335781.eprj3) → [接反版](../eda-cli-validation/i2c/projects/swapped/i2c-acceptance-1796449335781.eprj3) |
| `material` | C2 改值通过，料号 C169112 实际为 10 nF，物料失败 | [C2 基准版](../eda-cli-validation/catalog-mismatch/projects/baseline/i2c-acceptance-1796449335781.eprj3) → [改值版](../eda-cli-validation/catalog-mismatch/projects/revised/i2c-acceptance-1796449335781.eprj3) · [物料规格](https://item.szlcsc.com/180497.html) |

默认输出 JSON，加 `--format markdown` 查看中文报告。`--output` 保存报告文件，报告里的相对工程路径从项目根目录开始计算。`0` 表示验收通过，`2` 表示验收失败，`3` 表示待确认，`1` 表示运行错误。接反与物料两个案例预期返回 `2`。

## C2 修正后的三轮复验

三轮都使用同一份基准工程与检查项。按上面的本地例子核对并确认示例计划，再执行下面的命令。每轮会从真实工程重新导出 BOM 和网表。 [基准工程](../eda-cli-validation/catalog-mismatch/projects/baseline/i2c-acceptance-1796449335781.eprj3) · [待核对计划](../eda-cli-validation/catalog-mismatch/recheck-review-plan.json)

```powershell
$plan = 'eda-cli-validation/catalog-mismatch/recheck-review-plan.json'
$cases = [ordered]@{ 'c2-first' = 2; 'c2-fixed' = 0; 'c2-regression' = 2 }
foreach ($case in $cases.Keys) {
    node eda-acceptance/agent-cli.ts --case $case --plan $plan --format markdown
    if ($LASTEXITCODE -ne $cases[$case]) { throw "案例 $case 的退出码与预期不符，实际为 $LASTEXITCODE" }
}
Write-Host '三个案例均得到预期的验收结论'
```

| 送验 | 结论 | 证据 |
| --- | --- | --- |
| 首次送验 | 失败 | C2 原理图为 100 nF，BOM 的 C169112 实际为 10 nF。 [报告](demo-reports/c2-first.md) |
| 修正后 | 通过 | C2 改用 100 nF 的 C168753，EDA 封装一致，两颗料独立规格均为 2.54 mm 直插。 [报告](demo-reports/c2-fixed.md) |
| 修正后误改接线 | 失败 | C2 和换料通过，P2-1 与 P2-2 的 SDA/SCL 互换。 [报告](demo-reports/c2-regression.md) |

两分钟中文演示按三份实测报告回放验收证据。 [演示视频](demo-reports/c2-recheck.mp4) · [演示脚本](演示脚本.md#c2-修正与复验)

修正版通过嘉立创 API 更新 C2 的采购料号和物料属性，沿用工程里已有的符号和封装。接反版在修正版上对调 P2 的 SDA/SCL 连接，沿用原位号，使前后两份送验工程只在连线上产生验收差异。

电容换料授权需要新版料号的独立容量规格、两版 BOM 的 EDA 封装、两款物料的独立封装规格。物料规格 JSON 的 `package` 由可追溯来源提供，使用一致的表述，例如 `直插，脚距 2.54 mm`，证据缺失时给出「待确认」。 [旧料规格](https://item.szlcsc.com/180497.html) · [新料规格](https://item.szlcsc.com/180136.html)

## 离线回归

从工作区根目录运行以下命令。使用 Node.js 24，测试直接读取仓库旁的 `eda-cli-validation` 快照。

```powershell
node --test eda-acceptance/*.test.ts
```

`readDesign` 读取同一导出前缀下的 `-components.json`、`-bom.tsv` 和 `-netlist.net`。`compareDesigns` 对齐同源单页工程的图元，返回位号、物料身份和连线的变化。`checkCapacitor` 单独判定原理图标称值，并按供应商、料号和制造商型号匹配物料规格证据。

测试使用嘉立创 EDA V4.1.117 导出的真实工程副本。位号重排用例覆盖 33 个器件。规格不一致用例把 C2 的原理图标称值从 `10nF` 改成 `100nF`，BOM 仍用 `C169112`。C1 用例覆盖缺少独立物料证据时的「待确认」。[C169112 立创商城规格](https://item.szlcsc.com/180497.html)

当前支持 Protel2 网表和 Tab 分隔 BOM。两版图页或图元身份无法可靠对齐时，比较会返回错误并指出待确认的位置。

## I²C 接反对照

`eda-cli-validation/i2c` 包含嘉立创 EDA 保存并重新打开的三版 `.eprj3` 工程和实际导出快照。基准版连接 `P1-1 / P2-1` 到 SDA，`P1-2 / P2-2` 到 SCL。纯重排版把两个连接器改为 `P101` 和 `P102`。接反版在重排基础上把 `P102` 的两个信号脚对调。

离线规则根据稳定图元身份对齐引脚。只有两条同名且具备保留端点的网络各交换一个端点，而且两个端点来自同一器件时，报告才会给出引脚互换归因。

## 自然语言入口

配置 `DEEPSEEK_API_KEY` 后，以下命令用公开示例调用 DeepSeek Flash，生成待核对计划。使用其他兼容 Chat Completions 的服务时，同时设置 `EDA_AGENT_BASE_URL`、`EDA_AGENT_API_KEY` 和 `EDA_AGENT_MODEL`。基址填写服务的 API 根路径，例如 `https://example.com/v1`。

```powershell
node eda-acceptance/agent-cli.ts --demo
node eda-acceptance/agent-cli.ts --i2c-demo
```

### 直接验收 `.eprj3` 工程

使用嘉立创 EDA 专业版桌面客户端的 `lceda-pro.exe`。已在 V4.1.117 上实测。命令依次打开两个工程的临时副本，自动读取原理图器件、BOM 和网表，然后关闭本次打开的会话。两版须是已经保存的同源单页工程，每个 `.eprj3` 文件和相邻的 `sch` 目录一并保留。

```powershell
node eda-acceptance/agent-cli.ts --i2c-project-demo
node eda-acceptance/agent-cli.ts --projects 'C:\project\old\board.eprj3' 'C:\project\new\board.eprj3' 'SDA 和 SCL 保持原有连线，允许全板重新分配位号'
```

如果终端找不到 `lceda-pro.exe`，把客户端安装目录加入 `PATH`，或用 `LCEDA_CLI` 指定可执行文件的完整路径。`--projects` 的改版需求后面可以附上物料规格 JSON 的路径。已经导出的数据可以继续传入两个快照文件名前缀。

```powershell
node eda-acceptance/agent-cli.ts '<基准导出前缀>' '<新版导出前缀>' 'C2 改为 100 nF，保持全板连线不变' '<物料规格文件>'
```

模型工具读取基准位号、BOM 标称值、封装提示和网表名称。当前支持电容改值、指定网络或全板的连线保持、同封装换料授权和批量重排位号授权。

