export const QUICK_ADD_DRAG_THRESHOLD_PX: number;

export interface QuickAddModifierEvent {
  isTrusted?: boolean;
  button?: number;
  clientX?: number;
  clientY?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export interface QuickAddPress {
  x: number;
  y: number;
  ctrlKey: boolean;
  metaKey: boolean;
}

export function hasQuickAddModifier(event?: QuickAddModifierEvent | null): boolean;
export function quickAddPressFromEvent(event?: QuickAddModifierEvent | null): Readonly<QuickAddPress> | null;
export function isQuickAddDrag(
  press: QuickAddPress | null | undefined,
  event?: QuickAddModifierEvent | null,
  thresholdPx?: number
): boolean;
