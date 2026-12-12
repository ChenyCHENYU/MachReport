# Excel 导出指南

MachReport 支持生成真正的 `.xlsx` 工作簿。入口是 `@agile-team/mach-report/xlsx`，Vue 预览工具栏也提供「导出 Excel」。宽表默认连续 Sheet 与 raw 原始值，普通页面保留逐页 Sheet 与 text 显示文本，均可显式配置。

## 能力矩阵

| 能力 | 当前支持 | 边界 |
| --- | --- | --- |
| 工作簿 | auto 模式按逻辑表合并 wide 分段，其余每页一张 Sheet | pages 强制逐页；continuous 要求明确列表元数据 |
| 完整宽表 | 所有列按自然宽度保留，同一逻辑表纵向连续 | 不根据纸张宽度压缩或截掉列；多报表隔离 |
| 表格 | 表头、明细、分组、小计、总计 | 汇总已在分页时计算，不生成 Excel 公式 |
| 尺寸与合并 | 列宽、行高、`colSpan` / `rowSpan` | 越界跨度裁剪在当前网格内；同 Sheet 的网格共用列宽 |
| 标题 | 合并到当前页表格的实际列数 | 纯文本页使用单列，绝对坐标转为组件顺序 |
| 字体与样式 | 共享字号规则、字体族、加粗/斜体/下划线、颜色、水平/垂直对齐、换行、底色、边框开关/颜色 | 边框线型为细线，不映射旋转、透明度等 |
| 数据条与色阶 | 色阶保留底色；数据条以共享媒体的静态半透明绘图快照保留 | 原生格值保持；不是 Excel 动态条件格式，修改格值不会重算条形；`maxDataBars` 有界并超限拒绝 |
| 单元格值 | text 模式写显示文本；raw 模式写原始 primitive 和数字格式 | Date/对象回退显示文本，不猜数字字符串 |
| 图片与复杂内容 | PNG/JPEG data URI 的 Logo、图片型二维码/条码/图表可嵌入，重复媒体复用 | 顶层图片使用独立流式行带；格内文字保留原生富文本，PNG/JPEG 按锚点叠加且不插入数据行；SVG、格内网格与不可表达几何仍诊断 |
| 打印配置 | 普通页 auto 识别 A3/A4/A5；wide 默认不强制纸型，可显式 paperSize | 纸型仅影响打印；不是 PDF 坐标复刻 |
| 运行环境 | `/xlsx` 支持浏览器、Node.js；`/xlsx/node` 提供 Node 流式数据导出 | `/xlsx` 的计划、工作簿与 buffer 仍在内存中；流式入口直接消费数据行，不复刻页面布局 |

`/xlsx` 同时提供 `importExcelTemplate()`，可将 `.xlsx` 的多工作表、合并、尺寸、基础样式与已有内容转换为可复用模板，详见[Excel 模板导入](./EXCEL_IMPORT.md)。预览可按需开启[单元格编辑](./CELL_EDITING.md)；完整工作簿编辑器、透视表交互和公式计算不在当前 API 范围。主入口不加载 ExcelJS；实现与类型随 `/xlsx` 子入口发布。公开 `workbook` 保留 ExcelJS API，Node 类型依赖用于其 stream 签名。

## Node.js 最小示例

```ts
import { writeFile } from "node:fs/promises";
import { createTemplate, paginateTemplate } from "@agile-team/mach-report";
import { renderPlanToXlsx } from "@agile-team/mach-report/xlsx";

const template = createTemplate()
  .page("a4")
  .text("出库明细", { leftMm: 12, topMm: 10, widthMm: 186, heightMm: 10 })
  .list("detail", { leftMm: 12, topMm: 25, widthMm: 186 }, [
    { header: "物料", field: "name", widthMm: 120 },
    { header: "数量", field: "qty", widthMm: 66 }
  ])
  .build();

const { plan, warnings: paginationWarnings } = paginateTemplate(template, {
  detail: [{ name: "物料 A", qty: 3 }]
});
const { buffer, warnings: exportWarnings } = await renderPlanToXlsx(plan, {
  valueMode: "raw",
  sheetName: (pageIndex) => `出库明细${pageIndex + 1}`
});

console.warn([...paginationWarnings, ...exportWarnings]);
await writeFile("report.xlsx", new Uint8Array(buffer));
```

