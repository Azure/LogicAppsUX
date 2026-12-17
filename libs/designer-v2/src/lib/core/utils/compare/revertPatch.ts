import type { Workflow } from '../../../common/models/workflow';
import { buildConnectionReferencesFromConnectionsParameter } from '../../parsers/ParseReduxAction';
import { cloneCompareValue as clone } from './parameterDiff';
import { equals, removeIdTag, type ConnectionReference, type LogicAppsV2 } from '@microsoft/logic-apps-shared';

const SCOPE_CHILD_KEYS = ['actions', 'else', 'cases', 'default', 'tools', 'channels', 'handoffs'] as const;
const CONTAINER_TYPES = new Set(['scope', 'if', 'foreach', 'until', 'switch', 'agent']);

export type ContainerSegment =
  | { kind: 'actions'; parentId: string }
  | { kind: 'else'; parentId: string }
  | { kind: 'case'; parentId: string; caseKey: string }
  | { kind: 'default'; parentId: string }
  | { kind: 'toolActions'; parentId: string; toolKey: string }
  | { kind: 'mcpTool'; parentId: string };

export interface NodeDefinitionLocation {
  isTrigger: boolean;
  isMcpTool: boolean;
  operation: any;
  container: Record<string, any>;
  segments: ContainerSegment[];
  pathKey: string;
}

export interface RevertPatchResult {
  workflow: Workflow;
  changed: boolean;
  deletedAddedNode?: boolean;
  restoredNode?: boolean;
}

const serializePath = (segments: ContainerSegment[]): string =>
  segments
    .map((seg) => {
      switch (seg.kind) {
        case 'actions':
          return `${seg.parentId}:actions`;
        case 'else':
          return `${seg.parentId}:else`;
        case 'case':
          return `${seg.parentId}:case:${seg.caseKey}`;
        case 'default':
          return `${seg.parentId}:default`;
        case 'toolActions':
          return `${seg.parentId}:tool:${seg.toolKey}`;
        case 'mcpTool':
          return `${seg.parentId}:mcpTool`;
        default:
          return '';
      }
    })
    .join('/');

export const isA2ATriggerOperation = (operation: any): boolean =>
  equals(operation?.type ?? '', 'Request') && equals(operation?.kind ?? '', 'Agent');

const isStructuralContainerOperation = (operation: any): boolean => {
  if (!operation || typeof operation !== 'object') {
    return false;
  }
  if (typeof operation.type === 'string' && CONTAINER_TYPES.has(operation.type.toLowerCase())) {
    return true;
  }
  return SCOPE_CHILD_KEYS.some((key) => key in operation);
};

export const findNodeLocationInDefinition = (
  definition: LogicAppsV2.WorkflowDefinition | undefined,
  nodeId: string
): NodeDefinitionLocation | undefined => {
  if (!definition) {
    return undefined;
  }
  const cleanId = removeIdTag(nodeId);
  const triggers = (definition.triggers ?? {}) as Record<string, any>;
  if (Object.prototype.hasOwnProperty.call(triggers, cleanId)) {
    return {
      isTrigger: true,
      isMcpTool: false,
      operation: triggers[cleanId],
      container: triggers,
      segments: [],
      pathKey: 'triggers',
    };
  }

  const search = (actions: Record<string, any> | undefined, segments: ContainerSegment[]): NodeDefinitionLocation | undefined => {
    if (!actions || typeof actions !== 'object') {
      return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(actions, cleanId)) {
      return {
        isTrigger: false,
        isMcpTool: false,
        operation: actions[cleanId],
        container: actions,
        segments,
        pathKey: `root/${serializePath(segments)}`,
      };
    }

    for (const [parentId, action] of Object.entries(actions)) {
      if (!action || typeof action !== 'object') {
        continue;
      }
      if (action.actions) {
        const found = search(action.actions, [...segments, { kind: 'actions', parentId }]);
        if (found) {
          return found;
        }
      }
      if (action.else?.actions) {
        const found = search(action.else.actions, [...segments, { kind: 'else', parentId }]);
        if (found) {
          return found;
        }
      }
      if (action.cases && typeof action.cases === 'object') {
        for (const [caseKey, caseDef] of Object.entries(action.cases as Record<string, any>)) {
          if (caseDef?.actions) {
            const found = search(caseDef.actions, [...segments, { kind: 'case', parentId, caseKey }]);
            if (found) {
              return found;
            }
          }
        }
      }
      if (action.default?.actions) {
        const found = search(action.default.actions, [...segments, { kind: 'default', parentId }]);
        if (found) {
          return found;
        }
      }
      if (action.tools && typeof action.tools === 'object') {
        if (Object.prototype.hasOwnProperty.call(action.tools, cleanId) && !action.tools[cleanId]?.actions) {
          const mcpSegments: ContainerSegment[] = [...segments, { kind: 'mcpTool', parentId }];
          return {
            isTrigger: false,
            isMcpTool: true,
            operation: action.tools[cleanId],
            container: action.tools,
            segments: mcpSegments,
            pathKey: `root/${serializePath(mcpSegments)}`,
          };
        }
        for (const [toolKey, toolDef] of Object.entries(action.tools as Record<string, any>)) {
          if (toolDef?.actions) {
            const found = search(toolDef.actions, [...segments, { kind: 'toolActions', parentId, toolKey }]);
            if (found) {
              return found;
            }
          }
        }
      }
    }
    return undefined;
  };

  return search(definition.actions as Record<string, any> | undefined, []);
};

