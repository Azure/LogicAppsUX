using System.Collections;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using DotLiquid;
using DotLiquid.FileSystems;
using DotLiquid.NamingConventions;
using Json.Schema;

namespace BizTalk.DataMapper.Core;

public sealed record LiquidTestMapRequest(
    string Template,
    string InputJson,
    string? SourceSchema = null,
    string? TargetSchema = null,
    string? SourceSchemaBaseUri = null,
    IReadOnlyDictionary<string, string>? SourceSchemaDocuments = null,
    string? TargetSchemaBaseUri = null,
    IReadOnlyDictionary<string, string>? TargetSchemaDocuments = null);

public sealed record LiquidTestMapResult(
    bool Success,
    string? OutputJson,
    string? Error,
    IReadOnlyList<string> Diagnostics)
{
    public static LiquidTestMapResult Failure(string error, IReadOnlyList<string>? diagnostics = null) =>
        new(false, null, error, diagnostics ?? new[] { error });
}

public sealed class LiquidTestMapService
{
    public const int MaxTemplateBytes = 1024 * 1024;
    public const int MaxInputBytes = 4 * 1024 * 1024;
    public const int MaxSchemaBytes = 2 * 1024 * 1024;
    public const int MaxSchemaDocuments = 64;
    public const int MaxTotalSchemaBytes = 16 * 1024 * 1024;
    public const int MaxOutputCharacters = 4 * 1024 * 1024;
    private const int MaxSchemaUriBytes = 4096;
    private const int MaxDiagnostics = 20;
    private const int MaxDiagnosticCharacters = 600;

    private const string Draft4Dialect = "http://json-schema.org/draft-04/schema";
    private const string Draft6Dialect = "http://json-schema.org/draft-06/schema#";

    private static readonly JsonDocumentOptions DocumentOptions = new() { MaxDepth = 256 };

    static LiquidTestMapService()
    {
        Template.NamingConvention = new CSharpNamingConvention();
        Template.FileSystem = new BlankFileSystem();
        Template.RegexTimeOut = TimeSpan.FromSeconds(2);
    }

    public static LiquidTestMapResult? CheckRequest(LiquidTestMapRequest request)
    {
        if (request.Template is null)
        {
            return LiquidTestMapResult.Failure("A Liquid template is required.");
        }
        if (request.InputJson is null)
        {
            return LiquidTestMapResult.Failure("Input JSON is required.");
        }
        foreach ((string name, string? value, int limit) in new[]
        {
            ("Liquid template", request.Template, MaxTemplateBytes),
            ("Input JSON", request.InputJson, MaxInputBytes),
            ("Source JSON schema", request.SourceSchema, MaxSchemaBytes),
            ("Target JSON schema", request.TargetSchema, MaxSchemaBytes)
        })
        {
            if (value is not null && Encoding.UTF8.GetByteCount(value) > limit)
            {
                return LiquidTestMapResult.Failure($"{name} exceeds the {limit}-byte limit.");
            }
        }
        return CheckSchemaRequest("Source", request.SourceSchema, request.SourceSchemaBaseUri, request.SourceSchemaDocuments)
            ?? CheckSchemaRequest("Target", request.TargetSchema, request.TargetSchemaBaseUri, request.TargetSchemaDocuments);
    }

