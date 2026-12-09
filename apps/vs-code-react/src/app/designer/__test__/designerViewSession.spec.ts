import { DesignerViewType } from '../constants';
import { createDesignerViewSession, designerViewSessionReducer } from '../designerViewSession';
import { describe, expect, it } from 'vitest';

const workflow = (action: string, extra: Record<string, unknown> = {}) => ({
  ...extra,
  definition: { actions: { [action]: { type: action } } },
  kind: 'stateful',
});

describe('designerViewSessionReducer', () => {
  it('keeps saved and working workflows distinct across Monitoring and Discard', () => {
    const saved = workflow('Compose');
    const draft = workflow('Response');
    let state = createDesignerViewSession(saved, false, '');

    state = designerViewSessionReducer(state, { type: 'enterMonitoring', workflow: draft, runId: 'run-1' });
    expect(state.view).toBe(DesignerViewType.Monitoring);
    expect(state.working).toEqual(draft);
    expect(state.saved).toEqual(saved);

    state = designerViewSessionReducer(state, { type: 'enterWorkflow' });
    expect(state.working).toEqual(draft);

    state = designerViewSessionReducer(state, { type: 'discard' });
    expect(state.working).toEqual(saved);
  });

  it('freezes the mounted Code seed while adopting saved Code and host baselines', () => {
    const initial = workflow('Compose', { settings: { original: true } });
    const codeDraft = workflow('Response', { settings: { original: true } });
    const refreshed = workflow('External', { settings: { refreshed: true } });
    const savedCode = workflow('Terminate', { settings: { refreshed: true } });
    let state = createDesignerViewSession(initial, false, '');

    state = designerViewSessionReducer(state, { type: 'enterCode', workflow: codeDraft });
    expect(state.code?.seed).toEqual(codeDraft);
    expect(state.code?.baselineDefinition).toEqual(initial.definition);
    expect(state.code?.ownsWorkingDraft).toBe(true);
    expect(state.working).toEqual(codeDraft);

    state = designerViewSessionReducer(state, { type: 'hostRefresh', workflow: refreshed, updateWorking: false });
    expect(state.saved).toEqual(refreshed);
    expect(state.code?.seed).toEqual(codeDraft);

    state = designerViewSessionReducer(state, { type: 'commitCode', workflow: savedCode, saved: true });
    expect(state.saved).toEqual(savedCode);
    expect(state.working).toEqual(savedCode);
    expect(state.code?.seed).toEqual(codeDraft);
    expect(state.code?.baselineDefinition).toEqual(savedCode.definition);
    expect(state.code?.ownsWorkingDraft).toBe(false);
  });

  it('resets the mounted Code seed to the latest saved baseline on Discard', () => {
    const initial = workflow('Compose');
    const refreshed = workflow('Response');
    let state = createDesignerViewSession(initial, false, '');

    state = designerViewSessionReducer(state, { type: 'enterCode', workflow: initial });
    state = designerViewSessionReducer(state, { type: 'hostRefresh', workflow: refreshed, updateWorking: false });
    state = designerViewSessionReducer(state, { type: 'discard' });

    expect(state.view).toBe(DesignerViewType.Code);
    expect(state.working).toEqual(refreshed);
    expect(state.code?.seed).toEqual(refreshed);
    expect(state.code?.baselineDefinition).toEqual(refreshed.definition);
    expect(state.code?.ownsWorkingDraft).toBe(false);
  });
});
