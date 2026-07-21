export function clampTooltipPosition(
  point: { x: number; y: number },
  containerRect: DOMRect,
  tooltipSize: { width: number; height: number },
  offset = { x: 12, y: 8 },
): { left: number; top: number } {
  const pad = 8;
  const maxLeft = Math.max(pad, containerRect.width - tooltipSize.width - pad);
  const maxTop = Math.max(pad, containerRect.height - tooltipSize.height - pad);
  const left = Math.min(Math.max(pad, point.x + offset.x), maxLeft);
  const top = Math.min(Math.max(pad, point.y + offset.y), maxTop);
  return { left, top };
}