/**
 * Returns true if `targetId` is reachable by walking `runAfter` predecessors starting from `startId`.
 * Adding a dependency `nodeId -> candidatePredId` would create a cycle iff
 * `candidatePredId === nodeId || hasRunAfterPath(actionsMap, candidatePredId, nodeId)`.
 */
export const hasRunAfterPath = (actionsMap: Record<string, any>, startId: string, targetId: string): boolean => {
  const visited = new Set<string>();
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const curr = queue.shift() as string;
    if (curr === targetId) {
      return true;
    }
    if (visited.has(curr)) {
      continue;
    }
    visited.add(curr);
    const runAfter = actionsMap[curr]?.runAfter;
    if (runAfter && typeof runAfter === 'object') {
      for (const pred of Object.keys(runAfter)) {
        if (!visited.has(pred)) {
          queue.push(pred);
        }
      }
    }
  }
  return false;
};

/**
 * Resolves a baseline `runAfter` map to surviving siblings in `draftSiblings` without introducing cycles.
 * If a baseline predecessor is missing from `draftSiblings`, walks upward through `baselineSiblings`
 * to inherit the nearest surviving ancestors.
 */
export const resolveAcyclicRunAfter = (
  nodeId: string,
  baselineRunAfter: Record<string, string[]> | undefined,
  baselineSiblings: Record<string, any> | undefined,
  draftSiblings: Record<string, any>
): Record<string, string[]> => {
  const resolved: Record<string, string[]> = {};
  if (!baselineRunAfter || typeof baselineRunAfter !== 'object') {
    return resolved;
  }

  for (const [directPredId, statuses] of Object.entries(baselineRunAfter)) {
    const visited = new Set<string>();
    const queue: string[] = [directPredId];
    while (queue.length > 0) {
      const candidateId = queue.shift() as string;
      if (visited.has(candidateId) || candidateId === nodeId) {
        continue;
      }
      visited.add(candidateId);

      if (Object.prototype.hasOwnProperty.call(draftSiblings, candidateId)) {
        if (!resolved[candidateId] && !hasRunAfterPath(draftSiblings, candidateId, nodeId)) {
          resolved[candidateId] = clone(statuses);
        }
        continue;
      }

      const upstreamRunAfter = baselineSiblings?.[candidateId]?.runAfter;
      if (upstreamRunAfter && typeof upstreamRunAfter === 'object') {
        for (const upstreamId of Object.keys(upstreamRunAfter)) {
          if (!visited.has(upstreamId)) {
            queue.push(upstreamId);
          }
        }
      }
    }
  }

  return resolved;
};

