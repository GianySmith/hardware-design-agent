# Type‑C 充电的 555 呼吸灯板

这是赛事 CLI 练习的独立电路案例。双层板为 46 × 32 mm。设计定义包含 26 个器件、18 个网络和 5 个有明确用途的非连接标记。 [赛事官网](https://oshwhub.com/activities/ai-hardware-tool-ecosystem) · [电路定义](555-breathing.json)

## 电路

- J1 只接收 5 V。A5、B5 分别经独立的 5.1 kΩ 电阻接地，两组 VBUS 并到 U1 输入，地引脚与屏蔽脚接地。 [TI USB Type‑C 指南](https://www.ti.com/lit/eb/slyy228/slyy228.pdf) · [J1 器件资料](https://item.szlcsc.com/2774894.html)
- U1 为 BQ24074，EN1、EN2 为低，选择 USB100 档，USB 总输入电流限值标称 95 mA。ISET 接 8.2 kΩ，可设电流名义值约 109 mA，实际电池充电电流受 USB 限流、系统负载及热调节约束。47 kΩ 的 TMR 对应约 6.27 小时的名义快充定时。VSS 和散热焊盘接地。BAT、OUT 各用 10 µF 旁路。 [BQ24074 数据手册](https://www.ti.com/lit/ds/symlink/bq24074.pdf)
- J2 的 1 脚为 BAT+，2 脚为 GND，3 脚为电池贴合温感。电池包需自带保护，支持 4.2 V 终止电压和至少 100 mA 充电，并带与数据手册建议一致的 10 kΩ 103AT-2 温感。接电前按 J2 针序核对线束。 [BQ24074 温感输入](https://www.ti.com/lit/ds/symlink/bq24074.pdf#page=30)
- U2、U3 各使用一个 TLC555I，灯效验证的 SYS 范围为 3.0–4.4 V。输出经电阻给定时电容充放电，电容电压在理想阈值 1/3 与 2/3 VDD 间变化。220 kΩ、10 µF 给出约 3.05 秒的包络，33 kΩ、10 nF 给出约 2.19 kHz 的载波。TLV7011 对两者比较，输出为低时通过 2.2 kΩ 点亮红色 LED。 [TLC555 数据手册](https://www.ti.com/lit/ds/symlink/tlc555.pdf) · [TLV7011 数据手册](https://www.ti.com/lit/ds/symlink/tlv7011.pdf)

## 工程复现

本机使用嘉立创专业版 4.1.117 和官方 CLI Skill 提供的检测脚本。运行记录放在新目录。 [官方 CLI Skill](https://github.com/easyeda/easyeda-cli-skill)

PCB 的电源干线目标为 8 mil，信号线目标为 6 mil。CC1、SYS、GND、ISET、FAST_OUT 允许缩至 5 mil，检查程序会逐段读回线宽。板级间距还需通过实际 DRC，并根据选用的加工工艺复核。 [嘉立创 PCB 加工能力](https://www.jlc.com/portal/vtechnology.html)

```powershell
$env:LCEDA_SHOW_WINDOWS = '1'
node eda-generation/generate-cli.ts eda-generation/examples/555-breathing.json eda-generation/runs/555-demo
node eda-generation/examples/check-555-breathing.ts eda-generation/runs/555-demo
```

检查脚本用最终 PCB 的重开网表与实导 BOM，独立核对 USB100 选择脚、CC 下拉、BAT 与 SYS 路径、温感针序、两颗 TLC555 的反馈连接及比较器极性。每一项输出实际网络名、引脚或物料值。验收测试还会注入比较器反接、温感错接和 CC 阻值错误。 [BQ24074 手册](https://www.ti.com/lit/ds/symlink/bq24074.pdf) · [TLC555 手册](https://www.ti.com/lit/ds/symlink/tlc555.pdf) · [TLV7011 手册](https://www.ti.com/lit/ds/symlink/tlv7011.pdf)

## 增量改版

从已复验的 26 器件案例提取基准目录。它包含 `design.json`、`circuit.json`、`verification.json` 和可编辑工程，可在桌面的“选择已有设计”打开，也可用于命令行。

```powershell
$env:LCEDA_SHOW_WINDOWS = '1'
$baseline = 'eda-generation/runs/555-revision-baseline'
$plan = 'eda-generation/runs/555-plan-r7'
node eda-generation/examples/prepare-555-baseline.ts $baseline
node eda-generation/revision-plan-cli.ts $baseline eda-generation/examples/555-replace-r7.txt $plan
Get-Content "$plan/review.md" -Encoding utf8
```

规划退出码 3 表示待确认。核对目标料号、阻值和保留条件后，将报告底部的摘要传给执行程序。

```powershell
node eda-generation/revision-apply-cli.ts $baseline $plan eda-generation/runs/555-r7 --confirm '从计划复制的确认摘要'
```

新增测试点用同一基准，将规划输入换成 `eda-generation/examples/555-add-testpoint.txt`，并使用新计划目录和新输出目录。程序从重开工程的网表和 BOM 计算名义电路参数，同时逐项核对原有铜线、过孔、板框和器件位置。参数及计算假设见每次输出目录的 `report.md` 和 `result.json`。 [换料需求](555-replace-r7.txt) · [测试点需求](555-add-testpoint.txt)

## 实跑结果

2026 年 12 月 10 日从空工程生成原理图并自动布线。原理图 ERC 为 0 错误、0 警告，18 个网络与预期逐引脚一致，5 个非连接标记全部读回。PCB 保存并重开后有 320 段铜线、26 个过孔，飞线和 DRC 违规均为 0。板框、器件位置和所有网络的铜线宽度通过复验，原理图与 PCB BOM 一致。 [原理图复验](555-breathing-verified/result.json) · [PCB 复验](555-breathing-verified/pcb/result.json)

2026 年 12 月 11 日用 Preview.6 安装版的执行引擎从空工程重建，43 项独立的功能接线与物料检查通过。依据实际 BOM 计算的名义包络周期为 3.05 秒，PWM 载波约 2.186 kHz。调整 C5 和 C8 的原理图位置后，两个控制端标签在导出图中分开显示。对照复跑确认网络端点、BOM、PCB 器件位置、铜线坐标、过孔和板框几何一致。重开仍为 320 段铜线与 26 个过孔，飞线和 DRC 违规均为 0。 [最终功能验收](555-breathing-layout-verified/function-verification.json) · [布局变更复核](555-breathing-layout-verified/layout-verification.json)

- [可编辑嘉立创工程](555-breathing-layout-verified/pcb/project/usb-c-555-breathing-1796985231556.eprj3)
- [原理图预览](555-breathing-layout-verified/schematic.png) · [PCB 预览](555-breathing-layout-verified/pcb/pcb.png)
- [Gerber 与钻孔](555-breathing-layout-verified/pcb/gerber.zip) · [BOM](555-breathing-layout-verified/pcb/bom.tsv) · [基于实际物料的名义参数](555-breathing-layout-verified/function-verification.json)

本次将人工整理的电路定义交给执行引擎。灯效、充电终止、温升及电池温感边界仍待样板实测。测试时涵盖两种 Type‑C 插入方向，以及带电池和无电池两种情况。

2026 年 12 月 12 日从相同基准通过 DeepSeek Flash 规划 R7 同封装换料，执行时核对摘要，将 33 kΩ 换为 47 kΩ。重开后保留 320 段旧铜线和 26 个过孔，飞线和 DRC 违规均为 0。Gerber 同时包含焊盘和过孔钻孔文件。基于实际 BOM 的载波计算值为 2185.9 Hz → 1534.8 Hz，包络周期为 3.05 秒。 [模型规划记录](555-incremental-verified/r7/planning-record.json) · [改版复验](555-incremental-verified/r7/report.md) · [可编辑工程](555-incremental-verified/r7/pcb/project)

同日从同一基准规划并新增 TP1。首次选位触发间距违规，原线保护检查检测到一段既有铜线被拆分。重新规划到 (22.5 mm, 15.5 mm) 后，TP1 接到 `SLOW_CTRL`，仅在该网络增加 5 段铜线和 1 个过孔。重开后全部 320 段旧铜线和 26 个旧过孔通过逐项核对，飞线和 DRC 违规均为 0，两份钻孔文件通过校验。 [模型规划记录](555-incremental-verified/testpoint/planning-record.json) · [改版复验](555-incremental-verified/testpoint/report.md) · [可编辑工程](555-incremental-verified/testpoint/pcb/project)

安装版也从“选择已有设计”打开同一 555 基准，调用模型后在界面确认 TP1 计划，由嘉立创执行补线并重开复验。应用保存了 27 器件成品，报告复核了 325 段铜线、两份钻孔文件和名义电路参数。 [独立应用实测](../../desktop/examples/testpoint-ui/555-result.json)