    private static LiquidTestMapResult? CheckSchemaRequest(
        string name,
        string? schema,
        string? baseUri,
        IReadOnlyDictionary<string, string>? documents)
    {
        if (schema is null && (baseUri is not null || documents is not null))
        {
            return LiquidTestMapResult.Failure($"{name} schema documents require a main {name.ToLowerInvariant()} JSON schema.");
        }
        if (baseUri is not null && Encoding.UTF8.GetByteCount(baseUri) > MaxSchemaUriBytes)
        {
            return LiquidTestMapResult.Failure($"{name} schema base URI exceeds the {MaxSchemaUriBytes}-byte limit.");
        }
        if (documents is null)
        {
            return null;
        }
        if (documents.Count > 0 && string.IsNullOrEmpty(baseUri))
        {
            return LiquidTestMapResult.Failure($"{name} schema documents require a main document base URI.");
        }
        if (documents.Count + 1 > MaxSchemaDocuments)
        {
            return LiquidTestMapResult.Failure($"{name} schema exceeds the {MaxSchemaDocuments}-document limit.");
        }

        long totalBytes = schema is null ? 0 : Encoding.UTF8.GetByteCount(schema);
        foreach ((string uri, string content) in documents)
        {
            if (content is null)
            {
                return LiquidTestMapResult.Failure($"{name} schema document content must be a JSON string.");
            }
            int uriBytes = Encoding.UTF8.GetByteCount(uri);
            if (uriBytes > MaxSchemaUriBytes)
            {
                return LiquidTestMapResult.Failure($"A {name.ToLowerInvariant()} schema document URI exceeds the {MaxSchemaUriBytes}-byte limit.");
            }
            int contentBytes = Encoding.UTF8.GetByteCount(content);
            if (contentBytes > MaxSchemaBytes)
            {
                return LiquidTestMapResult.Failure($"A {name.ToLowerInvariant()} schema document exceeds the {MaxSchemaBytes}-byte limit.");
            }
            totalBytes += uriBytes + contentBytes;
            if (totalBytes > MaxTotalSchemaBytes)
            {
                return LiquidTestMapResult.Failure($"{name} schema documents exceed the {MaxTotalSchemaBytes}-byte total limit.");
            }
        }
        return null;
    }

    public LiquidTestMapResult TestMap(LiquidTestMapRequest request)
    {
        LiquidTestMapResult? limitFailure = CheckRequest(request);
        if (limitFailure is not null)
        {
            return limitFailure;
        }

        JsonDocument input;
        try
        {
            input = JsonDocument.Parse(request.InputJson, DocumentOptions);
        }
        catch (JsonException exception)
        {
            return LiquidTestMapResult.Failure(DescribeJsonError("Input JSON", request.InputJson, exception));
        }

        using (input)
        {
            LiquidTestMapResult? sourceFailure = ValidateSchema(
                request.SourceSchema, request.SourceSchemaBaseUri, request.SourceSchemaDocuments, input.RootElement, "Source", "Input");
            if (sourceFailure is not null)
            {
                return sourceFailure;
            }

            object? content;
            try
            {
                content = ConvertJson(input.RootElement, "$");
            }
            catch (InvalidDataException exception)
            {
                return LiquidTestMapResult.Failure(exception.Message);
            }

            Template template;
            try
            {
                template = Template.Parse(request.Template);
            }
            catch (Exception exception)
            {
                return LiquidTestMapResult.Failure(DescribeLiquidError("template parse", request.Template, exception));
            }

            string output;
            try
            {
                var variables = new Dictionary<string, object> { ["content"] = content! };
                var parameters = new RenderParameters(CultureInfo.InvariantCulture)
                {
                    LocalVariables = Hash.FromDictionary(variables),
                    ErrorsOutputMode = ErrorsOutputMode.Rethrow,
                    MaxIterations = 100_000,
                    Timeout = 5_000
                };
                using var writer = new LimitedWriter(MaxOutputCharacters);
                template.Render(writer, parameters);
                output = writer.ToString();
            }
            catch (Exception exception)
            {
                return LiquidTestMapResult.Failure(DescribeLiquidError("render", request.Template, exception));
            }

            JsonDocument rendered;
            try
            {
                rendered = JsonDocument.Parse(output, DocumentOptions);
            }
            catch (JsonException exception)
            {
                string stage = output == request.Template ? "Template and rendered output JSON" : "Rendered output JSON";
                return LiquidTestMapResult.Failure(DescribeJsonError(stage, output, exception));
            }

            using (rendered)
            {
                LiquidTestMapResult? targetFailure = ValidateSchema(
                    request.TargetSchema, request.TargetSchemaBaseUri, request.TargetSchemaDocuments, rendered.RootElement, "Target", "Output");
                return targetFailure ?? new LiquidTestMapResult(true, output, null, Array.Empty<string>());
            }
        }
    }

    private sealed record LoadedSchema(Uri BaseUri, JsonSchema Schema, JsonElement Root, string Text, bool IsDraft4);
    private sealed record SchemaReference(string Value, Uri BaseUri);
    private sealed record SchemaResource(Uri Owner, JsonElement Root, Uri Scope, SpecVersion Version);
    private sealed record SchemaContext(Uri Owner, Uri Scope, SpecVersion Version);

