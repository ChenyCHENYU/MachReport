# 预览交互：能力按需，接入保持精简

常规页面继续只传 `report-id` 和 `params`。设置入口默认可见，编辑与 Excel 导入仍由宿主显式授权；工具偏好不能绕过宿主关闭的能力。包内处理焦点、选区、编辑历史、导入摘要和屏幕冻结，使用侧不需要监听每个单元格。

## 完整宽表与冻结窗格

```vue
<MachReportPreview
  report-id="production"
  :params="query"
  :interaction="{ freezeHeaders: true, frozenColumns: 2 }"
  editable
  excel-import
/>
```

`freezeHeaders` 和 `frozenColumns` 默认关闭，可通过设置切换。前列申请冻结 0～20 列。窄容器和放大后的宽表会按列宽调整实际冻结数量，为普通列保留至少 20% 的可滚动宽度。前列、列表表头及静态网格首行使用浏览器原生 `position: sticky`，沿用实际单元格和列宽。同页多张表的表头随各自数据区离开视口。冻结仅作用于预览，`RenderPlan`、PDF、Excel 和打印使用模板原有的几何。多层表头通过列表的表头片段配置。静态网格冻结首行及该行的纵向合并格。

宽表可额外设置 `interaction: { freezeHeaders: true, freezeHeaderContext: true }`，把首个列表表头前方紧凑、互不重叠的文本（如标题与查询口径）与表头固定在一起。该选项默认关闭，继续滚动到下一段时由该段的表头接替。短容器和放大后的表头会为正文预留 64px。空间不足时，标题和口径先恢复随页滚动，表头仍超高时也随页滚动。需要跨各段持续可见的查询信息可以放在宿主页面的固定区域。

宽表行列视口同时保留冻结区、合并锚点和当前编辑器，搜索时继续裁剪离屏单元格。搜索计数覆盖完整计划，当前命中通过逻辑地址挂载并定位，避免依赖离屏 DOM 顺序。连续字段定位和键盘导航复用当前计划的几何与来源索引，换计划或卸载时释放。

宽表手动缩放会保留当前阅读位置。工具栏和键盘缩放以可滚动正文的阅读点为准，Ctrl + 滚轮使用鼠标位置。接近右端或末页时按新的滚动边界收敛。适宽继续按容器计算，搜索命中和显式翻页仍优先定位目标。

内容搜索在分片扫描时保留最多 1024 个命中文本区间，同一单元格的重复命中合并计数。常用定位复用该索引，窗口之外的密集命中按 4ms 时间片查找精确目标；输入、导航、换报表和卸载都会隔离过期结果。

导入多个 Sheet 后出现工作表导航；多表计划有 `table.title` 时显示章节。`interaction.navigation: false` 可隐藏导航与字段定位。分页与跳页位于预览右下方，格式出口集中在导出菜单；缩放、内容搜索和缩略图保持独立分组。普通接入无需手动组装控件；需要自定义容器时可从 `/vue` 单独导入 `ReportPagination`，通过 `pageCount`、`currentPage`、`messages` 和 `@goto` 接入现有状态。

分页控件在包内维护表单、标签、按钮与输入框的间距和排版基线，避免宿主通用 `form` / `label` 样式使跳页组偏移。页码、前后箭头与跳页输入保持同一垂直中心线；是否启用左侧选区计算均使用相同的右侧内边距，使用侧无需补写控件对齐样式。

## 设置、主题与精简布局

预览外壳默认浅色，空态插图默认淡蓝。应用配置 `theme.emptyAccent` 可单独覆盖插图强调色；`theme` 只作用于预览外壳，不改写报表模板、PDF、Excel 或打印样式。

设置按三页组织：

| 页签 | 内容 |
| --- | --- |
| 常规 | 冻结表头、前列数量及宿主放入 `#settings` 的版式等选项 |
| 工具 | 搜索、缩略图、缩放、导出、打印及宿主已授权的编辑 / 导入能力 |
| 高级 | 默认关闭的选区计算及计算方式、精度与结果 |

