// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

const fs = require('fs');
const path = require('path');
const { watchLifecycleShutdownTrigger } = require('../codefulTaskRecorderExtension/lifecycleShutdownTrigger');

const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const identity = {
  platform: 'win32',
  kind: 'windows-filetime',
  startTimeTicks: config.startTimeTicks,
};
const nativeIdentity = {
  processes: [
    {
      pid: config.syntheticPid,
      startTimeTicks: config.startTimeTicks,
      identity,
    },
  ],
};
const append = (record) => fs.appendFileSync(config.recordsPath, `${JSON.stringify(record)}\n`);
const send = (status) => process.stdout.write(`${JSON.stringify({ hostId: config.hostId, status })}\n`);

append({
  kind: 'startup',
  extensionHostPid: config.syntheticPid,
  nativeIdentity,
  hostId: config.hostId,
});

let armed = false;
let watcher;
watcher = watchLifecycleShutdownTrigger({
  triggerPath: config.triggerPath,
  pollIntervalMs: 10,
  onCheck: ({ present }) => {
    if (!present && !armed) {
      armed = true;
      send('armed');
    }
  },
  shutdown: async () => {
    append({
      kind: 'shutdown',
      extensionHostPid: config.syntheticPid,
      nativeIdentity,
      hostId: config.hostId,
    });
    watcher.dispose();
    fs.writeFileSync(
      config.proofPath,
      JSON.stringify({
        hostId: config.hostId,
        triggerPath: path.resolve(config.triggerPath),
        deactivateCalled: true,
        terminalProofEmitted: true,
        watcherDisposed: true,
      })
    );
    send('deactivated');
    setImmediate(() => process.exit(0));
  },
});

setTimeout(() => {
  watcher.dispose();
  send('timeout');
  process.exit(2);
}, 10_000).unref();
