/* global console, module, process, require */
const fs = require('node:fs');
const path = require('node:path');

const suiteId = 'workspaceMultiRoot';
const expectedPhases = Object.freeze(['runtimeDependencyBootstrap:bootstrap', 'workspaceMultiRoot:create', 'workspaceMultiRoot:reopen']);
const expectedProfilePhases = Object.freeze({
  'runtimeDependencyBootstrap:bootstrap': 'workspace-multi-root-bootstrap',
  'workspaceMultiRoot:create': 'workspace-multi-root-create',
  'workspaceMultiRoot:reopen': 'workspace-multi-root',
});
const expectedProfileRoles = Object.freeze({
  'runtimeDependencyBootstrap:bootstrap': Object.freeze(['primary', 'verifier']),
  'workspaceMultiRoot:create': Object.freeze(['primary', 'verifier']),
  'workspaceMultiRoot:reopen': Object.freeze(['primary']),
});
const booleanFields = Object.freeze([
  'complete',
  'observationPassed',
  'evidenceVerified',
  'diagnosticsVerified',
  'cleanupVerified',
  'lifecycleFinalized',
]);
const identityPatterns = Object.freeze({
  source: /^[a-f0-9]{40}$/,
  run: /^[1-9][0-9]*$/,
  job: /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,
  platform: /^(?:linux|win32)$/,
});

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFile(file) {
  try {
    return fs.lstatSync(file).isFile();
  } catch {
    return false;
  }
}

function isDirectory(directory) {
  try {
    return fs.lstatSync(directory).isDirectory();
  } catch {
    return false;
  }
}

function parseJsonFile(file, label, validationErrors) {
  if (!isFile(file)) return undefined;
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isObject(value)) {
      validationErrors.push(`${label} must be one non-array object.`);
      return undefined;
    }
    return value;
  } catch {
    validationErrors.push(`${label} is malformed JSON.`);
    return undefined;
  }
}

function validIdentity(identity) {
  return (
    isObject(identity) &&
    Object.entries(identityPatterns).every(([key, pattern]) => typeof identity[key] === 'string' && pattern.test(identity[key]))
  );
}

function sameIdentity(left, right) {
  return ['source', 'run', 'job', 'platform'].every((key) => left?.[key] === right?.[key]);
}

function validBaseRecord(record) {
  return (
    isObject(record) &&
    typeof record.schemaVersion === 'number' &&
    Number.isInteger(record.schemaVersion) &&
    record.schemaVersion === 1 &&
    typeof record.suiteId === 'string' &&
    record.suiteId === suiteId &&
    typeof record.invocation === 'string' &&
    record.invocation.trim().length > 0 &&
    validIdentity(record.identity)
  );
}

function readPhaseStarts(file, invocation, expectedIdentity, validationErrors) {
  if (!isFile(file)) return [];
  const records = [];
  for (const line of fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((value) => value.trim())) {
    try {
      const record = JSON.parse(line);
      if (
        !validBaseRecord(record) ||
        typeof record.phaseId !== 'string' ||
        record.phaseId.length === 0 ||
        !invocation ||
        record.invocation !== invocation.invocation ||
        !sameIdentity(record.identity, invocation.identity) ||
        !sameIdentity(record.identity, expectedIdentity)
      ) {
        validationErrors.push('Multi-root phase-start marker is stale, malformed or bound to another invocation.');
      } else {
        records.push(record);
      }
    } catch {
      validationErrors.push('Multi-root phase-start journal is malformed.');
    }
  }
  const ids = records.map((record) => record.phaseId);
  const expectedPrefix = expectedPhases.slice(0, ids.length);
  if (ids.length < 1 || ids.length > expectedPhases.length || ids.some((phaseId, index) => phaseId !== expectedPrefix[index])) {
    validationErrors.push('Multi-root phase-start markers are missing, duplicated, unknown or out of order.');
  }
  return records;
}

function profileEvidence(root, validationErrors) {
  if (!isDirectory(root)) return [];
  const result = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile() && entry.name === 'profile-log-index.md') {
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
        const field = (label) => {
          const matches = lines.filter((line) => line.startsWith(`${label}: `));
          return matches.length === 1 ? matches[0].slice(label.length + 2).trim() : '';
        };
        const record = {
          path: path.relative(root, full),
          phase: field('Phase'),
          role: field('Role'),
          familyInvocation: field('Family invocation'),
          lifecycleInvocation: field('Lifecycle invocation'),
          identity: {
            source: field('Source SHA'),
            run: field('Run'),
            job: field('Job'),
            platform: field('Platform'),
          },
        };
        if (
          !record.phase ||
          !['primary', 'verifier'].includes(record.role) ||
          !record.familyInvocation ||
          !/^[a-f0-9-]{36}$/.test(record.lifecycleInvocation) ||
          !validIdentity(record.identity)
        ) {
          validationErrors.push('Producer-sanitized profile evidence has missing, ambiguous or malformed provenance.');
          continue;
        }
        result.push(record);
      }
    }
  }
  return result.sort((left, right) => left.path.localeCompare(right.path));
}