    private static LiquidTestMapResult? ValidateSchema(
        string? text,
        string? baseUri,
        IReadOnlyDictionary<string, string>? documents,
        JsonElement instance,
        string schemaName,
        string instanceName)
    {
        if (text is null)
        {
            return null;
        }

        try
        {
            Uri? mainUri = baseUri is null ? null : ReadDocumentUri(baseUri);
            LoadedSchema main = LoadSchema(text, $"{schemaName} JSON schema", mainUri, inheritsDraft4: false);
            var schemas = new Dictionary<Uri, LoadedSchema> { [main.BaseUri] = main };
            if (documents is not null)
            {
                foreach ((string documentUri, string content) in documents)
                {
                    Uri uri = ReadDocumentUri(documentUri);
                    if (schemas.TryGetValue(uri, out LoadedSchema? existing))
                    {
                        if (!string.Equals(existing.Text, content, StringComparison.Ordinal))
                        {
                            throw new InvalidDataException($"Conflicting preloaded JSON schema documents have the same URI '{LimitMessage(documentUri)}'.");
                        }
                        continue;
                    }
                    schemas.Add(uri, LoadSchema(
                        content, $"{schemaName} JSON schema document '{LimitMessage(documentUri)}'", uri, main.IsDraft4));
                }
            }

            var resources = new Dictionary<Uri, SchemaResource>();
            SpecVersion mainVersion = ReadSchemaVersion(main.Root, SpecVersion.Draft202012);
            foreach (LoadedSchema schema in schemas.Values)
            {
                AddSchemaResource(resources, schema.BaseUri, schema.BaseUri, schema.Root, mainVersion);
            }
            var references = new List<SchemaReference>();
            var contexts = new Dictionary<JsonElement, SchemaContext>();
            foreach (LoadedSchema schema in schemas.Values)
            {
                InspectSchema(schema.Root, schema.BaseUri, schema.BaseUri, mainVersion, resources, references, contexts);
            }
            InspectReferenceTargets(resources, references, contexts);
            foreach (SchemaReference reference in references)
            {
                CheckSchemaReference(reference, resources);
            }

            var options = new EvaluationOptions
            {
                OutputFormat = OutputFormat.Hierarchical,
                Culture = CultureInfo.InvariantCulture,
                EvaluateAs = mainVersion
            };
            options.SchemaRegistry.Fetch = uri => throw new InvalidDataException(
                $"Cannot resolve schema reference '{LimitMessage(uri.ToString())}' from the supplied local documents; network and file access are disabled.");
            foreach (LoadedSchema schema in schemas.Values)
            {
                schema.Schema.BaseUri = schema.BaseUri;
                options.SchemaRegistry.Register(schema.BaseUri, schema.Schema);
            }
            EvaluationResults evaluation = main.Schema.Evaluate(instance, options);
            if (evaluation.IsValid)
            {
                return null;
            }

            var diagnostics = new List<string>();
            CollectValidationErrors(evaluation, instanceName, diagnostics);
            string error = $"{instanceName} JSON does not match the {schemaName.ToLowerInvariant()} schema.";
            if (diagnostics.Count == 0)
            {
                diagnostics.Add(error);
            }
            return LiquidTestMapResult.Failure(error, diagnostics);
        }
        catch (Exception exception)
        {
            return LiquidTestMapResult.Failure($"{schemaName} JSON schema error: {LimitMessage(exception.Message)}");
        }
    }

