import type { DatasetContract, TemplateComponent } from "@agile-team/mach-report";
import type { TEMPLATE_EDITOR_MESSAGES } from "./messages";

/** Shared names keep the visual directory and keyboard canvas on the same target. */
export function describeTemplateComponents(
  components: readonly TemplateComponent[],
  messages: typeof TEMPLATE_EDITOR_MESSAGES,
  schema?: DatasetContract,
): { index: number; name: string }[] {
  const names = {
    text: messages.insertText, list: messages.insertList, image: messages.insertImage,
    rect: messages.insertRect, qrcode: messages.insertQrcode, barcode: messages.insertBarcode,
    chart: messages.chartComponent, line: messages.lineComponent, ellipse: messages.ellipseComponent,
  };
  const fields = new Map(schema?.fields.map(field => [field.field, field.label || field.field]));
  return components.map((component, index) => {
    const type = names[component.kind];
    const content = component.kind === "list" ? component.title || component.dataset
      : component.binding ? fields.get(component.binding.field) || component.binding.field
      : component.chartBinding?.title || component.text;
    const title = content?.replace(/\s+/g, " ").trim().slice(0, 60);
    return { index, name: title && title !== type ? `${type} · ${title}` : type };
  });
}
