// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FunctoidSummary } from '../src/protocol/mapEditorProtocol';
import { SourceLinkOption, TargetLinkOption } from '../src/model/mapModel';
import { LinkPropertiesDialog } from '../webview/src/components/LinkPropertiesDialog';
import { MapperBottomPanel } from '../webview/src/components/MapperBottomPanel';
import { getFunctoidUnavailableReason, isFunctoidAvailableInMode } from '../webview/src/components/mapperCapabilities';
import { lastMapperSchemaSegment, parentMapperSchemaPath } from '../webview/src/components/mapperSchemaPaths';
import { groupSchemaOptions } from '../webview/src/components/schemaOptions';

describe('JSON mapper surface', () => {
  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterEach(async () => {
    await act(async () => document.body.replaceChildren());
    vi.unstubAllGlobals();
  });

  it('shows accessible JSON input, Liquid preview, and selectable problems without changing XML mode', async () => {
    const panel = new MapperBottomPanel();
    const selectProblem = vi.fn();
    const callbacks = { onGenerateInstance: vi.fn(), onRunTest: vi.fn(), onProblemSelect: selectProblem };
    await act(async () => {
      panel.configure(true, 'instance', false, callbacks, 'liquid');
      panel.setLiquid('{{ content.name }}');
      panel.setProblems([{ severity: 'error', message: 'Unsupported mapping', pageId: 'p1', elementId: 'f1' }]);
      document.body.append(panel);
    });
    expect(panel.querySelector('textarea')?.getAttribute('aria-label')).toBe('Input JSON');
    expect(panel.querySelector('textarea')?.getAttribute('placeholder')).toContain('source JSON');
    await act(async () => panel.querySelector<HTMLButtonElement>('#mapper-liquid-tab')?.click());
    expect(panel.querySelector('[aria-label="Read-only Liquid template preview"]')?.textContent).toBe('{{ content.name }}');
    expect(panel.querySelector('#mapper-liquid-tab')?.getAttribute('aria-selected')).toBe('true');
    await act(async () => panel.querySelector<HTMLButtonElement>('#mapper-problems-tab')?.click());
    await act(async () => panel.querySelector<HTMLButtonElement>('#mapper-problems-panel button')?.click());
    expect(selectProblem).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'p1', elementId: 'f1' }));
    await act(async () => panel.configure(true, 'liquid', false, callbacks, 'xslt'));
    expect(panel.querySelector('#mapper-liquid-tab')).toBeNull();
    expect(panel.querySelector('textarea')?.getAttribute('aria-label')).toBe('Input XML');
  });

  it('gates Liquid-only and unsupported functoids by the actual map mode', () => {
    const legacy = { id: 101, liquidSupport: { level: 'native' } } as FunctoidSummary;
    const liquidOnly = { id: 9101, liquidOnly: true, liquidSupport: { level: 'emulated' } } as FunctoidSummary;
    const unsupported = {
      id: 600,
      liquidSupport: { level: 'unsupported', unsupportedReason: 'Scripting is unavailable.' },
    } as FunctoidSummary;
    expect(isFunctoidAvailableInMode(liquidOnly, 'xslt')).toBe(false);
    expect(isFunctoidAvailableInMode(liquidOnly, 'incomplete')).toBe(false);
    expect(isFunctoidAvailableInMode(liquidOnly, 'liquid')).toBe(true);
    expect(isFunctoidAvailableInMode(legacy, 'liquid')).toBe(true);
    expect(isFunctoidAvailableInMode(unsupported, 'liquid')).toBe(false);
    expect(isFunctoidAvailableInMode(unsupported, 'xslt')).toBe(true);
  });

  it('reports why functoids are unavailable for each schema pairing', () => {
    const liquidOnly = { id: 9101, liquidOnly: true, liquidSupport: { level: 'emulated' } } as FunctoidSummary;
    const unsupported = { id: 600, liquidSupport: { level: 'unsupported' } } as FunctoidSummary;
    const deferred = { liquidSupport: { level: 'deferred' } };
    const native = { liquidSupport: { level: 'native' } };
    expect(getFunctoidUnavailableReason(liquidOnly, 'xslt')).toBe('Available only for JSON-to-JSON Liquid maps.');
    expect(getFunctoidUnavailableReason(liquidOnly, 'mixed')).toBe('JSON and XML schemas cannot be mixed in one map.');
    expect(getFunctoidUnavailableReason(liquidOnly, 'incomplete')).toBe('Available only for JSON-to-JSON Liquid maps.');
    expect(getFunctoidUnavailableReason(liquidOnly, 'liquid')).toBeUndefined();
    expect(getFunctoidUnavailableReason(unsupported, 'xslt')).toBeUndefined();
    expect(getFunctoidUnavailableReason(unsupported, 'liquid')).toBe('Not supported in JSON-to-JSON Liquid maps.');
    expect(
      getFunctoidUnavailableReason(
        { ...unsupported, liquidSupport: { level: 'unsupported', unsupportedReason: 'Scripting is unavailable.' } },
        'liquid'
      )
    ).toBe('Scripting is unavailable.');
    expect(getFunctoidUnavailableReason(deferred, 'liquid')).toBe('Not yet supported in JSON-to-JSON Liquid maps.');
    expect(getFunctoidUnavailableReason(deferred, 'xslt')).toBeUndefined();
    expect(getFunctoidUnavailableReason(native, 'liquid')).toBeUndefined();
    expect(getFunctoidUnavailableReason(native, 'xslt')).toBeUndefined();
    for (const functoid of [liquidOnly, unsupported, deferred, native, {}]) {
      expect(getFunctoidUnavailableReason(functoid, 'mixed')).toBe('JSON and XML schemas cannot be mixed in one map.');
      expect(isFunctoidAvailableInMode(functoid, 'mixed')).toBe(false);
    }
  });

  it('exposes XML-only link directives only for resetting legacy JSON links', async () => {
    const dialog = new LinkPropertiesDialog();
    const onSave = vi.fn();
    await act(async () => {
      dialog.configure(
        {
          source: 'source',
          target: 'target',
          mode: 'liquid',
          sourceLinkOption: SourceLinkOption.MixedCopy,
          targetLinkOption: TargetLinkOption.TopDown,
        },
        { onSave, onCancel: vi.fn() }
      );
      document.body.append(dialog);
    });
    const legacySource = document.querySelector<HTMLOptionElement>(`option[value="${SourceLinkOption.MixedCopy}"]`);
    const legacyTarget = document.querySelector<HTMLOptionElement>(`option[value="${TargetLinkOption.TopDown}"]`);
    expect(legacySource?.disabled).toBe(true);
    expect(legacyTarget?.disabled).toBe(true);
    expect(document.querySelector(`option[value="${TargetLinkOption.BottomUp}"]`)).toBeNull();
    const sourceSelect = legacySource?.parentElement as HTMLSelectElement;
    const targetSelect = legacyTarget?.parentElement as HTMLSelectElement;
    await act(async () => {
      sourceSelect.value = SourceLinkOption.ValueCopy;
      sourceSelect.dispatchEvent(new Event('change', { bubbles: true }));
      targetSelect.value = TargetLinkOption.Flattening;
      targetSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'OK')?.click());
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ sourceLinkOption: SourceLinkOption.ValueCopy, targetLinkOption: TargetLinkOption.Flattening })
    );
  });

  it('groups schema choices and preserves escaped property paths', () => {
    expect(groupSchemaOptions(['Order.xsd', 'Customer.schema.json'], true)).toEqual([
      { label: 'JSON Schema', paths: ['Customer.schema.json'] },
      { label: 'XSD', paths: ['Order.xsd'] },
    ]);
    const path = String.raw`/Root/order\/id/arr\[0\]`;
    expect(parentMapperSchemaPath(path)).toBe(String.raw`/Root/order\/id`);
    expect(lastMapperSchemaSegment(path)).toBe('arr[0]');
    expect(lastMapperSchemaSegment(parentMapperSchemaPath(path))).toBe('order/id');
  });
});