    private static LoadedSchema LoadSchema(string text, string description, Uri? baseUri, bool inheritsDraft4)
    {
        try
        {
            using JsonDocument document = JsonDocument.Parse(text, DocumentOptions);
            JsonElement root = document.RootElement;
            if (root.ValueKind is not (JsonValueKind.Object or JsonValueKind.True or JsonValueKind.False))
            {
                throw new InvalidDataException($"{description} must be an object or boolean.");
            }

            // JsonSchema.Net has no draft-04 evaluator, so draft-04 documents are rewritten to equivalent draft-06 schemas.
            JsonNode? node = JsonNode.Parse(text, documentOptions: DocumentOptions);
            bool isDraft4 = IsDraft4Schema(node, inheritsDraft4);
            string schemaText = UpgradeDraft4Schema(node, inheritsDraft4) ? node!.ToJsonString() : text;
            using JsonDocument upgraded = JsonDocument.Parse(schemaText, DocumentOptions);
            JsonSchema schema = JsonSchema.FromText(schemaText, new JsonSerializerOptions { MaxDepth = 256 });
            return new LoadedSchema(baseUri ?? schema.BaseUri, schema, upgraded.RootElement.Clone(), text, isDraft4);
        }
        catch (JsonException exception)
        {
            throw new InvalidDataException(DescribeJsonError(description, text, exception), exception);
        }
    }

    private static readonly string[] SchemaMapKeywords =
        ["properties", "patternProperties", "definitions", "$defs", "dependentSchemas", "dependencies"];

    private static readonly string[] SchemaArrayKeywords = ["allOf", "anyOf", "oneOf", "prefixItems", "items"];

    private static readonly string[] SubschemaKeywords =
    [
        "items", "additionalItems", "additionalProperties", "unevaluatedItems", "unevaluatedProperties", "contains",
        "propertyNames", "not", "if", "then", "else", "contentSchema"
    ];

    private static bool IsDraft4Schema(JsonNode? schema, bool inherited)
    {
        if (schema is JsonObject obj && obj.TryGetPropertyValue("$schema", out JsonNode? value) &&
            value is JsonValue dialectValue && dialectValue.TryGetValue(out string? dialect))
        {
            return string.Equals(dialect.EndsWith('#') ? dialect[..^1] : dialect, Draft4Dialect, StringComparison.Ordinal);
        }
        return inherited;
    }

    private static bool UpgradeDraft4Schema(JsonNode? node, bool inheritsDraft4)
    {
        if (node is not JsonObject schema)
        {
            return false;
        }

        bool isDraft4 = IsDraft4Schema(schema, inheritsDraft4);
        bool changed = false;
        if (isDraft4)
        {
            if (schema.ContainsKey("$schema"))
            {
                schema["$schema"] = Draft6Dialect;
                changed = true;
            }
            if (schema["id"] is JsonValue id && id.TryGetValue(out string? _) && !schema.ContainsKey("$id"))
            {
                schema.Remove("id");
                schema["$id"] = id;
                changed = true;
            }
            changed |= UpgradeDraft4Bound(schema, "maximum", "exclusiveMaximum");
            changed |= UpgradeDraft4Bound(schema, "minimum", "exclusiveMinimum");
        }

        var children = new List<JsonNode?>();
        foreach (string keyword in SchemaMapKeywords)
        {
            if (schema[keyword] is JsonObject map)
            {
                children.AddRange(map.Select(entry => entry.Value));
            }
        }
        foreach (string keyword in SchemaArrayKeywords)
        {
            if (schema[keyword] is JsonArray array)
            {
                children.AddRange(array);
            }
        }
        foreach (string keyword in SubschemaKeywords)
        {
            if (schema[keyword] is JsonObject subschema)
            {
                children.Add(subschema);
            }
        }
        foreach (JsonNode? child in children)
        {
            changed |= UpgradeDraft4Schema(child, isDraft4);
        }
        return changed;
    }

    private static bool UpgradeDraft4Bound(JsonObject schema, string boundKeyword, string exclusiveKeyword)
    {
        if (schema[exclusiveKeyword] is not JsonValue exclusive || !exclusive.TryGetValue(out bool isExclusive))
        {
            return false;
        }
        schema.Remove(exclusiveKeyword);
        if (isExclusive && schema[boundKeyword] is JsonNode bound)
        {
            schema.Remove(boundKeyword);
            schema[exclusiveKeyword] = bound;
        }
        return true;
    }

    private static Uri ReadDocumentUri(string text)
    {
        if (!text.StartsWith("file:", StringComparison.OrdinalIgnoreCase) || text.Contains('#') || text.Contains('?') ||
            !Uri.TryCreate(text, UriKind.Absolute, out Uri? uri) || !uri.IsFile || !string.IsNullOrEmpty(uri.UserInfo) ||
            uri.AbsolutePath.EndsWith('/'))
        {
            throw new InvalidDataException("Schema document identifiers must be absolute file: URIs without a query or fragment.");
        }
        return uri;
    }

