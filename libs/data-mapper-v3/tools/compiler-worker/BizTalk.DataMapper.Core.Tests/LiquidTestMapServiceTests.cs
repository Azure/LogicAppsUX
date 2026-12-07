using System.Text.Json;
using BizTalk.DataMapper.Core;
using Xunit;

namespace BizTalk.DataMapper.Core.Tests;

public sealed class LiquidTestMapServiceTests
{
    private readonly LiquidTestMapService _service = new();

    [Fact]
    public void RendersNestedObjectsArraysNumbersAndBooleans()
    {
        const string input = """
            {"order/id":"P42","customer":{"name":"Ada","active":false},
             "items":[{"sku":"A","price":2.5},{"sku":"B","price":3}]}
            """;
        const string template = """
            {"id":"{{ content['order/id'] }}","name":"{{ content.customer.name }}",
             "active":{{ content.customer.active }},"prices":[{% for item in content.items %}
             {{ item.price }}{% unless forloop.last %},{% endunless %}{% endfor %}]}
            """;

        LiquidTestMapResult result = _service.TestMap(new(template, input));

        Assert.True(result.Success, result.Error);
        using JsonDocument output = JsonDocument.Parse(result.OutputJson!);
        Assert.Equal("P42", output.RootElement.GetProperty("id").GetString());
        Assert.Equal("Ada", output.RootElement.GetProperty("name").GetString());
        Assert.False(output.RootElement.GetProperty("active").GetBoolean());
        Assert.Equal(new[] { 2.5m, 3m }, output.RootElement.GetProperty("prices").EnumerateArray().Select(x => x.GetDecimal()));
        Assert.Empty(result.Diagnostics);
    }

    [Fact]
    public void SupportsNestedBracketAccessAndHasKeyForJsonObjects()
    {
        const string input = """{"parent":{"display/name":"Ada"},"items":[{"id":1}]}""";
        const string template = """
            {"root":{% if content hasKey 'parent' %}true{% else %}false{% endif %},
             "nested":{% if content.parent hasKey 'display/name' %}true{% else %}false{% endif %},
             "value":"{{ content['parent']['display/name'] }}","id":{{ content.items[0].id }}}
            """;

        LiquidTestMapResult result = _service.TestMap(new(template, input));

        Assert.True(result.Success, result.Error);
        using JsonDocument output = JsonDocument.Parse(result.OutputJson!);
        Assert.True(output.RootElement.GetProperty("root").GetBoolean());
        Assert.True(output.RootElement.GetProperty("nested").GetBoolean());
        Assert.Equal("Ada", output.RootElement.GetProperty("value").GetString());
        Assert.Equal(1, output.RootElement.GetProperty("id").GetInt32());
    }

    [Fact]
    public void PreservesDistinctCaseSensitiveObjectKeys()
    {
        const string input = """{"foo":1,"Foo":2,"nested":{"x":"lower","X":"upper"}}""";
        const string template = """
            {"foo":{{ content.foo }},"Foo":{{ content.Foo }},
             "lower":"{{ content.nested.x }}","upper":"{{ content.nested.X }}"}
            """;

        LiquidTestMapResult result = _service.TestMap(new(template, input));

        Assert.True(result.Success, result.Error);
        using JsonDocument output = JsonDocument.Parse(result.OutputJson!);
        Assert.Equal(1, output.RootElement.GetProperty("foo").GetInt32());
        Assert.Equal(2, output.RootElement.GetProperty("Foo").GetInt32());
        Assert.Equal("lower", output.RootElement.GetProperty("lower").GetString());
        Assert.Equal("upper", output.RootElement.GetProperty("upper").GetString());
    }

    [Theory]
    [InlineData("true", "true")]
    [InlineData("false", "false")]
    [InlineData("-42", "-42")]
    [InlineData("12345678901234567890", "12345678901234567890")]
    [InlineData("1e-100", "1E-100")]
    public void RendersPrimitiveRootsWithoutConvertingThemToStrings(string input, string expected)
    {
        LiquidTestMapResult result = _service.TestMap(new("{{ content }}", input));

        Assert.True(result.Success, result.Error);
        Assert.Equal(expected, result.OutputJson);
        using JsonDocument output = JsonDocument.Parse(result.OutputJson!);
        Assert.NotEqual(JsonValueKind.String, output.RootElement.ValueKind);
    }