function validateDesignTimeEvidence(routeFile, observationsFile, invocation, expectedIdentity, expectedSourcePhase, validationErrors) {
  const initialErrorCount = validationErrors.length;
  const route = parseJsonFile(routeFile, 'Multi-root design-time route', validationErrors);
  if (
    !validBaseRecord(route) ||
    !invocation ||
    route.invocation !== invocation.invocation ||
    !sameIdentity(route.identity, invocation.identity) ||
    !sameIdentity(route.identity, expectedIdentity) ||
    route.sourcePhase !== expectedSourcePhase ||
    typeof route.lifecycleInvocation !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(route.lifecycleInvocation)
  ) {
    validationErrors.push('Multi-root design-time route is malformed, stale or bound to the wrong started phase.');
    return false;
  }
  if (!isFile(observationsFile)) {
    return false;
  }
  const lines = fs
    .readFileSync(observationsFile, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim());
  if (lines.length === 0) {
    validationErrors.push('Multi-root design-time observations are empty.');
    return false;
  }
  for (const line of lines) {
    try {
      const record = JSON.parse(line);
      if (
        !isObject(record) ||
        record.sourceSha !== expectedIdentity.source ||
        String(record.run) !== expectedIdentity.run ||
        record.nativeInvocation !== route.lifecycleInvocation ||
        record.producer !== 'native-design-time'
      ) {
        validationErrors.push('Multi-root design-time observation is malformed or bound to another lifecycle invocation.');
      }
    } catch {
      validationErrors.push('Multi-root design-time observation journal is malformed.');
    }
  }
  return validationErrors.length === initialErrorCount;
}

function copyLeaf(source, destination) {
  if (!isFile(source)) return false;
  fs.copyFileSync(source, destination);
  return true;
}

function safeRootNames(finalResult) {
  if (!Array.isArray(finalResult?.observation?.roots)) return [];
  return finalResult.observation.roots
    .filter((root) => typeof root === 'string')
    .map((root) => path.basename(root.replaceAll('\\', '/').replace(/\/+$/, '')))
    .filter(Boolean);
}

