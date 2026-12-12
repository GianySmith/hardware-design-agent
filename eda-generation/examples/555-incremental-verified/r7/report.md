# 工程增量改版记录

状态 pass

原始改版需求：

> 把载波定时电阻 R7 从 33 kΩ 同封装替换为 47 kΩ，使用立创编号 C25819，保持原连接、器件位置、板框与所有原有铜线。

程序核对：

- schematicPreservation：pass
- netlistVerification：pass
- bomVerification：pass
- pcbPreservation：pass
- pcbBomVerification：pass

详细结论、实际器件规格、计算假设和新旧图元 ID 见 [result.json](result.json)。

PCB 检查与制造导出见 [pcb/result.json](pcb/result.json)，最终可编辑工程位于 pcb/project。

按请求替换料号，并复验连接与已有铜线。

## 555 名义参数

| 参数 | 改版前 | 改版后 |
| --- | ---: | ---: |
| 呼吸周期 | 3.05 s | 3.05 s |
| 载波频率 | 2185.9 Hz | 1534.8 Hz |
| LED 串联电阻 | 2200 Ω | 2200 Ω |

- 振荡按标称 RC、理想电源轨驱动以及 1/3 和 2/3 电源阈值计算。
- USB100 是输入电流限值。实际充电电流还受系统负载、电源路径和热调节影响。
- 板端只验证 TS 到电池连接器的路径。电池包里的温感型号、接线与温度边界需实物验证。
- 旁路电容检查使用 BOM 标称值。直流偏置后的有效容值和实际灯效未测量。