    private static SpecVersion ReadSchemaVersion(JsonElement schema, SpecVersion inherited)
    {
        if (schema.ValueKind != JsonValueKind.Object || !schema.TryGetProperty("$schema", out JsonElement value))
        {
            return inherited;
        }
        if (value.ValueKind != JsonValueKind.String)
        {
            throw new InvalidDataException("JSON Schema $schema must be a string.");
        }
        string dialect = value.GetString()!;
        string canonical = dialect.EndsWith('#') ? dialect[..^1] : dialect;
        return canonical switch
        {
            "http://json-schema.org/draft-06/schema" => SpecVersion.Draft6,
            "http://json-schema.org/draft-07/schema" => SpecVersion.Draft7,
            "https://json-schema.org/draft/2019-09/schema" => SpecVersion.Draft201909,
            "https://json-schema.org/draft/2020-12/schema" => SpecVersion.Draft202012,
            _ => throw new InvalidDataException(
                $"Unsupported JSON Schema dialect '{LimitMessage(dialect)}'. External meta-schemas are disabled; use draft 4, 6, 7, 2019-09, or 2020-12.")
        };
    }

    private static void AddSchemaResource(
        Dictionary<Uri, SchemaResource> resources, Uri uri, Uri owner, JsonElement root, SpecVersion version)
    {
        if (resources.TryGetValue(uri, out SchemaResource? existing))
        {
            if (existing.Owner != owner)
            {
                throw new InvalidDataException($"Conflicting preloaded JSON schemas declare the same identifier '{LimitMessage(uri.ToString())}'.");
            }
            return;
        }
        resources[uri] = new SchemaResource(owner, root, uri, version);
    }

    private static void InspectSchema(
        JsonElement schema,
        Uri scope,
        Uri owner,
        SpecVersion inheritedVersion,
        Dictionary<Uri, SchemaResource> resources,
        List<SchemaReference> references,
        Dictionary<JsonElement, SchemaContext> contexts)
    {
        if (schema.ValueKind != JsonValueKind.Object || contexts.ContainsKey(schema))
        {
            return;
        }
        SpecVersion version = ReadSchemaVersion(schema, inheritedVersion);
        bool ignoresId = version is SpecVersion.Draft6 or SpecVersion.Draft7 && schema.TryGetProperty("$ref", out _);
        if (!ignoresId && schema.TryGetProperty("$id", out JsonElement id))
        {
            if (id.ValueKind != JsonValueKind.String || !Uri.TryCreate(scope, id.GetString(), out Uri? scoped))
            {
                throw new InvalidDataException("JSON Schema $id must be a valid URI reference.");
            }
            scope = scoped;
            AddSchemaResource(resources, scope, owner, schema, version);
        }
        contexts[schema] = new SchemaContext(owner, scope, version);
        foreach (JsonProperty property in schema.EnumerateObject())
        {
            switch (property.Name)
            {
                case "$ref":
                case "$dynamicRef":
                case "$recursiveRef":
                    if (property.Value.ValueKind != JsonValueKind.String)
                    {
                        throw new InvalidDataException($"JSON Schema {property.Name} must be a string.");
                    }
                    references.Add(new SchemaReference(property.Value.GetString()!, scope));
                    break;
                case "properties":
                case "patternProperties":
                case "definitions":
                case "$defs":
                case "dependentSchemas":
                case "dependencies":
                    if (property.Value.ValueKind == JsonValueKind.Object)
                    {
                        foreach (JsonProperty entry in property.Value.EnumerateObject())
                        {
                            InspectSchema(entry.Value, scope, owner, version, resources, references, contexts);
                        }
                    }
                    break;
                case "allOf":
                case "anyOf":
                case "oneOf":
                case "prefixItems":
                    if (property.Value.ValueKind == JsonValueKind.Array)
                    {
                        foreach (JsonElement entry in property.Value.EnumerateArray())
                        {
                            InspectSchema(entry, scope, owner, version, resources, references, contexts);
                        }
                    }
                    break;
                case "items":
                    if (property.Value.ValueKind == JsonValueKind.Array)
                    {
                        foreach (JsonElement entry in property.Value.EnumerateArray())
                        {
                            InspectSchema(entry, scope, owner, version, resources, references, contexts);
                        }
                    }
                    else
                    {
                        InspectSchema(property.Value, scope, owner, version, resources, references, contexts);
                    }
                    break;
                case "additionalItems":
                case "additionalProperties":
                case "unevaluatedItems":
                case "unevaluatedProperties":
                case "contains":
                case "propertyNames":
                case "not":
                case "if":
                case "then":
                case "else":
                case "contentSchema":
                    InspectSchema(property.Value, scope, owner, version, resources, references, contexts);
                    break;
            }
        }
    }

