/** Viewport coordinates for the portalled composer model picker. */
export function pickerPlacement(anchor: { left: number; top: number; bottom: number }, width: number, height: number, preferredWidth = 416, minAnchoredHeight = 0, tallest = 500) {
  const margin = 16;
  const gap = 8;
  const menuWidth = Math.min(preferredWidth, Math.max(0, width - margin * 2));
  const availableHeight = Math.max(0, height - margin * 2);
  const anchorTop = Math.min(anchor.top, height - margin + gap);
  const anchorBottom = Math.max(anchor.bottom, margin - gap);
  const above = Math.max(0, anchorTop - gap - margin);
  const below = Math.max(0, height - anchorBottom - gap - margin);
  const opensAbove = above >= below;
  const horizontal = {
    left: Math.max(margin, Math.min(anchor.left, width - margin - menuWidth)),
    width: menuWidth,
  };
  // On a short pane, don't sacrifice the model rows to keep the trigger exposed.
  const room = opensAbove ? above : below;
  if (room < minAnchoredHeight) {
    return { ...horizontal, top: margin, maxHeight: Math.min(tallest, availableHeight) };
  }
  return {
    ...horizontal,
    maxHeight: Math.min(tallest, room),
    ...(opensAbove ? { bottom: Math.max(margin, height - anchorTop + gap) } : { top: Math.max(margin, anchorBottom + gap) }),
  };
}
