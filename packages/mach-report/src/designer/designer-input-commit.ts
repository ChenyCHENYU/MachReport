type NativeControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** Each canvas owns its commit boundary; failed native edits survive repeated selection attempts. */
export function createDesignerInputCommit() {
  let rejected = new WeakSet<NativeControl>();
  function commit(canvas: HTMLElement | undefined, accepted?: () => boolean): boolean {
    const owner = canvas?.closest(".mr-designer");
    const active = canvas?.ownerDocument.activeElement;
    if (!owner || !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) || active.closest(".mr-designer") !== owner) return true;
    if (!active.checkValidity()) { active.reportValidity(); active.focus({ preventScroll: true }); return false; }
    let changed = false;
    const markChange = () => { changed = true; };
    // The listener is scoped to this one control/transition, never to document.
    active.addEventListener("change", markChange, true);
    try { active.blur(); } finally { active.removeEventListener("change", markChange, true); }
    if ((changed || rejected.has(active)) && accepted?.() === false) {
      rejected.add(active); active.focus({ preventScroll: true }); return false;
    }
    rejected.delete(active);
    return true;
  }
  return { commit, reset: () => { rejected = new WeakSet(); } };
}