    private static void InspectReferenceTargets(
        Dictionary<Uri, SchemaResource> resources,
        List<SchemaReference> references,
        Dictionary<JsonElement, SchemaContext> contexts)
    {
        for (int index = 0; index < references.Count; index++)
        {
            SchemaReference reference = references[index];
            CheckSchemaReference(reference, resources);
            Uri resolved = new(reference.BaseUri, reference.Value);
            string fragment = Uri.UnescapeDataString(resolved.Fragment);
            if (!fragment.StartsWith("#/", StringComparison.Ordinal) || !resources.TryGetValue(resolved, out SchemaResource? resource))
            {
                continue;
            }

            JsonElement target = resource.Root;
            var context = new SchemaContext(resource.Owner, resource.Scope, resource.Version);
            bool found = true;
            foreach (string part in fragment[2..].Split('/'))
            {
                if (contexts.TryGetValue(target, out SchemaContext? parentContext))
                {
                    context = parentContext;
                }
                string token = part.Replace("~1", "/").Replace("~0", "~");
                if (target.ValueKind == JsonValueKind.Object && target.TryGetProperty(token, out JsonElement property))
                {
                    target = property;
                }
                else if (target.ValueKind == JsonValueKind.Array &&
                    int.TryParse(token, NumberStyles.None, CultureInfo.InvariantCulture, out int item) &&
                    item >= 0 && item < target.GetArrayLength() && (token == "0" || !token.StartsWith('0')))
                {
                    target = target[item];
                }
                else
                {
                    found = false;
                    break;
                }
            }

            if (found)
            {
                InspectSchema(target, context.Scope, context.Owner, context.Version, resources, references, contexts);
            }
        }
    }

    private static void CheckSchemaReference(SchemaReference reference, Dictionary<Uri, SchemaResource> resources)
    {
        string value = reference.Value;
        string location = value.Split('#', 2)[0];
        if (location.Length > 0 &&
            (location.StartsWith('/') || location.StartsWith('\\') || location.Contains('\\') || location.Contains('?') ||
             location.Contains(':') || location.Contains("%2f", StringComparison.OrdinalIgnoreCase) ||
             location.Contains("%5c", StringComparison.OrdinalIgnoreCase) ||
             Uri.UnescapeDataString(location).Contains('\0')))
        {
            throw new InvalidDataException("External schema references must be relative local documents; network and file access are disabled.");
        }
        for (int i = 0; i < value.Length; i++)
        {
            if (value[i] == '%' && (i + 2 >= value.Length || !Uri.IsHexDigit(value[i + 1]) || !Uri.IsHexDigit(value[i + 2])))
            {
                throw new InvalidDataException($"Invalid percent encoding in JSON Schema reference '{LimitMessage(value)}'.");
            }
        }
        if (!Uri.TryCreate(reference.BaseUri, value, out Uri? resolved) || !resources.ContainsKey(resolved))
        {
            throw new InvalidDataException(
                $"External schema references must resolve to supplied local documents; '{LimitMessage(value)}' was not supplied. Network and file access are disabled.");
        }
    }

    private static void CollectValidationErrors(EvaluationResults result, string instanceName, List<string> diagnostics)
    {
        if (diagnostics.Count >= MaxDiagnostics)
        {
            return;
        }
        if (!result.IsValid && result.Errors is not null)
        {
            string location = result.InstanceLocation.ToString();
            if (location.Length == 0)
            {
                location = "/";
            }
            foreach ((string keyword, string message) in result.Errors)
            {
                diagnostics.Add($"{instanceName} JSON at {location} ({keyword}): {LimitMessage(message)}");
                if (diagnostics.Count >= MaxDiagnostics)
                {
                    return;
                }
            }
        }
        if (result.Details is not null)
        {
            foreach (EvaluationResults detail in result.Details)
            {
                CollectValidationErrors(detail, instanceName, diagnostics);
            }
        }
    }