    [Fact]
    public void RendersRootArraysAndNullValues()
    {
        const string template = """
            [{% for item in content %}{% if item == nil %}null{% else %}{{ item }}{% endif %}{% unless forloop.last %},{% endunless %}{% endfor %}]
            """;

        LiquidTestMapResult result = _service.TestMap(new(template, "[1,null,false,2]"));

        Assert.True(result.Success, result.Error);
        using JsonDocument output = JsonDocument.Parse(result.OutputJson!);
        Assert.Equal(JsonValueKind.Null, output.RootElement[1].ValueKind);
        Assert.False(output.RootElement[2].GetBoolean());
        Assert.Equal(2, output.RootElement[3].GetInt32());
    }

    [Fact]
    public void EscapesQuotesBackslashesControlsAndUnicodeUsingBuiltInReplace()
    {
        const string template = """
            {"value":"{{ content.value | Replace: '\\', '\\' | Replace: '"', '\"' | Replace: '\n', '\n' | Replace: '\t', '\t' }}"}
            """;
        const string value = "A\"B\\C\nD\t\u96ea";

        LiquidTestMapResult result = _service.TestMap(new(template, JsonSerializer.Serialize(new { value })));

        Assert.True(result.Success, result.Error);
        using JsonDocument output = JsonDocument.Parse(result.OutputJson!);
        Assert.Equal(value, output.RootElement.GetProperty("value").GetString());
    }

    // Adapted from DotLiquid's StandardFilterTests; these constructs exist in 2.0.361.
    [Theory]
    [InlineData("{{ 1 | Plus: 1 }}", "2")]
    [InlineData("{{ 2 | Plus: 3.5 }}", "5.5")]
    [InlineData("{{ 3.5 | Minus: 2 }}", "1.5")]
    [InlineData("\"{{ 'Testing' | Upcase }}\"", "\"TESTING\"")]
    [InlineData("\"{{ 'Testing' | Downcase }}\"", "\"testing\"")]
    public void RendersUpstreamDotLiquid20FilterExamples(string template, string expected)
    {
        LiquidTestMapResult result = _service.TestMap(new(template, "{}"));

        Assert.True(result.Success, result.Error);
        Assert.Equal(expected, result.OutputJson);
    }

    [Fact]
    public void UsesDotLiquid20RegexReplaceRatherThanNewerLiteralReplace()
    {
        const string template = """
            "{{ content | Replace: '[Aa]', 'b' }}"
            """;

        LiquidTestMapResult result = _service.TestMap(new(template, "\"a A A a\""));

        Assert.True(result.Success, result.Error);
        Assert.Equal("\"b b b b\"", result.OutputJson);
    }

    [Fact]
    public void JoinsAnArrayUsingUpstreamFilterBehavior()
    {
        const string template = """
            "{{ content | Join: ' - ' }}"
            """;

        LiquidTestMapResult result = _service.TestMap(new(template, "[1,2,3,4]"));

        Assert.True(result.Success, result.Error);
        Assert.Equal("\"1 - 2 - 3 - 4\"", result.OutputJson);
    }

    [Fact]
    public void ReportsMalformedInputWithLineAndColumn()
    {
        LiquidTestMapResult result = _service.TestMap(new("{}", "{\n\"bad\": }"));

        Assert.False(result.Success);
        Assert.Contains("Input JSON", result.Error);
        Assert.Contains("line 2, column", result.Error);
        Assert.Null(result.OutputJson);
    }

    [Fact]
    public void ReportsCharacterColumnsAfterUnicode()
    {
        LiquidTestMapResult result = _service.TestMap(new("{}", "{\"\u96ea\":}"));

        Assert.False(result.Success);
        Assert.Contains("line 1, column 6", result.Error);
    }