function stageMultiRootEvidence({ familyParent, destination, profileRoot, expectedIdentity }) {
  fs.mkdirSync(destination, { recursive: true });
  const validationErrors = [];
  const requiredErrors = [];
  const roots = isDirectory(familyParent)
    ? fs
        .readdirSync(familyParent, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('multi-root-'))
        .map((entry) => path.join(familyParent, entry.name))
    : [];
  if (roots.length !== 1) {
    requiredErrors.push('Exactly one current multi-root diagnostic invocation is required.');
  }
  const root = roots[0];
  const source = (name) => (root ? path.join(root, name) : '');
  const status = {
    schemaVersion: 1,
    suiteId,
    complete: false,
    finalResult: 'missing',
    phaseStartIds: [],
    files: {
      invocation: 'missing',
      phaseStarts: 'missing',
      bootstrap: 'not-started',
      create: 'not-reached',
      reopen: 'not-reached',
    },
    producerSanitizedProfileEvidence: [],
    producerSanitizedProfileEvidenceByPhase: {},
    producerSanitizedProfileEvidenceByPhaseRole: {},
    validationErrors,
    requiredErrors,
    notReachedCanSatisfyCompleteness: false,
  };

  const invocationFile = source('invocation-sanitized.json');
  const phaseFile = source('phase-starts.jsonl');
  const finalFile = source('final-result.json');
  for (const [file, name] of [
    [invocationFile, 'invocation-sanitized.json'],
    [phaseFile, 'phase-starts.jsonl'],
    [finalFile, 'final-result.json'],
  ]) {
    if (!isFile(file)) requiredErrors.push(`${name} is missing or not a regular file.`);
  }

  let invocation = parseJsonFile(invocationFile, 'Multi-root sanitized invocation', validationErrors);
  if (!validBaseRecord(invocation)) {
    if (invocation) validationErrors.push('Multi-root sanitized invocation is malformed or unbound.');
    invocation = undefined;
  } else if (!sameIdentity(invocation.identity, expectedIdentity)) {
    validationErrors.push('Multi-root sanitized invocation does not match the current pipeline source, run, job and lane.');
  }
  if (invocation) {
    status.files.invocation = 'available';
    fs.copyFileSync(invocationFile, path.join(destination, 'invocation.json'));
  }

  const phases = readPhaseStarts(phaseFile, invocation, expectedIdentity, validationErrors);
  status.phaseStartIds = phases.map((record) => record.phaseId);
  if (isFile(phaseFile)) {
    status.files.phaseStarts = 'available';
    fs.copyFileSync(phaseFile, path.join(destination, 'phase-starts.jsonl'));
  }
  const started = new Set(status.phaseStartIds);
  status.files.bootstrap = started.has(expectedPhases[0]) ? 'started' : 'not-started';
  status.files.create = started.has(expectedPhases[1]) ? 'started' : 'not-reached';
  status.files.reopen = started.has(expectedPhases[2]) ? 'started' : 'not-reached';

  const phaseEvidence = [
    { name: 'func-bootstrap.json', phase: 'bootstrap', started: started.has(expectedPhases[0]), type: 'file' },
    { name: 'wizard-handoff.json', phase: 'create', started: started.has(expectedPhases[1]), type: 'file' },
    { name: 'debug-events.jsonl', phase: 'reopen', started: started.has(expectedPhases[2]), type: 'file' },
    { name: 'code.log', phase: 'reopen', started: started.has(expectedPhases[2]), type: 'file' },
  ];
  for (const evidence of phaseEvidence) {
    const file = source(evidence.name);
    if (!evidence.started) {
      status.files[evidence.name] = `not-reached-${evidence.phase}`;
    } else if ((evidence.type === 'file' && isFile(file)) || (evidence.type === 'directory' && isDirectory(file))) {
      status.files[evidence.name] = 'available';
    } else if (fs.existsSync(file)) {
      status.files[evidence.name] = 'invalid-object-type-after-phase-start';
      requiredErrors.push(`${evidence.name} has an invalid object type.`);
    } else {
      status.files[evidence.name] = 'missing-after-phase-start';
      requiredErrors.push(`${evidence.name} is missing after its phase started.`);
    }
  }

  const profiles = started.has(expectedPhases[0]) ? profileEvidence(profileRoot, validationErrors) : [];
  for (const profile of profiles) {
    if (
      !invocation ||
      profile.familyInvocation !== invocation.invocation ||
      !sameIdentity(profile.identity, expectedIdentity) ||
      !Object.values(expectedProfilePhases).includes(profile.phase)
    ) {
      validationErrors.push('Producer-sanitized profile evidence is stale, foreign or bound to an unknown phase.');
    }
  }
  if (new Set(profiles.map((profile) => profile.lifecycleInvocation)).size !== profiles.length) {
    validationErrors.push('Producer-sanitized profile evidence reuses a lifecycle invocation.');
  }
  status.producerSanitizedProfileEvidence = profiles.map((profile) => profile.path);
  status.producerSanitizedProfileEvidenceByPhase = Object.fromEntries(
    Object.entries(expectedProfilePhases).map(([phaseId, profilePhase]) => [
      phaseId,
      profiles.filter((profile) => profile.phase === profilePhase).map((profile) => profile.path),
    ])
  );
  status.producerSanitizedProfileEvidenceByPhaseRole = Object.fromEntries(
    Object.entries(expectedProfilePhases).map(([phaseId, profilePhase]) => [
      phaseId,
      Object.fromEntries(
        expectedProfileRoles[phaseId].map((role) => [
          role,
          profiles.filter((profile) => profile.phase === profilePhase && profile.role === role).map((profile) => profile.path),
        ])
      ),
    ])
  );
  for (const phaseId of status.phaseStartIds) {
    const profilePhase = expectedProfilePhases[phaseId];
    const phaseProfiles = profiles.filter((profile) => profile.phase === profilePhase);
    const expectedRoles = expectedProfileRoles[phaseId] || [];
    for (const role of expectedRoles) {
      if (status.producerSanitizedProfileEvidenceByPhaseRole[phaseId][role].length !== 1) {
        requiredErrors.push(`Producer-sanitized ${role} profile evidence is missing or duplicated for started phase ${phaseId}.`);
      }
    }
    if (phaseProfiles.some((profile) => !expectedRoles.includes(profile.role))) {
      requiredErrors.push(`Producer-sanitized profile evidence has an unexpected role for started phase ${phaseId}.`);
    }
  }

  const designTimePhase = started.has(expectedPhases[2]) ? 'reopen' : started.has(expectedPhases[1]) ? 'create' : undefined;
  if (designTimePhase) {
    const routeFile = source('design-time-route.json');
    const observationsFile = source('design-time-observations.jsonl');
    if (!isFile(routeFile)) {
      status.files['design-time-route.json'] = fs.existsSync(routeFile)
        ? 'invalid-object-type-after-phase-start'
        : 'missing-after-phase-start';
      requiredErrors.push('design-time-route.json is missing or invalid after the create phase started.');
    } else {
      status.files['design-time-route.json'] = 'available';
    }
    if (!isFile(observationsFile)) {
      status.files['design-time-observations.jsonl'] = fs.existsSync(observationsFile)
        ? 'invalid-object-type-after-phase-start'
        : 'missing-after-phase-start';
      requiredErrors.push('design-time-observations.jsonl is missing or invalid after the create phase started.');
    } else {
      status.files['design-time-observations.jsonl'] = 'available';
    }
    if (
      isFile(routeFile) &&
      isFile(observationsFile) &&
      !validateDesignTimeEvidence(routeFile, observationsFile, invocation, expectedIdentity, designTimePhase, validationErrors)
    ) {
      requiredErrors.push('Multi-root design-time evidence validation failed.');
    }
  }

  for (const name of [
    'func-bootstrap.json',
    'debug-events.jsonl',
    'population-observations.jsonl',
    'design-time-route.json',
    'design-time-observations.jsonl',
  ]) {
    copyLeaf(source(name), path.join(destination, name));
  }

  let finalResult;
  if (isFile(finalFile)) {
    finalResult = parseJsonFile(finalFile, 'Multi-root final result', validationErrors);
    status.finalResult = finalResult ? 'available' : 'invalid-json-or-shape';
  } else if (fs.existsSync(finalFile)) {
    status.finalResult = 'invalid-object-type';
    validationErrors.push('Multi-root final result must be a regular file.');
  }
  const typedFlags = Object.fromEntries(
    booleanFields.map((field) => {
      if (typeof finalResult?.[field] !== 'boolean') {
        if (finalResult) validationErrors.push(`Multi-root final result boolean field must be a JSON boolean: ${field}.`);
        return [field, false];
      }
      return [field, finalResult[field]];
    })
  );
  if (finalResult) {
    if (
      !validBaseRecord(finalResult) ||
      !invocation ||
      finalResult.invocation !== invocation.invocation ||
      !sameIdentity(finalResult.identity, invocation.identity) ||
      !sameIdentity(finalResult.identity, expectedIdentity)
    ) {
      validationErrors.push('Multi-root final result provenance is missing, malformed or bound to another invocation.');
    }
    if (
      typedFlags.complete &&
      (status.phaseStartIds.length !== expectedPhases.length ||
        status.phaseStartIds.some((phaseId, index) => phaseId !== expectedPhases[index]))
    ) {
      validationErrors.push('Complete multi-root evidence requires the full ordered phase-start sequence.');
    }
    status.complete = typedFlags.complete && validationErrors.length === 0 && requiredErrors.length === 0;
    const projection = {
      schemaVersion: 1,
      suiteId,
      complete: status.complete,
      observationPassed: typedFlags.observationPassed,
      evidenceVerified: typedFlags.evidenceVerified,
      diagnosticsVerified: typedFlags.diagnosticsVerified,
      cleanupVerified: typedFlags.cleanupVerified,
      lifecycleFinalized: typedFlags.lifecycleFinalized,
      exitCode: finalResult.exitCode,
      signal: finalResult.signal,
      expectedPhaseIds: Array.isArray(finalResult.expectedPhaseIds) ? finalResult.expectedPhaseIds : [],
      observedPhaseIds: Array.isArray(finalResult.observedPhaseIds) ? finalResult.observedPhaseIds : [],
      observation: { roots: safeRootNames(finalResult) },
    };
    fs.writeFileSync(path.join(destination, 'final-result.json'), `${JSON.stringify(projection, null, 2)}\n`);
  }
  fs.writeFileSync(path.join(destination, 'diagnostic-status.json'), `${JSON.stringify(status, null, 2)}\n`);
  return { complete: status.complete, valid: validationErrors.length === 0 && requiredErrors.length === 0 };
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith('--') || value === undefined) throw new Error('Invalid arguments');
    values[key.slice(2)] = value;
  }
  const platform = values.platform === 'windows' ? 'win32' : values.platform;
  const expectedIdentity = {
    source: values['source-version'],
    run: values['build-id'],
    job: values['job-id'],
    platform,
  };
  if (
    values['suite-id'] !== suiteId ||
    !values['family-parent'] ||
    !values.destination ||
    !values['profile-root'] ||
    !validIdentity(expectedIdentity)
  ) {
    throw new Error('Invalid arguments');
  }
  return {
    familyParent: path.resolve(values['family-parent']),
    destination: path.resolve(values.destination),
    profileRoot: path.resolve(values['profile-root']),
    expectedIdentity,
  };
}

if (require.main === module) {
  try {
    const result = stageMultiRootEvidence(parseArguments(process.argv.slice(2)));
    console.log(`[workspace-multi-root-stage] validation=${result.valid ? 'passed' : 'failed'}`);
    process.exitCode = result.valid ? 0 : 1;
  } catch {
    console.error('[workspace-multi-root-stage] unexpected staging failure');
    process.exitCode = 2;
  }
}

module.exports = {
  stageMultiRootEvidence,
  parseArguments,
  _test: { validIdentity, validBaseRecord, readPhaseStarts },
};