页签支持 ← / →、Home / End 切换；Tab 保持在面板内，Esc 关闭并返回打开面板前的焦点。设置不能把宿主未授权的编辑、导入或输出变为可用。工具偏好和冻结 / 计算等实例交互状态分别维护，后者不会隐式写入 `preferences` 适配器。恢复默认会还原本实例的工具与交互设置。

```ts
defineMachReportConfig({ defaults: {
  theme: { emptyAccent: "#79a7e8" },
  interaction: { calculations: true }
} });
```

`calculations` 省略或为 `false` 时不默认开启；用户也可在高级页按需启用。业务版式仍由模板及宿主控制，可放入常规页，避免在预览上方常驻另一排配置。显示 SVG 空态须由宿主按成功查询的真实行数传 `emptyState`，组件不会把空白数值猜成零条业务数据。

## 选区、键盘与定位

单击选择，Shift + 单击或 Shift + 方向键扩展选区；方向键、Tab 可在同一逻辑表的分页片段之间导航。合并格按左上角定位，不生成虚假的可写占位格。Ctrl/Cmd + C 复制矩形内容；粘贴、撤销及业务原子保存约束见[单元格编辑](./CELL_EDITING.md)。

只读预览同样支持选区与复制。首格的 Shift + Tab、末格的 Tab 按浏览器焦点顺序离开网格。滚动使焦点所在页离开预览窗口时，预览接住键盘焦点并保留原选区。按方向键或 Enter 会从当前可见页进入报表。Page Up、Page Down、Home 和 End 可切换页面，单页或已达到对应页码边界时保留浏览器的滚动行为。缩略图使用带页码名称的按钮，支持 Tab 聚焦、Enter/空格激活，并向辅助技术声明当前页。

列表报表按逻辑表公开名称、总行数、列数及挂载行的位置。分页重复的表头共用同一组列说明，多级表头的层级名称随正文格提供给辅助技术。

多层表头与业务行使用独立的选区坐标，跨页复制、粘贴不会把第一行业务数据误认作第二层表头；在业务行间按方向键或 Tab 跨页时，会跳过打印用途的重复表头。

在报表内按 Ctrl/Cmd + F 可打开或重新聚焦内容搜索；输入时显示检索状态和命中计数，无匹配时有独立反馈，清除按钮保留输入焦点。搜索框内 Enter / Shift + Enter 切换下一处 / 上一处匹配。Esc 或关闭按钮会停下正在执行的搜索和定位，保留关键词并将焦点返回搜索按钮。重新打开时可继续尚未完成的搜索。输入法组合期间的 Enter 不触发导航。搜索输入框继承预览主题，宿主可通过 `messages.closeSearch`、`prevSearchMatch`、`nextSearchMatch` 覆写辅助标签。

开启编辑后，选中或尝试编辑时在现有状态行解释可编辑性，涵盖公式、派生值、结构格、受保护内容和宿主权限。业务拒绝说明可通过 `editable.readOnlyReason(context)` 提供，权限仍由 `canEdit` 与保存服务验证。修改明细可按业务字段、行键和数据集检索，每次最多挂载100项，点击结果返回原报表位置；Esc 关闭并恢复入口焦点。

```ts
const report = useMachReport();
await report.focusField({ datasetId: "detail", rowKey: "HEAT-001", field: "quantity" });
await report.focusCell({ pageIndex: 0, componentIndex: 1, rowIndex: 0, columnIndex: 1 });
const selection = report.getSelection();
const text = report.copySelection();
const success = await report.pasteSelection("12\t00123\r\n0\t00124");
```

坐标 API 从 0 开始，页码导航从 1 开始。字段定位也可在预览的输入框内直接输入 `field`；需要指定业务行时调用 `focusField`。只操作已加载计划，未找到目标返回 `false`。`getSelection()` 返回独立快照，不修改预览状态。

## 当前命中与定位完成

默认搜索使用浅色标记全部已挂载的匹配，只为当前一处添加 `mrp-hit-current` 和 `aria-current="true"`。同一单元格中的重复文字以 `occurrence` 区分，离屏命中先通过逻辑地址挂载；无需宿主遍历可见标记猜测当前项。冻结列、冻结表头、交叉位置和焦点统一按包内层级呈现，普通焦点不会盖过固定区，打印与导出不携带这些装饰。