const rewireDependentsOnDelete = (actionsMap: Record<string, any>, deletedId: string): void => {
  const deletedPreds = (actionsMap[deletedId]?.runAfter ?? {}) as Record<string, string[]>;
  delete actionsMap[deletedId];

  for (const [sibId, sibOp] of Object.entries(actionsMap)) {
    if (!sibOp?.runAfter || !Object.prototype.hasOwnProperty.call(sibOp.runAfter, deletedId)) {
      continue;
    }
    delete sibOp.runAfter[deletedId];
    for (const [predId, predStatuses] of Object.entries(deletedPreds)) {
      if (
        predId !== sibId &&
        Object.prototype.hasOwnProperty.call(actionsMap, predId) &&
        !Object.prototype.hasOwnProperty.call(sibOp.runAfter, predId) &&
        !hasRunAfterPath(actionsMap, predId, sibId)
      ) {
        sibOp.runAfter[predId] = clone(predStatuses);
      }
    }
  }
};

const rewireBaselineSuccessorsOnRestore = (
  draftSiblings: Record<string, any>,
  baselineSiblings: Record<string, any> | undefined,
  restoredId: string
): void => {
  if (!baselineSiblings) {
    return;
  }
  const restoredPreds = new Set(Object.keys(draftSiblings[restoredId]?.runAfter ?? {}));

  for (const [sibId, sibOp] of Object.entries(draftSiblings)) {
    if (sibId === restoredId || !sibOp || typeof sibOp !== 'object') {
      continue;
    }
    const baselineSibRunAfter = baselineSiblings[sibId]?.runAfter as Record<string, string[]> | undefined;
    if (!baselineSibRunAfter || !Object.prototype.hasOwnProperty.call(baselineSibRunAfter, restoredId)) {
      continue;
    }
    if (hasRunAfterPath(draftSiblings, restoredId, sibId)) {
      continue;
    }
    sibOp.runAfter = {
      ...(sibOp.runAfter ?? {}),
      [restoredId]: clone(baselineSibRunAfter[restoredId]),
    };
    for (const inheritedPred of restoredPreds) {
      if (!Object.prototype.hasOwnProperty.call(baselineSibRunAfter, inheritedPred)) {
        delete sibOp.runAfter[inheritedPred];
      }
    }
  }
};

const collectReferencedAssets = (operation: any, connectionKeys: Set<string>, staticResultKeys: Set<string>): void => {
  if (!operation || typeof operation !== 'object') {
    return;
  }
  const refName = operation?.inputs?.host?.connection?.referenceName ?? operation?.inputs?.host?.connectionReferenceName;
  if (typeof refName === 'string' && refName) {
    connectionKeys.add(refName);
  }
  const staticResultName = operation?.runtimeConfiguration?.staticResult?.name;
  if (typeof staticResultName === 'string' && staticResultName) {
    staticResultKeys.add(staticResultName);
  }

  const walkMap = (map: Record<string, any> | undefined) => {
    if (map && typeof map === 'object') {
      for (const child of Object.values(map)) {
        collectReferencedAssets(child, connectionKeys, staticResultKeys);
      }
    }
  };

  walkMap(operation.actions);
  walkMap(operation.else?.actions);
  if (operation.cases && typeof operation.cases === 'object') {
    for (const caseDef of Object.values(operation.cases as Record<string, any>)) {
      walkMap(caseDef?.actions);
    }
  }
  walkMap(operation.default?.actions);
  if (operation.tools && typeof operation.tools === 'object') {
    for (const toolDef of Object.values(operation.tools as Record<string, any>)) {
      collectReferencedAssets(toolDef, connectionKeys, staticResultKeys);
    }
  }
};

const getBaselineConnectionRefsMap = (baselineWorkflow: Workflow): Record<string, ConnectionReference> => ({
  ...(baselineWorkflow.connectionReferences ?? {}),
  ...(Object.keys(baselineWorkflow.connectionReferences ?? {}).length === 0
    ? buildConnectionReferencesFromConnectionsParameter(baselineWorkflow.parameters?.['$connections']?.value)
    : {}),
});

