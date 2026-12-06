# 运行组件与来源

| 组件 | 用途与分发方式 | 许可与来源 |
| --- | --- | --- |
| Node.js v24.18.0 Windows x64 | 随包携带 node.exe，用于 TypeScript 引擎与进程桥接；不包含 npm | 完整许可与第三方声明见 Node-LICENSE.txt，来源为 https://raw.githubusercontent.com/nodejs/node/v24.18.0/LICENSE |
| Windows .NET Framework / WPF | 原生界面，使用系统安装的运行时，不随包分发 | Microsoft 系统组件 |
| 嘉立创 EDA 专业版 | 用户自行安装；调用其官方 CLI、器件库与布线、检查接口 | https://prodocs.lceda.cn/cn/api/guide/cli.html |
| DeepSeek 或用户配置的模型 API | 云端需求规划，不随包分发模型权重或第三方密钥 | 模型账户及服务由使用者配置，真实返回标识与用量保存在每次运行记录 |

本项目实现需求规划工具、流程编排、约束保留核对、报告和桌面界面。布线执行调用嘉立创官方引擎。示例工程使用的符号、封装及商品规格来自嘉立创器件库，保留原始商品与厂商属性。项目源码的 MIT 许可仅覆盖自研代码；第三方组件及资料保留各自许可与归属。
