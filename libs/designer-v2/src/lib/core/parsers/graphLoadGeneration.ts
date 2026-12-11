let activeGraphLoadGeneration = 0;
let readyGraphLoadGeneration = 0;
let activePasteOperations = 0;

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

export const beginActivePasteOperation = (): void => {
  activePasteOperations += 1;
};

export const endActivePasteOperation = (): void => {
  activePasteOperations = Math.max(0, activePasteOperations - 1);
};

export const hasActivePasteOperations = (): boolean => activePasteOperations > 0;