    private static object? ConvertJson(JsonElement value, string path)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.Object:
                var dictionary = new Hashtable(StringComparer.Ordinal);
                foreach (JsonProperty property in value.EnumerateObject())
                {
                    dictionary[property.Name] = ConvertJson(property.Value, $"{path}.{property.Name}");
                }
                return dictionary;
            case JsonValueKind.Array:
                var items = new List<object?>();
                foreach (JsonElement item in value.EnumerateArray())
                {
                    items.Add(ConvertJson(item, $"{path}[{items.Count}]"));
                }
                return items;
            case JsonValueKind.String:
                return value.GetString();
            case JsonValueKind.True:
                return true;
            case JsonValueKind.False:
                return false;
            case JsonValueKind.Null:
                return null;
            case JsonValueKind.Number:
                if (value.TryGetInt32(out int integer))
                {
                    return integer;
                }
                if (value.TryGetInt64(out long longInteger))
                {
                    return longInteger;
                }
                string raw = value.GetRawText();
                if (value.TryGetDecimal(out decimal number) && SameNumber(raw, number.ToString("G29", CultureInfo.InvariantCulture)))
                {
                    return number;
                }
                if (value.TryGetDouble(out double floating) && double.IsFinite(floating) &&
                    SameNumber(raw, floating.ToString("R", CultureInfo.InvariantCulture)))
                {
                    return floating;
                }
                throw new InvalidDataException($"Input JSON number at {LimitMessage(path)} cannot be represented without losing precision.");
            default:
                throw new InvalidDataException($"Unsupported input JSON value at {LimitMessage(path)}.");
        }
    }

    private static bool SameNumber(string original, string converted)
    {
        return NormalizeNumber(original) is { } left && NormalizeNumber(converted) is { } right && left == right;
    }

    private static string? NormalizeNumber(string value)
    {
        int exponentIndex = value.IndexOfAny(new[] { 'e', 'E' });
        string mantissa = exponentIndex < 0 ? value : value[..exponentIndex];
        if (exponentIndex >= 0 && !long.TryParse(value[(exponentIndex + 1)..], NumberStyles.Integer, CultureInfo.InvariantCulture, out _))
        {
            return null;
        }
        long exponent = exponentIndex < 0 ? 0 : long.Parse(value[(exponentIndex + 1)..], CultureInfo.InvariantCulture);
        bool negative = mantissa.StartsWith('-');
        if (negative)
        {
            mantissa = mantissa[1..];
        }
        int point = mantissa.IndexOf('.');
        int fractionalDigits = point < 0 ? 0 : mantissa.Length - point - 1;
        string digits = mantissa.Replace(".", "").TrimStart('0');
        if (digits.Length == 0)
        {
            return "0";
        }
        int significantLength = digits.TrimEnd('0').Length;
        try
        {
            exponent = checked(exponent - fractionalDigits + digits.Length - significantLength);
        }
        catch (OverflowException)
        {
            return null;
        }
        return $"{(negative ? "-" : "")}{digits[..significantLength]}e{exponent}";
    }

    private static string DescribeJsonError(string stage, string text, JsonException exception)
    {
        long line = (exception.LineNumber ?? 0) + 1;
        int lineStart = 0;
        for (long current = 1; current < line && lineStart < text.Length; current++)
        {
            int newline = text.IndexOf('\n', lineStart);
            lineStart = newline < 0 ? text.Length : newline + 1;
        }
        long bytePosition = exception.BytePositionInLine ?? 0;
        long bytes = 0;
        int position = lineStart;
        while (position < text.Length && text[position] != '\n')
        {
            int width = position + 1 < text.Length && char.IsSurrogatePair(text[position], text[position + 1]) ? 2 : 1;
            int byteWidth = Encoding.UTF8.GetByteCount(text.AsSpan(position, width));
            if (bytes + byteWidth > bytePosition)
            {
                break;
            }
            bytes += byteWidth;
            position += width;
        }
        int column = position - lineStart + 1;
        string message = exception.Message;
        int rawPosition = message.LastIndexOf(" LineNumber:", StringComparison.Ordinal);
        if (rawPosition >= 0)
        {
            message = message[..rawPosition];
        }
        return $"{stage} is invalid at line {line}, column {column}: {LimitMessage(message)}";
    }

    private static string DescribeLiquidError(string stage, string template, Exception exception)
    {
        string message = LimitMessage(exception.Message);
        int position = FindErrorTag(template, exception.Message);
        if (position < 0)
        {
            return $"Liquid {stage} error: {message}";
        }
        int line = 1;
        int column = 1;
        for (int i = 0; i < position; i++)
        {
            if (template[i] == '\r')
            {
                if (i + 1 < position && template[i + 1] == '\n')
                {
                    i++;
                }
                line++;
                column = 1;
            }
            else if (template[i] == '\n')
            {
                line++;
                column = 1;
            }
            else
            {
                column++;
            }
        }
        return $"Liquid {stage} error at template line {line}, column {column}: {message}";
    }

    private static int FindErrorTag(string template, string message)
    {
        const string unknownTag = "Unknown tag '";
        int nameStart = message.IndexOf(unknownTag, StringComparison.Ordinal);
        if (nameStart >= 0)
        {
            nameStart += unknownTag.Length;
            int nameEnd = message.IndexOf('\'', nameStart);
            if (nameEnd > nameStart)
            {
                string name = message[nameStart..nameEnd];
                int found = -1;
                for (int start = 0; ;)
                {
                    int tag = template.IndexOf("{%", start, StringComparison.Ordinal);
                    if (tag < 0)
                    {
                        break;
                    }
                    int cursor = tag + 2;
                    if (cursor < template.Length && template[cursor] == '-')
                    {
                        cursor++;
                    }
                    while (cursor < template.Length && char.IsWhiteSpace(template[cursor]))
                    {
                        cursor++;
                    }
                    int end = cursor;
                    while (end < template.Length && (char.IsLetterOrDigit(template[end]) || template[end] == '_'))
                    {
                        end++;
                    }
                    if (template.AsSpan(cursor, end - cursor).SequenceEqual(name.AsSpan()))
                    {
                        if (found >= 0)
                        {
                            return -1;
                        }
                        found = tag;
                    }
                    start = tag + 2;
                }
                if (found >= 0)
                {
                    return found;
                }
            }
        }

        int variable = template.IndexOf("{{", StringComparison.Ordinal);
        int block = template.IndexOf("{%", StringComparison.Ordinal);
        int first = variable < 0 ? block : block < 0 ? variable : Math.Min(variable, block);
        if (first < 0 || template.IndexOf("{{", first + 2, StringComparison.Ordinal) >= 0 ||
            template.IndexOf("{%", first + 2, StringComparison.Ordinal) >= 0)
        {
            return -1;
        }
        return first;
    }

    private static string LimitMessage(string message) => message.Length <= MaxDiagnosticCharacters
        ? message
        : message[..MaxDiagnosticCharacters] + "…";

    private sealed class LimitedWriter : TextWriter
    {
        private readonly StringBuilder _output = new();
        private readonly int _limit;

        public LimitedWriter(int limit) => _limit = limit;
        public override Encoding Encoding => Encoding.UTF8;

        public override void Write(char value)
        {
            EnsureCapacity(1);
            _output.Append(value);
        }

        public override void Write(string? value)
        {
            if (value is not null)
            {
                EnsureCapacity(value.Length);
                _output.Append(value);
            }
        }

        public override void Write(char[] buffer, int index, int count)
        {
            EnsureCapacity(count);
            _output.Append(buffer, index, count);
        }

        public override void Write(ReadOnlySpan<char> buffer)
        {
            EnsureCapacity(buffer.Length);
            _output.Append(buffer);
        }

        public override string ToString() => _output.ToString();

        private void EnsureCapacity(int additional)
        {
            if (additional > _limit - _output.Length)
            {
                throw new InvalidDataException($"Rendered output exceeds the {_limit}-character limit.");
            }
        }
    }
}