```vue
<ReportPreview
  :ref="report.ref"
  report-id="production"
  @search-change="onSearchChange"
  @locate-complete="onLocated"
/>
```

```ts
import { useMachReport, type ReportSearchSnapshot, type ReportLocateEvent } from "@agile-team/mach-report/vue";

const report = useMachReport();
function onSearchChange(snapshot: ReportSearchSnapshot) {
  // query / searching / matchIndex / matchCount / current；current 可能为 null。
}
function onLocated(event: ReportLocateEvent) {
  // source: search / cell / field；address 为已定位的逻辑目标。
}
const snapshot = report.getSearchState();
```

`current` 包含从0开始的 `pageIndex`、`componentIndex`、可选的 `rowIndex` / `columnIndex`，以及当前目标内从0开始的 `occurrence`。独立文本组件没有行列地址；网格使用真实合并锚点。`matchIndex` 同样从0开始，界面计数则显示1开始的序号；无命中时 `matchCount=0`、`current=null`。

`search-change` 同步搜索输入、扫描、切换结果、清空及计划重置的状态，地址尚未解析时 `current=null`。`getSearchState()` 与事件返回独立快照。`locate-complete` 在目标挂载且可从浏览器视口实际命中时发出。搜索定位携带相应 `search` 快照，键盘单元格定位与字段目录定位通过 `source` 区分。普通页面可以直接使用预览内置的定位提示。

## 可选的只读选区计算

普通接入只需一个开关，不必开启 `editable`，也不用额外注册组件或计算回调：

```vue
<MachReportPreview report-id="production" :params="query" :interaction="{ calculations: true }" />
```

也可由用户在「设置 → 高级」开启，启用后设置自动收起，报表保持可选。单击起点，用 Shift + 单击或 Shift + 方向键扩选，同一字段的选区在底部自动显示求和、均值与数值数量。连续操作合并等待150 ms，沿用同一套有界扫描和取消机制。跨字段选择显示量纲核对提示，自动摘要暂停。

底部“高级计算”打开侧栏，报表仍可在旁边选择。选定计算方式或输入受控表达式后点击“计算选区”。跨字段运行前需要确认单位一致。关闭侧栏或按 Esc 返回报表，焦点回到入口。模板中的正式总计与小计在设计器“字段”分区配置，随模板保存与输出。

| 方式 | 含义 |
| --- | --- |
| SUM | 对参与的原始数值求和 |
| AVERAGE / AVG | 数值平均值 |
| MIN / MAX | 数值最小 / 最大值 |
| COUNT | 有限数值格数量，包含真实 `0` |
| MEDIAN | 排序后的中位数；偶数个样本取中间两项均值 |
| 组合公式 | 对摘要变量做四则运算，如 `SUM / COUNT`、`(SUM - MIN) / COUNT` |

组合公式允许 `SUM`、`AVERAGE` / `AVG`、`MIN`、`MAX`、`COUNT`、`MEDIAN`、有限数值常量、`+ - * /` 及括号；名称不区分大小写。这里使用摘要变量，而非 Excel 的函数调用或单元格范围语法。长度最多 256 字符、64 个 token、16 层深度；脚本、属性访问、任意函数、外部引用及 Excel 原公式均不会执行。

参与规则与结果边界：

- 仅原始有限 `number` 纳入；显式文本格、文本编号、数字字符串、日期、布尔、空值及仅有展示文本的格排除，不隐式转换。真实 `0` 保留；缓存为数字的公式结果可参与静态分析，公式本身不求值。
- 合并格按锚点计一次；同一逻辑表的跨页片段按逻辑行与字段身份去重，打印表头、分组头及结构汇总不叠加。不同逻辑区域不作为一个选区混算。
- 没有可计算数值时，COUNT 返回 `0`，其余方式显示空结果；界面同时显示参与数值与排除格数。
- 计算采用 IEEE-754 浮点数；0～12 位展示精度只控制格式，不改源值。应选择单位与量纲一致的数据；不安全整数输入或结果、除零、溢出、非法表达式及超限均有诊断，不展示伪造的部分合计。
- 结果仅供当前本地分析，不触发字段编辑校验、保存回调或业务请求，不写数据库、不修改 KPI、模板与原公式。

