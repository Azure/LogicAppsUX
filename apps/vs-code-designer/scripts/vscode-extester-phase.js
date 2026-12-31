/* global console, process, require */
// Suite-owned ExTester worker: run-e2e.ts chooses the phase and files. This is
// not an alternate E2E entry point or a scenario-generation script.
const fs = require('node:fs');
const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const compilerIsolationEnvironment = {
  UseSharedCompilation: process.env.UseSharedCompilation ?? '',
  DOTNET_CLI_USE_MSBUILD_SERVER: process.env.DOTNET_CLI_USE_MSBUILD_SERVER ?? '',
  MSBUILDDISABLENODEREUSE: process.env.MSBUILDDISABLENODEREUSE ?? '',
};
const compilerIsolationVerified =
  compilerIsolationEnvironment.UseSharedCompilation === 'false' &&
  compilerIsolationEnvironment.DOTNET_CLI_USE_MSBUILD_SERVER === '0' &&
  compilerIsolationEnvironment.MSBUILDDISABLENODEREUSE === '1';
if (process.env.LA_E2E_COMPILER_ISOLATION_PROOF_ONLY === '1') {
  fs.writeFileSync(input.resultPath, JSON.stringify({ compilerIsolationEnvironment, compilerIsolationVerified }));
  process.exit(compilerIsolationVerified ? 0 : 1);
}
const { ExTester } = require('vscode-extension-tester');
const tester = new ExTester(input.storageFolder, undefined, input.extensionsDir);
Promise.resolve()
  .then(() => tester.runTests(input.files, input.options))
  .then(
    (code) => {
      fs.writeFileSync(
        input.resultPath,
        JSON.stringify({ functionalExitCode: code, compilerIsolationEnvironment, compilerIsolationVerified })
      );
      process.exitCode = code;
    },
    (error) => {
      console.error(error);
      fs.writeFileSync(
        input.resultPath,
        JSON.stringify({
          functionalExitCode: null,
          error: 'extester-phase-execution-failed',
          compilerIsolationEnvironment,
          compilerIsolationVerified,
        })
      );
      process.exitCode = 1;
    }
  );
