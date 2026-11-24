import { onBeforeUnmount, shallowRef, watch, type CSSProperties, type Ref } from "vue";

function verticalBounds(origin: DOMRect, host?: DOMRect): CSSProperties {
  const top = Math.max(0, host?.height ? host.top : 0) + 8;
  const bottom = Math.min(window.innerHeight, host?.height ? host.bottom : window.innerHeight) - 8;
  const below = bottom - origin.bottom - 7, above = origin.top - top - 7;
  // In a short host, overlay the local surface rather than create an unusable zero-height menu.
  if (Math.max(below, above) < 160) return { top: `${top - origin.top}px`, bottom: "auto", maxHeight: `${Math.max(24, bottom - top)}px` };
  return below >= above
    ? { top: `${origin.height + 7}px`, bottom: "auto", maxHeight: `${below}px` }
    : { top: "auto", bottom: `${origin.height + 7}px`, maxHeight: `${above}px` };
}

/** Measure only an open popup; embedding boundaries take priority over the browser width. */
export function usePopoverBounds(opened: Ref<boolean>, root: Ref<HTMLElement | null>, preferredWidth = 400) {
  const style = shallowRef<CSSProperties>({});
  let dispose = () => {};
  watch(opened, value => {
    dispose(); dispose = () => {};
    if (!value || !root.value || typeof window === "undefined") { style.value = {}; return; }
    const anchor = root.value;
    const boundary = anchor.closest<HTMLElement>(".mach-report-preview,.mr-designer,.mr-label-studio");
    function measure(): void {
      const origin = anchor.getBoundingClientRect(), host = boundary?.getBoundingClientRect();
      const left = Math.max(0, host?.width ? host.left : 0) + 8;
      const right = Math.min(window.innerWidth, host?.width ? host.right : window.innerWidth) - 8;
      const width = Math.min(preferredWidth, Math.max(0, right - left));
      const x = Math.max(left, Math.min(origin.right - width, right - width));
      style.value = { width: `${width}px`, left: `${x - origin.left}px`, right: "auto", ...verticalBounds(origin, host) };
    }
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(anchor);
    if (boundary) observer?.observe(boundary);
    function onScroll(event: Event): void {
      if (!(event.target instanceof Node) || !anchor.contains(event.target)) measure();
    }
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    dispose = () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, { flush: "post" });
  onBeforeUnmount(() => dispose());
  return style;
}