预览默认限制选区面积为 100,000 格，扫描工作预算为 200,000（含片段遍历与合并跨度开销）。扫描和中位数排序分批让出事件循环；在途计算可以取消。选区、报表计划或公式配置变化，以及关闭能力、卸载预览，都会取消旧任务并清理旧结果。大范围查询仍应由业务服务端限制数据范围。

核心入口同时提供与框架无关的 `calculateReportSelection(plan, selection, options)` 和 `evaluateReportAggregateExpression(expression, summaries)`；`maxCells`、`maxScannedCells`、`signal` 属于显式高级调用选项，普通 Vue 接入无需设置预算或自行维护计算状态。

## 可选偏好存储

默认工具偏好只留在实例中。需要用户级记忆时注册一个存储适配器，页面仍然只传报表 ID：

```ts
import { createReportStoragePreferences, defineMachReportConfig } from "@agile-team/mach-report/vue";

const config = defineMachReportConfig({ defaults: {
  preferences: {
    key: `reports:${tenantId}:${userId}:tools`,
    adapter: createReportStoragePreferences(localStorage)
  },
  interaction: { frozenColumns: 1 }
} });
// 将 config 交给现有 app.use(machReportPlugin, { reports, config })。
```

`adapter` 提供 `load(key)`、`save(key, value)`，可同步或异步；`remove` 为可选扩展。加载结果只接收已知工具的布尔值；晚到的加载不会覆盖用户的新操作，保存按顺序执行。读写失败会发出 `warning`，当前实例仍可使用设置。键应包含用户/租户范围，退出登录后由应用清理；SSR 中在客户端取得浏览器存储后再注册。

当前适配器存储阅读/输出/编辑/导入工具的开关，以及标准纸张 `zoomMode` 和宽表 `wideZoomMode` 的缩放记忆。两个缩放值均为 `"fit"` 或 30～300 的百分比，与工具偏好共用同一 key 和有序写入队列。提供适配器后不再使用全局浏览器缩放键，切换用户、租户或报表 key 会重新加载对应偏好。未提供适配器的旧接入保留全局缩放记忆。恢复默认仅重置当前作用域；冻结数量是当前实例的交互配置，列宽、业务对齐和模板样式属于模板或宿主的展示配置，不会隐式写入工具偏好。

慢异步偏好适配器采用一条在途写入，并按 `adapter/key` 合并最新待写状态，最多保留 32 个待写作用域；同一作用域连续缩放无需逐次请求。切换作用域保持写入顺序，卸载会完成已排的最新快照并释放错误观察回调。超过待写容量时，最早尚未开始的偏好快照按 best effort 丢弃；此预算不涉及报表业务数据或保存事务。

## 导入兼容摘要与状态

Excel 导入完成后，预览保留 Sheet 导航，并展示可展开的兼容摘要：工作表名称、范围、行列数量和转换告警。只保留摘要数据，不在预览状态中额外复制整个模板。公式、日期和受保护格保持只读，公式不重算；完整边界见[Excel 模板导入](./EXCEL_IMPORT.md)。

编辑时可看到保存状态、净差异数量和冲突明细。错误保留当前计划；重新查询会取消在途操作并回到接口快照。设置中的隐藏工具不会自动丢弃正在输入的值：关闭编辑前会先校验并提交，失败时保留输入和编辑开关。

存在活动编辑器时，打开设置也会先等待当前修改完成；校验或保存失败会保留编辑器焦点，不会打开弹窗将错误输入遮在后方。

## 中文列目录与复杂宽表

点击「字段目录」打开搜索弹层，同时搜索中文列名、字段标识和多层合并标题，结果按章节 / 逻辑表 / 数据集分组。↑ / ↓ 选择候选项，Enter 定位，Esc 关闭并返回入口；无匹配时显示提示。一次最多挂载 100 个候选，超过上限时提示总匹配数，继续输入可缩小范围。

