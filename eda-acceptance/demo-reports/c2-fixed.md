# PCB 改版验收报告

**验收结论：通过**

**已通过** C2 容值与物料、C2 换料授权、连线保持

- **基准输入** eda-cli-validation/catalog-mismatch/projects/baseline/i2c-acceptance-1796449335781.eprj3
- **新版输入** eda-cli-validation/catalog-mismatch/projects/corrected/i2c-acceptance-1796449335781.eprj3
- **改版需求** 先查基准版 C2。把 C2 的标称容值从 10 nF 改为 100 nF，明确允许 C2 换成 100 nF 且保留原封装的物料。全板的其他器件和所有原理图连线保持不变。
- **复用检查项** eda-cli-validation/catalog-mismatch/recheck-plan.json

## 检查结果

### C2 容值与物料 · 通过

| 检查项 | 预期 | 实际证据 | 结果 |
| --- | --- | --- | --- |
| 基准原理图标称容值 | 10nF | 10nF | 通过 |
| 原理图标称容值 | 100nF | 100nF | 通过 |
| BOM 所用物料的实际容值 | 与原理图一致 | 料号 C168753，实际规格 100nF | 通过 |

BOM 显示的标称容值为 **100nF**。

独立规格来自 LCSC，制造商型号 CT4-0805B104K500F1。 [查看物料规格](https://item.szlcsc.com/180136.html)

### C2 换料授权 · 通过

基准 BOM 料号 **C169112**，新版 BOM 料号 **C168753**。

| 检查项 | 预期 | 实际证据 | 结果 |
| --- | --- | --- | --- |
| 物料实际容值 | 100nF | 100nF | 通过 |
| EDA 封装 | CAP-TH\_L4.2-W3.8-P2.54-D0.5 | CAP-TH\_L4.2-W3.8-P2.54-D0.5 | 通过 |
| 独立物料封装规格 | 直插，脚距 2.54 mm | 直插，脚距 2.54 mm | 通过 |

基准料 CT4-0805B103K500F1。 [查看物料规格](https://item.szlcsc.com/180497.html)

新版料 CT4-0805B104K500F1。 [查看物料规格](https://item.szlcsc.com/180136.html)

### 连线保持 · 通过

按全板检查基准工程中的 4 个网络。

## 需求未覆盖的变更

- 位号变更 0 处，物料身份变更 0 处，标称值变更 0 处。
- 连线端点组移除 0 组，新增 0 组。
