# Liquid Test Map worker

`CompilerWorkerClient.liquidTestMap(request)` accepts raw strings:

```ts
interface WorkerLiquidTestMapRequest {
  template: string;
  inputJson: string;
  sourceSchema?: string;
  targetSchema?: string;
  sourceSchemaBaseUri?: string;
  sourceSchemaDocuments?: Record<string, string>;
  targetSchemaBaseUri?: string;
  targetSchemaDocuments?: Record<string, string>;
}

interface WorkerLiquidTestMapResult {
  success: boolean;
  outputJson?: string;
  error?: string;
  diagnostics: string[];
}
```

The client returns a failed result for invalid input, schema, template, or
output. Transport and process failures can reject the promise. The underlying
JSONL operation is `liquidTestMap`, using the same request ID and response
envelope as the other worker operations. `testMap` remains the XSLT operation.

The worker exposes parsed JSON as `content`, preserving case-sensitive object
keys (including distinct `foo` and `Foo`), and uses DotLiquid **2.0.361**,
`CSharpNamingConvention`, invariant-culture rendering, and built-in filters
and tags. It does not register `Json`, `JsonEscape`, or other custom filters,
and disables Liquid includes. Constructs added only on newer DotLiquid master
are not available. Templates must escape JSON strings themselves.

Optional schemas are JSON text, not file paths. JSON Schema draft 4, draft 6,
draft 7, 2019-09, and 2020-12 are supported. Draft 4 schemas are rewritten to
equivalent draft 6 schemas before validation (`id` becomes `$id`, and boolean
`exclusiveMaximum`/`exclusiveMinimum` become numeric bounds) because the
validator has no draft 4 mode. For each schema, the optional base URI is the
absolute `file:` URI of the main document; the corresponding documents map
contains absolute `file:` URI keys and raw schema JSON values. The main schema
is implicitly registered at its base URI. Relative references and fragments
resolve only to this supplied set; the worker never reads files or accesses the
network. The caller must enforce workspace and symlink containment before
reading documents. Absolute references, URL queries, missing documents, and
unsupported dialects fail explicitly. Schema `$id` values are honored as
logical identifiers, but references must still resolve to supplied documents.
Schema diagnostics identify the instance JSON pointer when available. JSON
parse diagnostics include rendered line and column; Liquid template positions
are included only when determinable.

Input JSON and schemas have a maximum nesting depth of 256. The UTF-8 limits
are 1 MiB for templates, 4 MiB for input, and 2 MiB per schema document. Each
side allows at most 64 documents and 16 MiB total, including document URI
bytes; each URI is limited to 4 KiB. Rendered output is limited to 4,194,304
UTF-16 characters. Numbers that cannot round-trip
without losing precision are rejected. Rendering also has iteration and regex
limits. Each request runs in a separate process with a 15-second hard deadline,
so a timeout or crash cannot corrupt the long-lived worker's protocol. The
child has a separate 16-second watchdog if its parent disappears. Payloads are
not written to logs.

From `libs\data-mapper-v3`, run the focused .NET tests with:

```powershell
dotnet test .\tools\compiler-worker\BizTalk.DataMapper.Core.Tests\BizTalk.DataMapper.Core.Tests.csproj --filter 'FullyQualifiedName~LiquidTestMapServiceTests|FullyQualifiedName~LiquidWorkerProtocolTests'
```
