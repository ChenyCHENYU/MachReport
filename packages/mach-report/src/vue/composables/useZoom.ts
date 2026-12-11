import { getCurrentScope, onScopeDispose, ref } from "vue";

/**
 * 缩放状态（transform: scale 方案）：
 * - fit 模式：按视口宽自适应，超宽表也能完整缩入视口
 * - raw 模式：固定百分比（30%~300%）
 * transform 而非 CSS zoom：标准属性、跨浏览器、零重排。
 */
export function useZoom(
  getFitInputs: () => { viewport: HTMLElement | null; pageWidthPx: number } | null
) {
  const zoom = ref(1);
  const zoomMode = ref<"fit" | "raw">("fit");
  let fitRaf = 0;

  function cancelFit(): void {
    if (fitRaf) cancelAnimationFrame(fitRaf);
    fitRaf = 0;
  }

  function measureFit(): void {
    const inputs = getFitInputs();
    const width = inputs?.viewport?.clientWidth ?? 0;
    // ResizeObserver will measure a hidden viewport again once it becomes visible.
    if (!inputs || width <= 48 || !Number.isFinite(inputs.pageWidthPx)) return;
    zoom.value = Math.min(1, (width - 48) / Math.max(1, inputs.pageWidthPx));
  }

  function applyFitZoom(): void {
    if (fitRaf) return;
    fitRaf = requestAnimationFrame(() => {
      fitRaf = 0;
      if (zoomMode.value === "fit") measureFit();
    });
  }

  function setZoom(mode: "fit" | number): void {
    if (mode === "fit") {
      cancelFit();
      zoomMode.value = "fit";
      measureFit();
    } else {
      if (!Number.isFinite(mode)) return;
      cancelFit();
      zoomMode.value = "raw";
      zoom.value = Math.min(3, Math.max(0.3, mode / 100));
    }
  }

  if (getCurrentScope()) onScopeDispose(cancelFit);

  return { zoom, zoomMode, applyFitZoom, setZoom };
}