`sheetName` 使用从 `0` 开始的输出工作表索引，逐页模式与页索引相同。显式名称须唯一，长度最多为 31 个 UTF-16 代码单元。保留名 `History`、首尾单引号、控制字符及 Excel 禁用字符会触发校验错误。连续表默认使用清理后的标题，重名自动追加序号，缩短标题时保留完整字符。其余默认 `Sheet1`、`Sheet2` 等。

## 完整宽表：默认连续导出

```ts
import { createTableTemplate, paginateTemplate } from "@agile-team/mach-report";

const template = createTableTemplate({
  layout: "wide",
  title: "炼钢生产日报",
  columns: productionColumns // 全部业务列，自动列默认每列 30 mm
});
const { plan } = paginateTemplate(template, { detail: productionRows });
const { buffer, warnings } = await renderPlanToXlsx(plan);
```

不需要另写数据 Sheet、拼接页或删除重复表头。包内按稳定表 ID、逻辑行序、角色与列身份重组；标题和表头只写一次，明细、组头、小计、总计保持顺序。标记 `pageAnchor: "header"` 的内容只取首段，`pageAnchor: "footer"` 只取末段；这一规则同时适用于文本和图片。未标记锚点的内容按原组件顺序保留，不推测它们是否重复。连续表自动冻结标题和表头，打印时重复这些行。不同报表即使字段相同也保持独立工作表。

`sheetMode` 有三个值：

| 值 | 行为 |
| --- | --- |
| `auto`（默认） | wide 列表连续导出，其他页面保持逐页行为 |
| `pages` | 全部按预览分段 / 页面输出，适合保留旧工作簿结构 |
| `continuous` | 对带完整列表元数据的计划按逻辑表连续导出；任意未标记网格或不明混合布局明确报错 |

宽表预览默认 100% 并支持横向滚动，内部纵向分段用于窗口化；这些分段不再决定 Excel 的 Sheet 边界。工厂默认 page 保持兼容，需要宽表时显式加一个 `layout` 字段即可。

## A3 / A4 是打印选配

```ts
const result = await renderPlanToXlsx(plan, { paperSize: "a3" });
// 也可以 paperSize: "a4"；不改变工作表列宽、单元格值和连续结构。
```

wide 默认不强制纸型；显式 A3/A4 设置工作簿的打印纸型和适页方式。它只影响打印视图，列很多时打印缩放可能很小，应按业务选择纸张与打印范围。若预览和 PDF 本身就要固定纸张，创建另一个 `createTableTemplate({ paper: "a3", landscape: true, columns })` 标准模板；不要在 wide 模板同时设置 `paper / landscape`。

## 浏览器和 Vue

Vue 工具栏会动态加载 `/xlsx`，创建下载并通过 `warning` / `error` 事件报告问题。组件控制器的 `exportAs("xlsx")` 与 `exportAs("excel")` 等价。

应用入口一次配置，所有预览实例沿用；preset、路由覆盖按字段继承：

```ts
defineMachReportConfig({
  defaults: { xlsx: { valueMode: "raw", paperSize: "auto" } }
});
```

`valueMode` 支持 text/raw；未指定时 wide 为 raw，普通页面为 text，显式值优先。`sheetMode` 默认 auto，`paperSize` 支持 auto/a3/a4/a5，默认 auto。方向由源页宽高决定。导出启动时复制配置，同一任务不会因路由配置变化而改变输出。

原生浏览器接入可以把 `buffer` 传入 Blob，MIME 使用 `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`，下载结束后释放 Object URL。导出告警应交给用户或日志处理，不应当作已完整保留所有内容。

## 原始数值与格式

