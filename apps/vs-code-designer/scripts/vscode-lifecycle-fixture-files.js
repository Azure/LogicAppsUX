/* global module, require */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LIFECYCLE_OBSERVER_FIXTURE_FILES = Object.freeze([
  'vscode-lifecycle-observer.js',
  'vscode-lifecycle-identity.js',
  'e2e-cli-diagnostics.js',
  'vscode-lifecycle-installed-script.js',
  'prepare-e2e-extension-dependencies.js',
]);

function isOutsideRoot(root, candidate, pathApi = path) {
  const relative = pathApi.relative(pathApi.resolve(root), pathApi.resolve(candidate));
  return relative === '..' || relative.startsWith(`..${pathApi.sep}`) || pathApi.isAbsolute(relative);
}

function stageLifecycleObserverFiles({ sourceRoot, targetRoot, omitted = new Set() }) {
  const canonicalSourceRoot = fs.realpathSync(sourceRoot);
  fs.mkdirSync(targetRoot, { recursive: true });
  const canonicalTargetRoot = fs.realpathSync(targetRoot);
  const staged = [];
  for (const file of LIFECYCLE_OBSERVER_FIXTURE_FILES) {
    if (omitted.has(file)) continue;
    const source = fs.realpathSync(path.join(canonicalSourceRoot, file));
    const sourceRelative = path.relative(canonicalSourceRoot, source);
    assert.ok(
      sourceRelative && !sourceRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(sourceRelative),
      `Lifecycle fixture source escaped scripts root: ${file}`
    );
    const destination = path.join(canonicalTargetRoot, file);
    fs.copyFileSync(source, destination);
    const stat = fs.lstatSync(destination);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), `Staged lifecycle dependency must be a real file: ${file}`);
    const destinationRelative = path.relative(canonicalTargetRoot, fs.realpathSync(destination));
    assert.ok(
      destinationRelative && !destinationRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(destinationRelative),
      `Staged lifecycle dependency escaped target root: ${file}`
    );
    staged.push(destination);
  }
  return staged;
}

module.exports = {
  LIFECYCLE_OBSERVER_FIXTURE_FILES,
  isOutsideRoot,
  stageLifecycleObserverFiles,
};
