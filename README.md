# 嘉立创 EDA 自然语言硬件设计与复验 Agent

独立 Windows 应用可根据需求新建或修改嘉立创 EDA 工程。模型通过只读工具查询工程与器件库，生成供用户确认的计划。执行程序锁定确认时的计划和基准工程，再调用本机嘉立创 EDA CLI 写入工程、布局布线，并在关闭重开后复验连接、走线和制造文件。

## 安装与复现

安装独立应用和支持 CLI 的嘉立创 EDA 专业版。源码构建可在 Windows 上运行 `./desktop/build-desktop.ps1 -Output desktop/dist/my-build`，再运行 `./desktop/package-desktop.ps1 -ApplicationFolder desktop/dist/my-build`。应用已随包携带运行环境。 [安装与构建说明](desktop/README.md)

使用同一安装版可复跑以下案例。脚本读取保存的真实模型回复，调用本机嘉立创 EDA CLI 执行可执行的计划，无需模型密钥。 [复跑命令](desktop/README.md#使用安装版复跑案例) · [早期三例实测](desktop/examples/release-replay/result.json) · [实测回放](desktop/examples/release-replay/hardware-agent-replay.mp4)

- **新建 RC 滤波板**。从空工程生成可编辑原理图和双层 PCB，重开后核对 21 段铜线、DRC 和飞线。也可以在应用内点击“打开计划”单独执行。 [RC 示例计划](desktop/examples/desktop-demo/rc-sample-plan.zip)
- **同封装换料**。将刚生成的板上 R1 从 1 kΩ 改为 20 kΩ，同步 BOM 并逐段核对原有铜线。 [换料复验](desktop/examples/package-smoke/revision.json)
- **缺参数时暂停**。给出需要补充的问题，等待用户确认后再进入执行阶段。 [三例执行记录](desktop/examples/release-replay/execution.txt)
- **555 板换料与局部补线**。两次改版各自保留 320 段旧铜线与 26 个过孔，并复验电路参数及制造文件。 [基准、改版和复验](eda-generation/examples/555-breathing.md)

当前另有结构化新增测试点实测，保留原有 21 段铜线并在目标网络补 5 段。改版支持同封装且引脚兼容的换料，以及已有网络上的局部加线。删除或移动旧器件、迁移旧连接及重布旧线暂未支持。 [测试点工程与复验](eda-generation/examples/rc-test-point/result.json)

- [立项目标与当前进度](eda-acceptance/立项目标.md)
- [下一阶段迭代目标与验收计划](迭代目标.md)
- [赛事要求、交付缺口与迭代顺序](赛事对照.md)
- [独立应用与构建方法](desktop/README.md)
- [现有验收模块与运行方法](eda-acceptance/README.md)
- [现有验收案例](eda-acceptance/验收表.md)
- [需求生成、PCB 布线实测与运行方法](eda-generation/README.md)
- [Type‑C 充电 555 呼吸灯工程与复验](eda-generation/examples/555-breathing.md)

本地 Git 记录从本次迭代开始建立。首次提交包含此前在本工作区开发的验收原型与示例，其开发过程以已有实际材料说明。后续提交记录本次真实改动时间。

#嘉立创EDA AI生态热身赛
