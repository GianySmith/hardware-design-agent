# PCB 生成与布线迭代

已实现两条实测链路。第一条从已有原理图导入并布线，第二条由云端模型查询真实器件、生成电路定义，再从空工程生成原理图与 PCB。当前端到端实测对象为无源 RC 滤波板，通用复杂电路的覆盖仍需扩展。

## 从需求生成原理图和 PCB

配置 `DEEPSEEK_API_KEY`，或同时配置 `EDA_AGENT_BASE_URL`、`EDA_AGENT_API_KEY`、`EDA_AGENT_MODEL`。规划阶段发送需求及必要的公开器件数据给模型服务，工程操作和检查通过本机嘉立创完成。

```powershell
node eda-generation/plan-cli.ts eda-generation/examples/rc-filter.txt eda-generation/runs/my-rc-plan
```

规划返回退出码 3。打开输出目录中的 review.md，核对原文、器件、规格和连线。需要澄清时，只保存问题与运行记录。定义完整时保存 circuit.json，核对后执行生成。

```powershell
node eda-generation/generate-cli.ts eda-generation/runs/my-rc-plan/circuit.json eda-generation/runs/my-rc-board
```

也可直接用已保存的真实模型计划复现工程生成。此命令只执行本机 EDA 操作。

```powershell
node eda-generation/generate-cli.ts eda-generation/examples/rc-generated/circuit.json
```

客户端先在默认工程目录新建空工程，再复制到本次输出目录后生成器件与连线。脚本按实际引脚几何写入导线和网络标签，并以导出网表逐脚核对；电气检查中的警告会使整体结果保持待确认。无电气错误时继续 PCB 导入、布线、关闭重开核对与制造导出。

原理图生成中断后可在新目录继续。程序先核对原电路定义与草稿文件摘要，再按已有器件的料号、坐标和朝向定位引脚。它会复用与计划一致的导线和网络标签，只补缺失的图元。若遇到已移动的标签、额外分支或重复导线，运行记录会指出冲突。恢复后重新导出网表并执行 ERC、PCB 布线和重开检查。

```powershell
node eda-generation/generate-cli.ts --resume eda-generation/runs/my-rc-board --output eda-generation/runs/my-rc-recovered
```

## 需求生成实测

RC 案例的原文要求输入和输出双针插座、1 kΩ 电阻、100 nF 电容以及 30 × 25 mm 双层板。DeepSeek Flash 查询真实器件后生成了 4 个器件、3 个网络和布局。程序从空工程完成原理图，ERC 错误与警告均为 0，实际网表和定义一致。PCB 生成 21 段铜线，飞线为 0，关闭重开后官方 DRC 违规为 0。

模型服务实际返回的标识、请求 ID、用量和对话记录保存在规划记录中，记录该次运行所用的 API 模型别名。 [模型规划记录](examples/rc-generated/planning/planning-record.json) · [完整生成记录](examples/rc-generated/result.json) · [PCB 检查记录](examples/rc-generated/routing-result.json) · [Gerber](examples/rc-generated/gerber.zip)

![从模型电路定义生成的原理图](examples/rc-generated/schematic.png)

![从模型布局生成并布线的 PCB](examples/rc-generated/pcb.png)

上述结果证明连接及本例规则通过，名义截止频率的计算约为 1.59 kHz。电路仿真、实物打样和频响测量尚待验证。

缺参数案例输入“帮我生成一块无源 RC 滤波板，用来滤掉噪声。希望尺寸小一点”。真实模型返回截止频率、通道数、接口及尺寸上限的补充问题，状态为待确认，保存运行记录并停止生成工程。 [实际问题与模型记录](examples/clarification/planning-record.json)

```powershell
node eda-generation/plan-cli.ts eda-generation/examples/incomplete-filter.txt eda-generation/runs/my-incomplete-plan
```

## 在已布线工程上增量换料

已实测自然语言换料，核对后执行明确指定料号和值的器件替换，并锁定原连接、原理图引脚几何、PCB 布局、板框和已有铜线。新增器件与局部补线已接入同一规划和核对流程，结构化请求已在实机完成过一次新增测试点。

新增测试点的本地验收用例可直接执行结构化请求，便于复查工程步骤。

```powershell
node eda-generation/revise-cli.ts eda-generation/examples/rc-generated eda-generation/examples/rc-add-test-point.json eda-generation/runs/tp-demo
```