    [Fact]
    public void RejectsJsonExceedingTheDepthLimit()
    {
        string input = new string('[', 257) + "0" + new string(']', 257);

        LiquidTestMapResult result = _service.TestMap(new("true", input));

        Assert.False(result.Success);
        Assert.Contains("depth", result.Error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ReportsMalformedRenderedJsonInsteadOfReturningSuccess()
    {
        LiquidTestMapResult result = _service.TestMap(new("{\n\"bad\": }", "{}"));

        Assert.False(result.Success);
        Assert.Contains("Template and rendered output JSON", result.Error);
        Assert.Contains("line 2, column", result.Error);
        Assert.Null(result.OutputJson);
    }

    [Fact]
    public void ReportsRenderedJsonPositionWhenAnUnescapedValueBreaksOutput()
    {
        LiquidTestMapResult result = _service.TestMap(new("{\"x\":\"{{ content }}\"}", "\"bad\\\"value\""));

        Assert.False(result.Success);
        Assert.Contains("Rendered output JSON", result.Error);
        Assert.Contains("line 1, column", result.Error);
    }

    [Fact]
    public void ReportsLiquidSyntaxAndFilterErrors()
    {
        LiquidTestMapResult syntax = _service.TestMap(new("\n  {% missing_tag %}", "{}"));
        LiquidTestMapResult filter = _service.TestMap(new("\n{{ content | Replace: '[', 'x' }}", "\"a\""));

        Assert.False(syntax.Success);
        Assert.Contains("parse error", syntax.Error);
        Assert.Contains("missing_tag", syntax.Error);
        Assert.Contains("template line 2, column 3", syntax.Error);
        Assert.False(filter.Success);
        Assert.Contains("render error", filter.Error);
        Assert.Contains("pattern", filter.Error, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("template line 2, column 1", filter.Error);
    }

    [Fact]
    public void ReportsPrecisionLossRatherThanSilentlyChangingAnInputNumber()
    {
        LiquidTestMapResult result = _service.TestMap(new("{{ content }}", "0.10000000000000000000000000001"));

        Assert.False(result.Success);
        Assert.Contains("precision", result.Error);
    }

    [Fact]
    public void ValidatesBothSchemasAndResolvesRecursiveLocalReferences()
    {
        const string source = """
            {"$schema":"https://json-schema.org/draft/2020-12/schema",
             "$defs":{"node":{"type":"object","required":["value"],"properties":{
               "value":{"type":"integer"},"child":{"$ref":"#/$defs/node"}}}},
             "$ref":"#/$defs/node"}
            """;
        const string target = """
            {"type":"object","required":["answer"],"properties":{"answer":{"type":"integer","minimum":1}}}
            """;
        const string template = """{"answer":{{ content.child.value }}}""";

        LiquidTestMapResult valid = _service.TestMap(new(template, """{"value":1,"child":{"value":2}}""", source, target));
        LiquidTestMapResult invalidSource = _service.TestMap(new(template, """{"value":1,"child":{"value":"bad"}}""", source, target));
        LiquidTestMapResult invalidTarget = _service.TestMap(new(template, """{"value":1,"child":{"value":0}}""", source, target));

        Assert.True(valid.Success, valid.Error);
        Assert.False(invalidSource.Success);
        Assert.Contains("source schema", invalidSource.Error);
        Assert.Contains(invalidSource.Diagnostics, message => message.Contains("/child/value"));
        Assert.False(invalidTarget.Success);
        Assert.Contains("target schema", invalidTarget.Error);
        Assert.Contains(invalidTarget.Diagnostics, message => message.Contains("/answer"));
    }

    [Fact]
    public void ValidatesPreloadedTransitiveReferencesAndRootSelfReferencesOnBothSides()
    {
        const string sourceUri = "file:///C:/project%20with%20space/Schemas/source.schema.json";
        const string targetUri = "file:///C:/project%20with%20space/Schemas/target.schema.json";
        const string source = """
            {"$defs":{"Code":{"type":"string"}},"type":"object","required":["customer"],
             "properties":{"customer":{"$ref":"shared/customer.schema.json#/$defs/Customer"}}}
            """;
        const string customer = """
            {"$defs":{"Customer":{"type":"object","required":["id","code"],"properties":{
              "id":{"$ref":"types.schema.json#/$defs/Id"},"code":{"$ref":"../source.schema.json#/$defs/Code"}}}}}
            """;
        const string target = """
            {"type":"object","required":["result"],"properties":{"result":{"$ref":"out/shape.schema.json#/$defs/Result"}}}
            """;
        var sourceDocuments = new Dictionary<string, string>
        {
            ["file:///C:/project%20with%20space/Schemas/shared/customer.schema.json"] = customer,
            ["file:///C:/project%20with%20space/Schemas/shared/types.schema.json"] = """{"$defs":{"Id":{"type":"integer","minimum":1}}}"""
        };
        var targetDocuments = new Dictionary<string, string>
        {
            ["file:///C:/project%20with%20space/Schemas/out/shape.schema.json"] = """{"$defs":{"Result":{"type":"integer","maximum":5}}}"""
        };
        LiquidTestMapRequest Request(string input) => new(
            """{"result":{{ content.customer.id }}}""", input, source, target,
            sourceUri, sourceDocuments, targetUri, targetDocuments);

        LiquidTestMapResult valid = _service.TestMap(Request("""{"customer":{"id":2,"code":"yes"}}"""));
        LiquidTestMapResult invalidSource = _service.TestMap(Request("""{"customer":{"id":"bad","code":"yes"}}"""));
        LiquidTestMapResult invalidTarget = _service.TestMap(Request("""{"customer":{"id":6,"code":"yes"}}"""));

        Assert.True(valid.Success, valid.Error);
        Assert.False(invalidSource.Success);
        Assert.Contains(invalidSource.Diagnostics, message => message.Contains("/customer/id"));
        Assert.False(invalidTarget.Success);
        Assert.Contains(invalidTarget.Diagnostics, message => message.Contains("/result"));
    }

    [Fact]
    public void HonorsPreloadedDocumentIdentifiersWithoutUsingNetwork()
    {
        const string main = """{"$id":"https://schemas.example.test/root.json","$ref":"child.json#/$defs/Value"}""";
        var documents = new Dictionary<string, string>
        {
            ["file:///C:/Schemas/child.json"] = """{"$id":"https://schemas.example.test/child.json","$defs":{"Value":{"type":"integer"}}}"""
        };
        LiquidTestMapRequest Request(string input) => new(
            "{{ content }}", input, main, SourceSchemaBaseUri: "file:///C:/Schemas/root.json", SourceSchemaDocuments: documents);

        LiquidTestMapResult valid = _service.TestMap(Request("5"));
        LiquidTestMapResult invalid = _service.TestMap(Request("false"));

        Assert.True(valid.Success, valid.Error);
        Assert.False(invalid.Success);
        Assert.Contains("source schema", invalid.Error);
    }

    [Fact]
    public void MissingOrUnsafeReferencesNeverFallBackToFilesOrTheOtherSchemaSet()
    {
        const string main = """{"$ref":"child.json"}""";
        const string baseUri = "file:///C:/Schemas/root.json";
        var targetDocuments = new Dictionary<string, string> { ["file:///C:/Schemas/child.json"] = "true" };
        LiquidTestMapResult missing = _service.TestMap(new(
            "true", "{}", main, "true", baseUri, new Dictionary<string, string>(), baseUri, targetDocuments));
        LiquidTestMapResult remote = _service.TestMap(new(
            "true", "{}", """{"$ref":"https://example.test/child.json"}""", SourceSchemaBaseUri: baseUri, SourceSchemaDocuments: targetDocuments));
        LiquidTestMapResult absoluteFile = _service.TestMap(new(
            "true", "{}", """{"$ref":"file:///C:/Schemas/child.json"}""", SourceSchemaBaseUri: baseUri, SourceSchemaDocuments: targetDocuments));

        Assert.False(missing.Success);
        Assert.Contains("not supplied", missing.Error);
        Assert.False(remote.Success);
        Assert.Contains("relative local", remote.Error);
        Assert.False(absoluteFile.Success);
        Assert.Contains("relative local", absoluteFile.Error);
    }

    [Fact]
    public void UnannotatedPreloadedDocumentsInheritTheMainDialect()
    {
        const string main = """{"$schema":"http://json-schema.org/draft-07/schema#","$ref":"array.schema.json"}""";
        var documents = new Dictionary<string, string>
        {
            ["file:///C:/Schemas/array.schema.json"] = """{"type":"array","items":[{"type":"integer"}],"additionalItems":false}"""
        };
        LiquidTestMapRequest Request(string input) => new(
            "[]", input, main, SourceSchemaBaseUri: "file:///C:/Schemas/root.json", SourceSchemaDocuments: documents);

        Assert.True(_service.TestMap(Request("[1]")).Success);
        LiquidTestMapResult invalid = _service.TestMap(Request("[1,2]"));
        Assert.False(invalid.Success);
        Assert.Contains("source schema", invalid.Error);
    }

    [Fact]
    public void RejectsUnsupportedDraftInPreloadedDocuments()
    {
        var documents = new Dictionary<string, string>
        {
            ["file:///C:/Schemas/legacy.json"] = """{"$schema":"http://json-schema.org/draft-03/schema#","type":"integer"}"""
        };
        LiquidTestMapResult result = _service.TestMap(new(
            "true", "{}", """{"$ref":"legacy.json"}""", SourceSchemaBaseUri: "file:///C:/Schemas/root.json", SourceSchemaDocuments: documents));

        Assert.False(result.Success);
        Assert.Contains("Unsupported JSON Schema dialect", result.Error);
        Assert.Contains("draft-03", result.Error);
    }

    [Fact]
    public void ValidatesDraft4SchemasIncludingBooleanExclusiveBoundsAndIds()
    {
        const string schema = """
            {
              "$schema": "http://json-schema.org/draft-04/schema#",
              "id": "file:///C:/Schemas/root.json",
              "type": "object",
              "properties": {
                "id": { "type": "string" },
                "age": { "type": "integer", "minimum": 0, "exclusiveMinimum": true, "maximum": 10, "exclusiveMaximum": false },
                "item": { "$ref": "item.json" }
              },
              "required": ["id"]
            }
            """;
        var documents = new Dictionary<string, string>
        {
            ["file:///C:/Schemas/item.json"] = """{"type":"number","maximum":5,"exclusiveMaximum":true}"""
        };
        LiquidTestMapResult Test(string input) => _service.TestMap(new(
            "{}", input, schema, SourceSchemaBaseUri: "file:///C:/Schemas/root.json", SourceSchemaDocuments: documents));

        LiquidTestMapResult valid = Test("""{"id":"a","age":10,"item":4}""");
        LiquidTestMapResult zeroAge = Test("""{"id":"a","age":0}""");
        LiquidTestMapResult itemAtBound = Test("""{"id":"a","item":5}""");
        LiquidTestMapResult missingId = Test("""{"age":1}""");

        Assert.True(valid.Success, valid.Error);
        Assert.False(zeroAge.Success);
        Assert.False(itemAtBound.Success);
        Assert.False(missingId.Success);
        Assert.Contains("source schema", zeroAge.Error);
    }

    [Theory]
    [InlineData("http://json-schema.org/draft-04/schema#")]
    [InlineData("http://json-schema.org/draft-06/schema#")]
    [InlineData("http://json-schema.org/draft-07/schema#")]
    [InlineData("https://json-schema.org/draft/2019-09/schema")]
    [InlineData("https://json-schema.org/draft/2020-12/schema")]
    public void ValidatesSupportedSchemaDialects(string dialect)
    {
        string schema = JsonSerializer.Serialize(new Dictionary<string, string> { ["$schema"] = dialect, ["type"] = "integer" });
        LiquidTestMapResult valid = _service.TestMap(new("{{ content }}", "1", schema));
        LiquidTestMapResult invalid = _service.TestMap(new("{{ content }}", "false", schema));

        Assert.True(valid.Success, valid.Error);
        Assert.False(invalid.Success);
        Assert.Contains("source schema", invalid.Error);
    }

    [Fact]
    public void SupportsBooleanSchemasAndNullInstances()
    {
        LiquidTestMapResult valid = _service.TestMap(new("null", "null", "{\"type\":\"null\"}", "true"));
        LiquidTestMapResult invalid = _service.TestMap(new("null", "null", "true", "false"));

        Assert.True(valid.Success, valid.Error);
        Assert.False(invalid.Success);
        Assert.Contains("target schema", invalid.Error);
    }

    [Theory]
    [InlineData("https://example.invalid/schema.json")]
    [InlineData("file:///C:/sensitive/schema.json")]
    [InlineData("../outside.json")]
    public void RejectsExternalSchemaReferencesWithoutFetching(string reference)
    {
        string source = JsonSerializer.Serialize(new
        {
            type = "object",
            properties = new Dictionary<string, object> { ["value"] = new Dictionary<string, string> { ["$ref"] = reference } }
        });

        LiquidTestMapResult result = _service.TestMap(new("{}", "{}", source));

        Assert.False(result.Success);
        Assert.Contains("External schema references", result.Error);
    }

    [Theory]
    [InlineData("$dynamicRef")]
    [InlineData("$recursiveRef")]
    public void RejectsExternalDynamicAndRecursiveReferences(string keyword)
    {
        string schema = JsonSerializer.Serialize(new Dictionary<string, object>
        {
            ["if"] = new Dictionary<string, string> { [keyword] = "https://example.invalid/schema" }
        });

        LiquidTestMapResult result = _service.TestMap(new("{}", "{}", schema));

        Assert.False(result.Success);
        Assert.Contains("External schema references", result.Error);
    }

    [Fact]
    public void DoesNotTreatReferenceLikeValuesInsideEnumAsSchemaReferences()
    {
        const string schema = """{"enum":[{"$ref":"https://example.invalid/not-a-schema"}]}""";
        const string input = """{"$ref":"https://example.invalid/not-a-schema"}""";

        LiquidTestMapResult result = _service.TestMap(new("{}", input, schema));

        Assert.True(result.Success, result.Error);
    }

    [Fact]
    public void InspectsReferencesInsideJsonPointerTargetsOutsideStandardSchemaKeywords()
    {
        const string schema = """
            {"$ref":"#/custom/a~1b","custom":{"a/b":{"$ref":"https://example.invalid/schema"}}}
            """;

        LiquidTestMapResult result = _service.TestMap(new("{}", "{}", schema));

        Assert.False(result.Success);
        Assert.Contains("relative local", result.Error);
    }

    [Fact]
    public void ValidatesJsonPointerTargetsOutsideStandardSchemaKeywords()
    {
        const string schema = """
            {"$ref":"#/custom/a~1b","custom":{"a/b":{"type":"integer","minimum":2}}}
            """;

        LiquidTestMapResult valid = _service.TestMap(new("{{ content }}", "2", schema));
        LiquidTestMapResult invalid = _service.TestMap(new("{{ content }}", "1", schema));

        Assert.True(valid.Success, valid.Error);
        Assert.False(invalid.Success);
        Assert.Contains("source schema", invalid.Error);
    }

    [Fact]
    public void InspectsTransitiveReferencesInPreloadedJsonPointerTargets()
    {
        const string schema = """{"$ref":"child.json#/custom/target"}""";
        var documents = new Dictionary<string, string>
        {
            ["file:///C:/Schemas/child.json"] = """{"custom":{"target":{"$ref":"https://example.invalid/schema"}}}"""
        };

        LiquidTestMapResult result = _service.TestMap(new(
            "{}", "{}", schema, SourceSchemaBaseUri: "file:///C:/Schemas/root.json", SourceSchemaDocuments: documents));

        Assert.False(result.Success);
        Assert.Contains("relative local", result.Error);
    }

    [Fact]
    public void ReportsMalformedOrUnsupportedSchemas()
    {
        LiquidTestMapResult malformed = _service.TestMap(new("{}", "{}", "{not-json}"));
        LiquidTestMapResult unsupported = _service.TestMap(new("{}", "{}", """{"$schema":"http://json-schema.org/draft-03/schema#"}"""));
        LiquidTestMapResult externalMetaSchema = _service.TestMap(new("{}", "{}", """{"$schema":"https://example.invalid/meta"}"""));

        Assert.False(malformed.Success);
        Assert.Contains("Source JSON schema", malformed.Error);
        Assert.False(unsupported.Success);
        Assert.Contains("Unsupported JSON Schema dialect", unsupported.Error);
        Assert.False(externalMetaSchema.Success);
        Assert.Contains("External meta-schemas are disabled", externalMetaSchema.Error);
    }

    [Fact]
    public void RejectsIncludesAndEnforcesInputAndOutputLimits()
    {
        LiquidTestMapResult include = _service.TestMap(new("{% include 'secret' %}", "{}"));
        LiquidTestMapResult largeInput = _service.TestMap(new("{}", new string('x', LiquidTestMapService.MaxInputBytes + 1)));
        string largeTemplate = "{% for item in (1..50000) %}" + new string('a', 100) + "{% endfor %}";
        LiquidTestMapResult largeOutput = _service.TestMap(new(largeTemplate, "{}"));

        Assert.False(include.Success);
        Assert.Contains("include", include.Error, StringComparison.OrdinalIgnoreCase);
        Assert.False(largeInput.Success);
        Assert.Contains("limit", largeInput.Error);
        Assert.False(largeOutput.Success);
        Assert.Contains("output", largeOutput.Error, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("limit", largeOutput.Error);
    }
}