2.2 起，分页列表在 `GridCell.value` 保留原始数值、字符串、布尔和 null，`numberFormat` 保留声明的数字/百分比格式，小计与总计也提供这些元数据。raw 模式直接使用它们；例如0保持数值0、false保持布尔、`"00123"`保持文本。百分比的底层值仍为分数：0.899配合 `0.00%` 显示89.90%，不会二次乘100。

手写静态网格可显式声明 `{ text: "12.500", value: 12.5, numberFormat: "0.000" }`。没有value的旧计划继续写显示文本，非有限数值回退文本并告警。Date和复杂对象不保存到value；默认不会把以等号开头的字符串变成公式。

不要把所有数字样式字符串自动转为数字：订单号、长整型ID、带前导零编码都应由上游提供字符串。已有JavaScript number丢失的精度无法由导出器恢复。业务接口若采用0–100比例，应按其真实单位声明格式，不要直接套用会乘100的fraction percent格式。

## 日期、公式或额外业务数据表

附加原始数据或说明表可通过 `additionalSheets` 声明，在同一次编码中写入。自动执行会将主表和附加表一起估算，运行时也检查合计单元格预算。进度按实际工作表与最终归档计数，文件编码完成后才报告完成。

需要自行修改 Workbook 时，先使用不编码的入口，调整后统一写出一次：

```ts
const { workbook } = await renderPlanToWorkbook(plan);
const dataSheet = workbook.addWorksheet("原始数据");
dataSheet.addRow(["物料", "数量"]);
dataSheet.addRow(["物料 A", 3]); // 由业务明确提供数值类型
dataSheet.getColumn(2).numFmt = "0";

const updatedBuffer = await workbook.xlsx.writeBuffer();
await writeFile("report-with-data.xlsx", new Uint8Array(updatedBuffer));
```

`renderPlanToXlsx` 保留既有 `workbook` 和 `buffer` 返回契约；修改其工作簿后再编码会产生另一份文件，原 `buffer` 仍是修改前快照。默认导出文本不会自动变成公式。

## 后续演进建议

