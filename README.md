# 嘉立创 EDA 自然语言硬件设计与复验 Agent

项目目标是从需求生成可编辑原理图，完成 PCB 布局布线，再检查和修正工程。独立 Windows 应用已实测由自然语言新建 RC 滤波板及换料。增量执行引擎已实测新增输出测试点，保留原有 21 段铜线，自动补 5 段，重开检查通过。 [测试点工程](eda-generation/examples/rc-test-point/pcb/project) · [真实复验](eda-generation/examples/rc-test-point/result.json)

安装独立应用和嘉立创 EDA 专业版后，可解压 RC 示例计划，从“打开计划”执行一次实际生成。运行该示例无需配置模型密钥。 [安装与运行](desktop/README.md) · [RC 示例计划](desktop/examples/desktop-demo/rc-sample-plan.zip) · [桌面演示](desktop/examples/desktop-demo/desktop-demo.mp4)

- [立项目标与当前进度](eda-acceptance/立项目标.md)
- [赛事要求、交付缺口与迭代顺序](赛事对照.md)
- [独立应用与构建方法](desktop/README.md)
- [现有验收模块与运行方法](eda-acceptance/README.md)
- [现有验收案例](eda-acceptance/验收表.md)
- [需求生成、PCB 布线实测与运行方法](eda-generation/README.md)
- [Type‑C 充电 555 呼吸灯工程与复验](eda-generation/examples/555-breathing.md)

本地 Git 记录从本次迭代开始建立。首次提交包含此前在本工作区开发的验收原型与示例，其开发过程以已有实际材料说明。后续提交记录本次真实改动时间。

#嘉立创EDA AI生态热身赛
