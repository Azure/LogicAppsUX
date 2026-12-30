// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

const fs = require('fs');

/**
 * Watches one owner-local shutdown trigger without consuming it. The trigger is
 * a broadcast: every recorder host admitted to the same lifecycle directory
 * must independently observe it and run its own memoized shutdown.
 */
function watchLifecycleShutdownTrigger({ triggerPath, shutdown, pollIntervalMs = 100, onCheck }) {
  if (typeof triggerPath !== 'string' || triggerPath.length === 0) {
    throw new Error('Lifecycle shutdown trigger path is required');
  }
  if (typeof shutdown !== 'function') {
    throw new Error('Lifecycle shutdown callback is required');
  }

  let interval;
  let disposed = false;
  let shutdownStarted = false;
  const check = () => {
    if (disposed || shutdownStarted) {
      return;
    }
    const present = fs.existsSync(triggerPath);
    onCheck?.({ present });
    if (!present) {
      return;
    }
    shutdownStarted = true;
    clearInterval(interval);
    Promise.resolve()
      .then(shutdown)
      .catch((error) => console.error('[lifecycle-recorder] actual shutdown failed', error));
  };
  interval = setInterval(check, pollIntervalMs);

  return {
    dispose() {
      disposed = true;
      clearInterval(interval);
    },
  };
}

module.exports = { watchLifecycleShutdownTrigger };