连续列表已由逻辑表元数据支持。Excel 每张表最多 16,384 列、1,048,576 行，单元格最多 32,767 字符及 253 个换行；超过时明确报错，不截断数据。超过 Excel 最大列宽（255 字符单位）或行高（409 pt）时，保留完整值、适配显示尺寸并返回告警。这些是 [Excel 自身的规格](https://support.microsoft.com/en-us/excel/excel-specifications-and-limits)，不限制宽表预览的总列宽。

严格坐标保真仍有格式边界；`renderPlanToXlsx` 的整本工作簿与完整计划仍占内存，预览窗口化不代表导出恒定内存。数据量较大且需要数据工作表时，使用下面的 Node 入口；页面展示值与原始数值已经分开，公式与工作簿编辑仍由业务明确提供。具体优先级见[项目评审](./PROJECT_REVIEW.md)。

## Node 真正逐行写出

`@agile-team/mach-report/xlsx/node` 独立使用 Node 的 ExcelJS `WorkbookWriter`。它消费 `AsyncIterable` / `Iterable`，每行立即 commit，不创建 `RenderPlan`、完整 `Workbook` 或结果 `Buffer`；不会把浏览器 `/xlsx` 的全内存导出包装成“流式”。主入口和浏览器入口均不加载 Node I/O。

```ts
import { writeRowsToXlsx } from "@agile-team/mach-report/xlsx/node";

await writeRowsToXlsx(queryRows({ signal }), {
  filename: "/exports/steel-daily.xlsx", // 显式输出位置；也可传 stream，二者只能选一个
  columns: [
    { key: "heatNo", header: "炉号", width: 18 },
    { key: "weight", header: "钢水量", numberFormat: "0.000" }
  ],
  maxRows: 500_000,
  maxDurationMs: 120_000,
  batchSize: 256,
  signal,
  onProgress: ({ rowsWritten, elapsedMs }) => updateJob({ rowsWritten, elapsedMs })
});
```

列 `align` 缺省为 `auto`，数字、日期、布尔值与数字格式空格居中，文本和字符串编号居左。可在某列显式设置 `left / center / right / justify`，表头单独保持居中。对齐样式按列复用，自动模式允许同列不同行保留各自真实类型，非法对齐在读取业务行和写出内容前报错。

列的 `value(row, rowIndex)` 可选处理单列投影。首行为表头并冻结，支持列宽、列数字格式，保留字符串、有限数值、安全整数、布尔、合法 `Date` 和 null；长 ID 应提供字符串，`"00123"` 和以等号开头的字符串不会被转换为数字或公式。公式对象、不安全整数、非法日期和超限文本直接报错，不裁剪。

文件开始写入时会固定列顺序、字段键、取值回调及 `maxRows`、`batchSize`、`maxDurationMs`。用户在等待下一批数据时重新排列界面列，当前文件仍按原表头写入。需要动态计算的列继续在每一行调用 `value(row, rowIndex)`。

`maxRows` 不含表头，Excel 硬上限为 1,048,575 条数据行；即使未配置预算也会执行硬限制。每批让出 I/O 并检查下游背压；进度与结束结果为 `{ rowsWritten, elapsedMs }`。未配置时没有时长预算，已配置的时长预算包括等待上游数据。查询自身仍应使用游标 / 分页并响应 signal，不能先把全量业务数据读入数组再声称整条链路恒定内存。

目标流由写入器结束。下游提前调用 `end()` 或关闭连接时，导出失败并请求关闭上游迭代器。即使流已发出 `finish`，也需要确认工作簿归档已结束。有底层流错误时会保留该错误，其他提前结束的情况返回 `ERR_STREAM_PREMATURE_CLOSE`。任务适配层应将残缺文件按未完成处理。压缩和输出流仍有内部缓冲。需要页面几何、图片、合并、富文本、公式或 Workbook 句柄时使用 `/xlsx`。

## 结构化输出诊断

`renderPlanToXlsx` 保留原有 `warnings`，并返回 `diagnostics`；可传 `onDiagnostic` 接收格式、页 / 组件索引及稳定错误码。核心 `inspectOutputCapabilities(plan, "xlsx")` 可提前列出缺少图片数据、SVG/非PNG/JPEG图片、形状、不支持的段落样式、格内网格及子组件位置/裁切的降级范围；预检不会创建工作簿，也不会把未支持组件变成已支持。


## Logo 与图片型二维码

普通 `/xlsx` 导出直接保留 `imageData` 为 PNG/JPEG base64 data URI 的图片型组件（`image` / `qrcode` / `barcode` / `chart`），不需要宿主另写一份 Excel 图片逻辑。二维码等应先由已有资产适配器生成图片；这里不捆绑二维码或图表引擎。

图片按组件顺序占一个独立行带，行高总和对应 `heightMm`，超过 Excel 409pt 单行上限时拆成多个占位行，后续文字和数据从下一行开始。图片宽高以 96dpi 进行毫米转换，水平位置按最终共享列宽拆成列索引和列内偏移；`topMm` 不映射成绝对工作表坐标。多个组件会依次排布，不复刻 PDF 的叠放、裁剪或自由页面坐标。同一 Sheet 的多个网格共享列宽，转换仍受默认 Calibri 11 字符度量近似影响。

```ts
const result = await renderPlanToXlsx(planWithLogo, {
  fidelity: 'strict',
  maxImageBytes: 16 * 1024 * 1024,
  maxTotalImageBytes: 32 * 1024 * 1024,
  maxImages: 1000,
});
```

这些是默认预算，按**唯一媒体**计数和累计解码字节，重复 Logo 的多个位置共用一个媒体对象；PNG MIME 大小写、JPG/JPEG 别名会规范化。超出预算、无效 base64 或类型签名不匹配会明确失败，不裁剪图片、不悄悄省略。SVG 和普通网络 URL 仍返回结构化 `unsupported-image-format` 诊断及跳过告警，`fidelity: 'strict'` 会在创建工作簿前阻止导出。图片型组件尚无 `imageData` 时继续返回 `missing-image`。

宽表连续 Sheet 同样支持图片，重复页头/页尾按上文锚点规则只输出一次；列表列数、逻辑行序和原始值完整保留。实际回归通过 ExcelJS 重新加载生成的工作簿检查媒体字节、锚点、行高和连续数据；这不代表所有 Microsoft Office 阅读器已完成视觉验收。`/xlsx/node` 的逐行数据出口仍不嵌入图片，继续保留其流式数据边界。

## 连续表响应与富文本

连续Sheet在写入过程中分片让出并检查取消，不再只在Sheet边界响应。进度仍以完成的工作表计数；编码/压缩并非恒定内存，超大数据沿用独立Node流式出口。其进度回调属于观察器，回调异常不反转写入成功事实。

文字组件及 `GridCell.richParagraphs` 输出为 Excel 原生 `richText`，保留片段文字、字体族、字号、粗斜体、下划线、颜色，段落间写入换行。格内子文字按组件顺序合并为富文本，PNG/JPEG 子图片按内容区锚点叠加，不增加数据行。段落自己的对齐、间距、缩进、片段背景及子文字独立位置不能在一个 Excel 单元格内逐项表达；格内网格、图形及图片越界裁切也存在格式边界，均返回具名诊断，strict 阻止降级交付。

导入Excel的原生Logo使用专用overlay锚点，重新导出时不为图片插入额外数据行；一般业务图片组件仍遵循上述独立行带规则。PDF与XLSX现在共用PNG/JPEG媒体检查，另可配置 `maxImagePixels`（默认1600万）、`maxTotalImagePixels`（6400万）、`maxImageDimension`（16384），在进入解码器前约束高压缩大图。


## 视觉规则的输出语义

`ListColumn.visual` 在分页时解析；DOM、Canvas、PDF和XLSX读取同一计划。色阶是解析后的底色，数据条是有序比例与安全颜色，不会把原始数值替换成文字或图片。Excel数据条为静态绘图，原格仍可读写，编辑不会自动更新条形；`renderPlanToXlsx().notes` 返回这一说明，受控服务端以 `xlsx-snapshot` 信息诊断保留，严格输出不会将正常静态快照误当内容缺失。

`maxDataBars` 默认 10000，允许0–100000，`0`表示遇到非零数据条明确失败，绝不静默删除。连续Sheet与逐页Sheet沿用相同预算和媒体复用。`/xlsx/node` 的流式行导出不接收 RenderPlan，不承诺这一页面视觉还原。声明图表展开后的基础图元不生成原生Excel图表对象，无法表达的内容仍返回诊断；可通过既有可信资源适配器提供PNG/JPEG图表图片。

用法见[数据工作流](DATA_WORKFLOW.md)。Office实机显示与编辑结果仍按[外部验收](EXTERNAL_ACCEPTANCE.md)核对，本轮没有可执行的实机环境。

## 编码前追加说明表

附加标量工作表与主体共用一次编码，声明可交给浏览器或服务端 Worker。输入在异步执行前捕获独立快照，拒绝公式对象、非法名称、超长文本和超出预算的内容。

```ts
const result = await renderPlanToXlsx(plan, {
  valueMode: "raw",
  sheetNames: ["业务明细"],
  additionalSheets: [{
    name: "来源与版本",
    columnWidths: [24, 80],
    rows: [["厂别", "YTS0"], ["规则版本", "r1"]]
  }]
});
```

工作表名称需与主体及其他附加表互不重复。附加内容总计最多 100 张表、100000 个单元格与 4000000 个文本字符，每张表最多 100000 行，单行最多 16384 列。文本遵循 Excel 单元格字符及换行限制。编码取消会沿用任务的 `signal`。

需要自行设置 ExcelJS 特有属性时使用 `renderPlanToWorkbook(plan, options)`，完善返回的 `workbook` 后执行 `workbook.xlsx.writeBuffer()`。这个构建入口返回工作簿和诊断，编码由调用方完成一次。`renderPlanToXlsx` 继续返回已编码的 `buffer`，现有调用保持兼容。
