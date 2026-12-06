# RC 工程增量改版记录

状态：pass

原始改版需求：

> 在已经布线的 RC 滤波板上，将 R1 从 1kΩ（C176465）替换为 20kΩ（C58594）。保持电容、接口、原连接、原理图位置、PCB 布局、板框和已有铜线不变，核对新 BOM，并按理想空载 RC 模型计算改版前后的截止频率。

程序核对：

- schematicPreservation：pass
- netlistVerification：pass
- bomVerification：pass
- pcbPreservation：pass
- pcbBomVerification：pass

详细结论、实际器件规格、计算假设和新旧图元 ID 见 [result.json](result.json)。

PCB 检查与制造导出见 [pcb/result.json](pcb/result.json)，最终可编辑工程位于 pcb/project。

本版仅执行明确列出的料号替换，锁定连接与已有铜线。库替换不兼容、几何变化或检查失败时保留草稿。