const restoreReferencedAssets = (draftWorkflow: Workflow, baselineWorkflow: Workflow, operation: any): void => {
  const connectionKeys = new Set<string>();
  const staticResultKeys = new Set<string>();
  collectReferencedAssets(operation, connectionKeys, staticResultKeys);

  if (connectionKeys.size > 0) {
    const baselineRefs = getBaselineConnectionRefsMap(baselineWorkflow);
    for (const key of connectionKeys) {
      if (baselineRefs[key] && !draftWorkflow.connectionReferences?.[key]) {
        draftWorkflow.connectionReferences = {
          ...(draftWorkflow.connectionReferences ?? {}),
          [key]: clone(baselineRefs[key]),
        };
      }
    }
  }

  if (staticResultKeys.size > 0) {
    const baselineStaticResults = (baselineWorkflow.definition as any)?.staticResults as Record<string, any> | undefined;
    if (baselineStaticResults) {
      for (const key of staticResultKeys) {
        if (baselineStaticResults[key] && !(draftWorkflow.definition as any)?.staticResults?.[key]) {
          (draftWorkflow.definition as any).staticResults = {
            ...((draftWorkflow.definition as any).staticResults ?? {}),
            [key]: clone(baselineStaticResults[key]),
          };
        }
      }
    }
  }
};

const createEmptyContainerShell = (baselineContainerOp: any): any => {
  const shell = clone(baselineContainerOp);
  if ('actions' in shell) {
    shell.actions = {};
  }
  if ('else' in shell) {
    delete shell.else;
  }
  if ('cases' in shell) {
    shell.cases = {};
  }
  if ('default' in shell) {
    delete shell.default;
  }
  if ('tools' in shell) {
    shell.tools = {};
  }
  return shell;
};

const ensureContainerInDraft = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  segments: ContainerSegment[]
): Record<string, any> | undefined => {
  if (!draftWorkflow.definition.actions || typeof draftWorkflow.definition.actions !== 'object') {
    draftWorkflow.definition.actions = {};
  }
  let currentDraftMap = draftWorkflow.definition.actions as Record<string, any>;
  let currentBaselineMap = (baselineWorkflow.definition.actions ?? {}) as Record<string, any>;

  for (const seg of segments) {
    const baselineParent = currentBaselineMap[seg.parentId];
    if (!baselineParent || typeof baselineParent !== 'object') {
      return undefined;
    }

    if (!Object.prototype.hasOwnProperty.call(currentDraftMap, seg.parentId)) {
      const shell = createEmptyContainerShell(baselineParent);
      shell.runAfter = resolveAcyclicRunAfter(seg.parentId, baselineParent.runAfter, currentBaselineMap, currentDraftMap);
      currentDraftMap[seg.parentId] = shell;
      rewireBaselineSuccessorsOnRestore(currentDraftMap, currentBaselineMap, seg.parentId);
      restoreReferencedAssets(draftWorkflow, baselineWorkflow, shell);
    }

    const draftParent = currentDraftMap[seg.parentId];
    if (!draftParent || typeof draftParent !== 'object' || !equals(draftParent.type ?? '', baselineParent.type ?? '')) {
      return undefined;
    }

    switch (seg.kind) {
      case 'actions': {
        if (!draftParent.actions || typeof draftParent.actions !== 'object') {
          draftParent.actions = {};
        }
        currentDraftMap = draftParent.actions;
        currentBaselineMap = baselineParent.actions ?? {};
        break;
      }
      case 'else': {
        if (!draftParent.else || typeof draftParent.else !== 'object') {
          draftParent.else = { actions: {} };
        }
        if (!draftParent.else.actions || typeof draftParent.else.actions !== 'object') {
          draftParent.else.actions = {};
        }
        currentDraftMap = draftParent.else.actions;
        currentBaselineMap = baselineParent.else?.actions ?? {};
        break;
      }
      case 'case': {
        if (!draftParent.cases || typeof draftParent.cases !== 'object') {
          draftParent.cases = {};
        }
        if (!draftParent.cases[seg.caseKey]) {
          const baselineCase = baselineParent.cases?.[seg.caseKey];
          draftParent.cases[seg.caseKey] = {
            ...(baselineCase ? clone(baselineCase) : {}),
            actions: {},
          };
        }
        if (!draftParent.cases[seg.caseKey].actions) {
          draftParent.cases[seg.caseKey].actions = {};
        }
        currentDraftMap = draftParent.cases[seg.caseKey].actions;
        currentBaselineMap = baselineParent.cases?.[seg.caseKey]?.actions ?? {};
        break;
      }
      case 'default': {
        if (!draftParent.default || typeof draftParent.default !== 'object') {
          draftParent.default = { actions: {} };
        }
        if (!draftParent.default.actions || typeof draftParent.default.actions !== 'object') {
          draftParent.default.actions = {};
        }
        currentDraftMap = draftParent.default.actions;
        currentBaselineMap = baselineParent.default?.actions ?? {};
        break;
      }
      case 'toolActions': {
        if (!draftParent.tools || typeof draftParent.tools !== 'object') {
          draftParent.tools = {};
        }
        if (!draftParent.tools[seg.toolKey]) {
          const baselineTool = baselineParent.tools?.[seg.toolKey];
          draftParent.tools[seg.toolKey] = {
            ...(baselineTool ? clone(baselineTool) : {}),
            actions: {},
          };
        }
        if (!draftParent.tools[seg.toolKey].actions) {
          draftParent.tools[seg.toolKey].actions = {};
        }
        currentDraftMap = draftParent.tools[seg.toolKey].actions;
        currentBaselineMap = baselineParent.tools?.[seg.toolKey]?.actions ?? {};
        break;
      }
      case 'mcpTool': {
        if (!draftParent.tools || typeof draftParent.tools !== 'object') {
          draftParent.tools = {};
        }
        return draftParent.tools;
      }
      default:
        return undefined;
    }
  }

  return currentDraftMap;
};

