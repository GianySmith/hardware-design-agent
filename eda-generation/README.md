# PCB 生成与布线迭代

第一轮实现嘉立创 PCB 自动布线链路。输入使用现有 C2 与 I²C 原理图示例的工程副本，脚本导入器件、明确指定位置，调用嘉立创布线引擎并核对真实结果。自然语言生成全新原理图将在后续迭代接入。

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
node --test eda-generation/verify-routing.test.ts eda-acceptance/*.test.ts
```

新增用例覆盖任务结束却无铜线、仍有飞线、网表接错、DRC 检查不完整等情况。

#嘉立创EDA AI生态热身赛