实测输入为已换为 20 kΩ 的 RC 工程。原理图及 PCB 的 `OUT` 网络新增 `TP1.1`，BOM 新增 Keystone 5014（C238128），原有 21 段铜线的图元、坐标、线宽、图层、网络和锁定状态保留，新增 5 段顶层线。重开后飞线和 DRC 违规均为 0。加载失败时可在 `last-open.json` 查看工程树，确认保存已打开的工程后，可用 `--visible` 在新的可见会话复跑。 [真实输出](examples/rc-test-point/pcb/project) · [前后核对](examples/rc-test-point/result.json) · [布线记录](examples/rc-test-point/pcb/result.json) · [立创商城料号](https://item.szlcsc.com/237376.html)

先从实际基准工程副本读取网表与 BOM，由模型只读查询位号和正式器件库，生成计划：

```powershell
node eda-generation/revision-plan-cli.ts eda-generation/examples/rc-generated eda-generation/examples/rc-revision.txt eda-generation/runs/my-revision-plan
```

退出码 3 表示待核对或待补充。打开新目录中的 review.md，核对原文、当前值、新料号、新值和保留约束。存在未支持条件时只返回问题，不产生可执行 review.json。计划完整时，从该次 review.json 读取 digest，核对后执行：

```powershell
$revisionReview = Get-Content eda-generation/runs/my-revision-plan/review.json -Raw | ConvertFrom-Json
node eda-generation/revision-apply-cli.ts eda-generation/examples/rc-generated eda-generation/runs/my-revision-plan eda-generation/runs/my-revised-board --confirm $revisionReview.digest
```

确认绑定原始需求、完整计划及基准工程全部文件；内容变化后确认失效，执行副本也会再次核对摘要。原文引用帮助发现漏句，语义仍须人工核对。执行阶段不再向模型请求操作或判定。

真实 DeepSeek Flash 调用了 get_baseline、get_component 和 lookup_part，提出 R1 换料及 RC 指标计算，核对后执行通过；模型别名、用量、完整对话、确认摘要、实际工程及制造资料已保存。 [真实模型计划](examples/rc-revision-agent/planning/review.md) · [模型记录](examples/rc-revision-agent/planning/planning-record.json) · [执行结果](examples/rc-revision-agent/execution/result.json) · [最终工程目录](examples/rc-revision-agent/execution/pcb/project)

对“换电阻，同时移动 P2、重新布线并保证 100MHz 信号完整性”的真实测试，模型明确说明后几项不受当前执行器支持，返回待确认，无执行请求与新工程。 [实际问题及调用记录](examples/unsupported-revision-agent/planning-record.json)

```powershell
node eda-generation/revision-plan-cli.ts eda-generation/examples/rc-generated eda-generation/examples/unsupported-revision.txt eda-generation/runs/my-unsupported-plan
```

开发时也可直接使用手写、已核对的 JSON 执行换料：

```powershell
node eda-generation/revise-cli.ts eda-generation/examples/rc-generated eda-generation/examples/rc-revision.json eda-generation/runs/my-rc-revision
```

此命令读取基准的 circuit.json 与 project，在新输出目录复制工程，通过正式器件库替换 R1，再同步 PCB。原基准工程保留。退出码 0 为本例通过，2 为检查失败，3 为待确认，1 为运行错误；停止时保留当前草稿及证据。输出中的 pcb/project 是本次最终工程，pcb/result.json 是关闭重开后的连接与 DRC 证据。

真实案例把 R1 从 C176465（1 kΩ）换为 C58594（20 kΩ），C1 仍为 100 nF。原理图身份及引脚几何通过，21 段铜线的 ID、端点、线宽和网络全部保留，位置、板框及过孔集合通过，重开后飞线及 DRC 违规均为 0。嘉立创导入换料时重建了 R1 的 PCB 图元，其唯一 ID `gge2` 保持不变；仅获准换料的器件允许凭唯一 ID 确认身份，报告记录新旧图元 ID。其他器件和全部铜线仍要求图元 ID 与几何一致。

按实际导出的 BOM 和独立器件库规格核算，理想空载 RC 截止频率从 1591.55 Hz 变为 79.58 Hz。新电阻公差 ±1%、电容公差 ±10% 时，仅考虑标称公差的范围约为 71.63–89.31 Hz。假设零源阻抗、无限负载阻抗并忽略寄生、温度及电压偏置；这是计算，未做仿真或实物测量。

固化案例把最终 PCB 工程放在根 project，便于后续作为基准；原始运行目录结构与路径保留在记录中。 [改版请求](examples/rc-revision.json) · [改版结果](examples/rc-revised/result.json) · [PCB 复验](examples/rc-revised/pcb/result.json) · [新 BOM](examples/rc-revised/pcb/bom.tsv) · [制造文件](examples/rc-revised/pcb/gerber.zip)

![改版原理图，R1 已为 20kΩ](examples/rc-revised/schematic.png)

## 三组主流程案例

| 案例 | 运行入口 | 预期结果 |
| --- | --- | --- |
| 从需求新建 RC 板 | plan-cli.ts + generate-cli.ts，见上文 | 规划待核对后生成可编辑工程，网表、ERC 和 PCB 复验通过，导出制造文件 |
| 已布线 RC 板增量换料 | revision-plan-cli.ts + revision-apply-cli.ts，见上文 | 自然语言计划核对后执行，R1 与 BOM 更新为 20kΩ / C58594，保留布局和 21 段铜线，重开后连接及 DRC 通过 |
| 缺失关键参数 | plan-cli.ts + incomplete-filter.txt，见上文 | 退出码 3，返回具体问题，无可执行 circuit.json，不继续生成工程 |

模型规划结果可能随服务版本变化。真实模型记录与程序检查分别留存；最终提交时仍需以同一作品版本重跑统一案例。

## 运行

使用 Node.js 24 和支持 CLI 的嘉立创 EDA 专业版。已在 V4.1.117 实测。从项目根目录运行。

```powershell
node eda-generation/route-cli.ts
```

默认在本目录的 runs 文件夹下创建带时间戳的新目录，也可用第一个参数指定尚未存在的输出目录。原理图示例的原始文件通过复制读取。PCB 坐标单位为 mil，板框为 1200 × 1000 mil，即 30.48 × 25.4 mm。布线启用顶层和底层，四个网络使用 10 mil 线宽。

脚本会保存任务状态、PCB 检查结果、原理图与 PCB 网表，关闭工程后重新打开并再次检查。通过本例验收后导出 Gerber、BOM 和预览图。退出码 0 表示本例通过，2 表示检查失败，1 表示运行错误。失败目录保留当前工程和证据。

制造导出后还会核对 Gerber ZIP 中的铜层、板框与所需钻孔文件。校验读取已保存 PCB 的封装焊盘和过孔情况，逐项检查对应文件能否解压、CRC 和基本结束标记。文件缺失时任务返回失败并保存具体原因。每个受检文件的名称和字节数保存在 PCB 结果的 `manufacturing` 字段。验收范围覆盖文件完整性，CAM 几何仍以加工预览复核为准。 [嘉立创制版文件说明](https://prodocs.lceda.cn/en/pcb/export-pcb-fabrication-file-gerber/index.html)

RC 和 555 示例已通过嘉立创 V4.1.117 实测。555 的通孔焊盘和 26 个 PCB 过孔由两个钻孔文件导出。 [两种工程的实测记录](examples/manufacturing-verification.json)

## 首轮实测

4 个器件、4 个网络生成了 18 段铜线，剩余飞线 0，官方 DRC 违规 0。原理图和 PCB 的网络端点组一致。关闭并重新打开后再次得到相同结论。

Gerber 压缩包包含顶底铜层、丝印、阻焊、板框、钻孔图及 PTH 钻孔文件。该实验验证数字工程和导出链路，实物打样与功能测试尚待安排。 [完整证据](examples/pcb-smoke/result.json) · [Gerber](examples/pcb-smoke/gerber.zip) · [BOM](examples/pcb-smoke/bom.tsv)

![嘉立创实际布线结果](examples/pcb-smoke/pcb.png)

## 回归验证

```powershell
node --test eda-generation/*.test.ts eda-acceptance/*.test.ts
```

新增用例覆盖任务结束却无铜线、仍有飞线、网表接错、DRC 检查不完整等情况。

## 赛事 CLI 练习

Type‑C 充电的 555 呼吸灯板已从空工程生成并重开复验。案例使用手工编制的 26 器件设计定义，涵盖显式非连接引脚、分网络线宽、真实库 BOM、自动布线和制造文件导出。 [电路、复现步骤与结果](examples/555-breathing.md)

#嘉立创EDA AI生态热身赛
