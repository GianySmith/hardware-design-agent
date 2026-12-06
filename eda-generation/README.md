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

在 parts 放置阶段或连接已经完整的运行中，可使用 `--resume <已有运行目录>` 恢复，程序核对原电路定义和已有器件。部分连接写入后与目标不一致时会停止并保留工程，细粒度修复仍待完善。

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

## 运行

使用 Node.js 24 和支持 CLI 的嘉立创 EDA 专业版。已在 V4.1.117 实测。从项目根目录运行。

```powershell
node eda-generation/route-cli.ts
```

默认在本目录的 runs 文件夹下创建带时间戳的新目录，也可用第一个参数指定尚未存在的输出目录。原理图示例的原始文件通过复制读取。PCB 坐标单位为 mil，板框为 1200 × 1000 mil，即 30.48 × 25.4 mm。布线启用顶层和底层，四个网络使用 10 mil 线宽。

脚本会保存任务状态、PCB 检查结果、原理图与 PCB 网表，关闭工程后重新打开并再次检查。通过本例验收后导出 Gerber、BOM 和预览图。退出码 0 表示本例通过，2 表示检查失败，1 表示运行错误。失败目录保留当前工程和证据。

## 首轮实测

4 个器件、4 个网络生成了 18 段铜线，剩余飞线 0，官方 DRC 违规 0。原理图和 PCB 的网络端点组一致。关闭并重新打开后再次得到相同结论。

Gerber 压缩包包含顶底铜层、丝印、阻焊、板框、钻孔图及 PTH 钻孔文件。该实验验证数字工程和导出链路，实物打样与功能测试尚待安排。 [完整证据](examples/pcb-smoke/result.json) · [Gerber](examples/pcb-smoke/gerber.zip) · [BOM](examples/pcb-smoke/bom.tsv)

![嘉立创实际布线结果](examples/pcb-smoke/pcb.png)

## 回归验证

```powershell
node --test eda-generation/*.test.ts eda-acceptance/*.test.ts
```

新增用例覆盖任务结束却无铜线、仍有飞线、网表接错、DRC 检查不完整等情况。

#嘉立创EDA AI生态热身赛