const syncWorkflowKindForTrigger = (nextDraft: Workflow, baselineWorkflow: Workflow, targetTrigger: any): void => {
  const targetIsA2A = isA2ATriggerOperation(targetTrigger);
  const currentIsA2A = equals(nextDraft.kind ?? '', 'Agent');
  if (targetIsA2A && !currentIsA2A) {
    nextDraft.kind = 'Agent';
  } else if (!targetIsA2A && currentIsA2A) {
    nextDraft.kind = baselineWorkflow.kind && !equals(baselineWorkflow.kind, 'Agent') ? baselineWorkflow.kind : 'Stateful';
  }
};

/**
 * Pure JSON patch that reverts a single node (added, modified, or removed trigger/action/scope/MCP tool)
 * in `draftWorkflow` back to its state in `baselineWorkflow`.
 */
export const patchWorkflowRevertNode = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  nodeId: string,
  draftNodeIdOverride?: string
): RevertPatchResult => {
  const nextDraft = clone(draftWorkflow);
  const baselineId = removeIdTag(nodeId);
  const draftId = removeIdTag(draftNodeIdOverride ?? nodeId);

  const draftLoc = findNodeLocationInDefinition(nextDraft.definition, draftId);
  const baselineLoc = findNodeLocationInDefinition(baselineWorkflow.definition, baselineId);

  // Case 1: Added node (exists in draft, not in baseline) -> remove & rewire dependents.
  if (draftLoc && !baselineLoc) {
    if (draftLoc.isTrigger || draftLoc.isMcpTool) {
      delete draftLoc.container[draftId];
    } else {
      rewireDependentsOnDelete(draftLoc.container, draftId);
    }
    return { workflow: nextDraft, changed: true, deletedAddedNode: true };
  }

  // Case 2: Removed node (exists in baseline, not in draft) -> restore into target container.
  if (!draftLoc && baselineLoc) {
    if (baselineLoc.isTrigger) {
      const restoredTrigger = clone(baselineLoc.operation);
      nextDraft.definition.triggers = { [baselineId]: restoredTrigger };
      restoreReferencedAssets(nextDraft, baselineWorkflow, restoredTrigger);
      syncWorkflowKindForTrigger(nextDraft, baselineWorkflow, restoredTrigger);
      return { workflow: nextDraft, changed: true, restoredNode: true };
    }

    const targetContainer = ensureContainerInDraft(nextDraft, baselineWorkflow, baselineLoc.segments);
    if (!targetContainer) {
      return { workflow: draftWorkflow, changed: false };
    }

    const restoredOp = clone(baselineLoc.operation);
    if (!baselineLoc.isMcpTool) {
      restoredOp.runAfter = resolveAcyclicRunAfter(baselineId, baselineLoc.operation?.runAfter, baselineLoc.container, targetContainer);
    }
    targetContainer[baselineId] = restoredOp;
    if (!baselineLoc.isMcpTool) {
      rewireBaselineSuccessorsOnRestore(targetContainer, baselineLoc.container, baselineId);
    }
    restoreReferencedAssets(nextDraft, baselineWorkflow, restoredOp);
    return { workflow: nextDraft, changed: true, restoredNode: true };
  }

  // Case 3: Modified node (exists in both draft and baseline).
  if (draftLoc && baselineLoc) {
    if (baselineLoc.isTrigger) {
      const restoredTrigger = clone(baselineLoc.operation);
      if (!draftLoc.isTrigger) {
        rewireDependentsOnDelete(draftLoc.container, draftId);
      }
      nextDraft.definition.triggers = { [baselineId]: restoredTrigger };
      restoreReferencedAssets(nextDraft, baselineWorkflow, restoredTrigger);
      syncWorkflowKindForTrigger(nextDraft, baselineWorkflow, restoredTrigger);
      return { workflow: nextDraft, changed: true };
    }

    const currentIsContainer = isStructuralContainerOperation(draftLoc.operation);
    const baselineIsContainer = isStructuralContainerOperation(baselineLoc.operation);
    const isSameContainerType =
      currentIsContainer && baselineIsContainer && equals(draftLoc.operation?.type ?? '', baselineLoc.operation?.type ?? '');

    const nextOp = clone(baselineLoc.operation);
    if (isSameContainerType) {
      for (const key of SCOPE_CHILD_KEYS) {
        if (key in draftLoc.operation) {
          nextOp[key] = clone(draftLoc.operation[key]);
        } else {
          delete nextOp[key];
        }
      }
    }

    const isMoved = draftLoc.pathKey !== baselineLoc.pathKey || draftId !== baselineId;
    if (isMoved) {
      // Remove from current location first, then restore into baseline location.
      if (draftLoc.isTrigger || draftLoc.isMcpTool) {
        delete draftLoc.container[draftId];
      } else {
        rewireDependentsOnDelete(draftLoc.container, draftId);
      }
      const targetContainer = ensureContainerInDraft(nextDraft, baselineWorkflow, baselineLoc.segments);
      if (!targetContainer) {
        return { workflow: draftWorkflow, changed: false };
      }
      if (!baselineLoc.isMcpTool) {
        nextOp.runAfter = resolveAcyclicRunAfter(baselineId, baselineLoc.operation?.runAfter, baselineLoc.container, targetContainer);
      }
      targetContainer[baselineId] = nextOp;
      if (!baselineLoc.isMcpTool) {
        rewireBaselineSuccessorsOnRestore(targetContainer, baselineLoc.container, baselineId);
      }
    } else {
      if (!baselineLoc.isMcpTool) {
        nextOp.runAfter = resolveAcyclicRunAfter(baselineId, baselineLoc.operation?.runAfter, baselineLoc.container, draftLoc.container);
      }
      draftLoc.container[baselineId] = nextOp;
    }

    restoreReferencedAssets(nextDraft, baselineWorkflow, nextOp);
    return { workflow: nextDraft, changed: true };
  }

  return { workflow: draftWorkflow, changed: false };
};

/**
 * Pure JSON patch that reverts only a modified action's `runAfter` map to baseline,
 * resolved to surviving non-cyclic siblings in the action's current container.
 */
export const patchWorkflowRevertRunAfter = (
  draftWorkflow: Workflow,
  baselineWorkflow: Workflow,
  nodeId: string,
  draftNodeIdOverride?: string
): RevertPatchResult => {
  const nextDraft = clone(draftWorkflow);
  const baselineId = removeIdTag(nodeId);
  const draftId = removeIdTag(draftNodeIdOverride ?? nodeId);

  const draftLoc = findNodeLocationInDefinition(nextDraft.definition, draftId);
  const baselineLoc = findNodeLocationInDefinition(baselineWorkflow.definition, baselineId);
  if (!draftLoc || !baselineLoc || draftLoc.isTrigger || baselineLoc.isTrigger || draftLoc.isMcpTool || baselineLoc.isMcpTool) {
    return { workflow: draftWorkflow, changed: false };
  }

  draftLoc.operation.runAfter = resolveAcyclicRunAfter(draftId, baselineLoc.operation?.runAfter, baselineLoc.container, draftLoc.container);
  return { workflow: nextDraft, changed: true };
};
