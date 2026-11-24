/** Private semantic IDs are recorded at commit time, never inferred from document snapshots. */
export const TEMPLATE_HISTORY_MESSAGES = {
  undoAction: "撤销{action}", redoAction: "重做{action}",
  historyTemplate: "模板修改", historyName: "模板名称修改", historyDescription: "说明修改",
  historyColumn: "字段属性修改", historyColumnWidth: "列宽修改", historyColumnHeader: "表头修改",
  historyColumnField: "字段绑定修改", historyColumnAlignment: "字段对齐修改", historyColumnVisibility: "列显隐修改",
  historyColumnOrder: "列顺序调整", historyColumnBatch: "批量字段修改", historyColumnAdd: "追加字段", historyColumnRemove: "移除字段",
  historyHeader: "多层表头修改", historyTotals: "合计配置修改", historyGeometry: "位置与尺寸调整", historyComponent: "组件属性修改",
  historyInsert: "添加组件", historyRemove: "删除组件", historyDuplicate: "复制组件", historyLayer: "组件层级调整",
  historyArrange: "选区排列", historyPageAdd: "新增版面", historyPageRemove: "删除版面", historyPageDuplicate: "复制版面", historyPage: "纸张与版面修改",
  historyRepeat: "按记录生成配置", historyJson: "JSON 修改", historyParams: "查询参数修改", historyRules: "计算与规则修改", historyExcel: "Excel 绑定", historyTools: "工具配置修改", historyReuse: "片段与样式修改",
};
export type TemplateHistoryAction = Exclude<keyof typeof TEMPLATE_HISTORY_MESSAGES, "undoAction" | "redoAction">;

export function toolHistoryAction(tool: string): TemplateHistoryAction {
  switch (tool) {
    case "params": return "historyParams";
    case "rules": return "historyRules";
    case "excel": return "historyExcel";
    default: return "historyTools";
  }
}
