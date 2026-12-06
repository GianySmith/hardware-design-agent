# PCB 改版验收报告

**验收结论：失败**

- **基准输入** eda-cli-validation/catalog-mismatch/projects/baseline/i2c-acceptance-1796449335781.eprj3
- **新版输入** eda-cli-validation/catalog-mismatch/projects/revised/i2c-acceptance-1796449335781.eprj3
- **改版需求** 先查一下基准版 C2。把 C2 的标称值改成 100 nF，全板原理图连线要保持不变。
- **需求解析模型** deepseek-flash

## 检查结果

### C2 容值与物料 · 失败

| 检查项 | 预期 | 实际证据 | 结果 |
| --- | --- | --- | --- |
| 原理图标称容值 | 100nF | 100nF | 通过 |
| BOM 所用物料的实际容值 | 与原理图一致 | 料号 C169112，实际规格 10nF | 失败 |

BOM 显示的标称容值为 **100nF**。

独立规格来自 LCSC，制造商型号 CT4-0805B103K500F1。 [查看物料规格](https://item.szlcsc.com/180497.html)

### 连线保持 · 通过

按全板检查基准工程中的 4 个网络。

## 需求未覆盖的变更

- 位号变更 0 处，物料身份变更 0 处，标称值变更 0 处。
- 连线端点组移除 0 组，新增 0 组。