同名字段通过稳定 `tableId` 消歧，空数据报表可定位到对应表头；重复打印表头不会重复列出。目录从计划生成，使用侧不维护另一套字段配置。高级定位可调用 `focusField({ field, datasetId, tableId })`。

默认修改保护、可取消阶段状态与可定位输出诊断见[产品操作流程](./PRODUCT_WORKFLOWS.md)。普通页面无需为这些状态额外绑定事件；`state`、控制器与默认界面共用相同生命周期。

## 查询刷新与操作来源

需要在刷新时保留阅读内容的页面可以声明刷新策略。

```vue
<ReportPreview
  :report-id="code"
  :params="params"
  :fetcher="fetcher"
  :refresh="{ retainPrevious: true, key: templateRevision, pending: querying, stale: queryFailedOrCancelled, retry: queryReport }"
  :toolbar="{ unavailableReasons: { editing: readonlyReason } }"
/>
```

`pending` 表示宿主正在执行预览之前的 HTTP 查询，只阻止编辑和输出，保留现有本地草稿。宿主 HTTP 查询失败或取消且保留旧结果时，应结束 `pending` 并声明 `stale: true`，此时 `state.loading` 为 false、`state.stale` 为 true，旧结果继续可读，编辑和输出暂停。宿主新查询成功后清除该标记。外部查询由 `refresh.retry` 提供可等待的重试回调，旧快照条上的重试会调用该回调，组件去重处理在途点击并通过既有 error 回执报告失败。组件不会自行清除宿主的 `stale` 或 `pending`，宿主继续负责真实查询结果与状态。预览自身查询失败时沿用内部 reload。预览自身开始重新取数后，旧计划及其 `state.reportIds / state.params` 保留用于阅读，`state.stale` 为 true，编辑和输出暂停。请求失败或取消仍保留旧计划，重试成功再替换。新请求即使忽略 AbortSignal，过期结果也不能覆盖当前计划。

同一报表 ID、参数和 `key` 的成功刷新会恢复页码及双轴滚动位置，参数或模板身份变化时回首页。`key` 应包含影响布局的模板版本或版式身份。未设置 `retainPrevious` 的接入维持查询开始时清空预览的行为。查询条件不直接等同于已显示结果，宿主的记事、保存及冻结等动作应使用已加载快照的业务上下文。

`toolbar.unavailableReasons` 按工具名声明禁用原因，仅解释已有权限或能力限制。设置页会优先显示该原因，不能据此开启宿主未授权的能力。

### 统一导出入口

需要在预览出口追加原始数据下载的宿主可使用 `#export`，保留包内导出菜单及行为。

```vue
<ReportPreview v-bind="previewProps">
  <template #export="{ busy, exportReport, formats, messages }">
    <ReportExportMenu
      :busy="busy"
      :formats="formats"
      :messages="messages"
      @export="exportReport"
    />
  </template>
</ReportPreview>
```

插槽中的 `busy` 包含刷新、导入、保存、导出及打印状态。`exportReport(format)` 输出当前预览，原始数据下载由宿主提供，入口应明确两者的数据范围。没有提供该插槽时使用默认导出菜单。

导出失败时预览会保留报表。明确的临时网络故障或服务繁忙可手动重试同一操作。延迟加载的导出模块失败时提示刷新页面，点击「刷新页面」才会刷新整个浏览器页签。存在本地报表草稿时，需先保存或撤销才能刷新。字体配置、格式保真、预算等问题继续展示具体诊断；来源不明的网络提示也会保留原文，便于排查资源地址或跨域配置。

`@error(message, { code, cause })` 沿用原有消息与错误码。发生输出异常时，`cause` 保留实际抛出的对象或值，宿主可据此记录底层错误，或读取其嵌套原因。`state.error.cause` 提供同一信息。默认恢复交互无需配置，提示和按钮可通过 `messages.outputRetryHint`、`outputRetryLabel`、`outputReloadHint`、`outputReloadLabel` 和 `outputReloadSaveHint` 覆盖。
