import type { RootState } from '../../store';

// A host can open a run or compare view without separately setting the readOnly option.
export const isWorkflowEditLocked = (
  { readOnly, isMonitoringView }: RootState['designerOptions'],
  compare?: RootState['compare']
): boolean => Boolean(readOnly || isMonitoringView || compare?.isCompareView);
