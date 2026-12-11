let activeGraphLoadGeneration = 0;
let readyGraphLoadGeneration = 0;
const activePasteOperationsByGeneration = new Map<number, number>();

export const getActiveGraphLoadGeneration = (): number => activeGraphLoadGeneration;

export const advanceGraphLoadGeneration = (): number => {
  activeGraphLoadGeneration += 1;
  return activeGraphLoadGeneration;
};

export const invalidateGraphLoadGeneration = (): void => {
  activeGraphLoadGeneration += 1;
};

export const markGraphLoadGenerationReady = (generation: number): void => {
  readyGraphLoadGeneration = generation;
};

export const isGraphLoadGenerationReady = (): boolean =>
  activeGraphLoadGeneration === 0 || readyGraphLoadGeneration === activeGraphLoadGeneration;

export const beginActivePasteOperation = (generation = activeGraphLoadGeneration): void => {
  activePasteOperationsByGeneration.set(generation, (activePasteOperationsByGeneration.get(generation) ?? 0) + 1);
};

export const endActivePasteOperation = (generation = activeGraphLoadGeneration): void => {
  const next = (activePasteOperationsByGeneration.get(generation) ?? 0) - 1;
  if (next <= 0) {
    activePasteOperationsByGeneration.delete(generation);
  } else {
    activePasteOperationsByGeneration.set(generation, next);
  }
};

export const hasActivePasteOperations = (generation = activeGraphLoadGeneration): boolean =>
  (activePasteOperationsByGeneration.get(generation) ?? 0) > 0;
