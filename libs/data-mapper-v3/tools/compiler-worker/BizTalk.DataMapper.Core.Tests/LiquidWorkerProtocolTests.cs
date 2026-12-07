using System.Diagnostics;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Xunit;

namespace BizTalk.DataMapper.Core.Tests;

public sealed class LiquidWorkerProtocolTests
{
    private static readonly JsonSerializerOptions WireOptions = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    [Fact]
    public async Task IsolatedChildHasADeadlineEvenIfTheParentStopsMonitoring()
    {
        string configuration = new DirectoryInfo(AppContext.BaseDirectory).Parent!.Name;
        string workerRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", ".."));
        string workerDll = Path.Combine(workerRoot, "BizTalk.DataMapper.Worker", "bin", configuration, "net8.0", "win-x64", "BizTalk.DataMapper.Worker.dll");
        var startInfo = new ProcessStartInfo
        {
            FileName = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet",
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        startInfo.ArgumentList.Add(workerDll);
        startInfo.ArgumentList.Add("--liquid-execute");
        using Process child = Process.Start(startInfo)!;
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(25));

        try
        {
            // Leave stdin open: without its own watchdog the orphaned child would wait indefinitely.
            await child.WaitForExitAsync(cancellation.Token);
            Assert.Equal(124, child.ExitCode);
        }
        finally
        {
            if (!child.HasExited)
            {
                child.Kill(entireProcessTree: true);
                await child.WaitForExitAsync();
            }
        }
    }

    [Fact]
    public async Task Utf8ErrorsAndRegexTimeoutLeaveTheWorkerProtocolUsable()
    {
        string configuration = new DirectoryInfo(AppContext.BaseDirectory).Parent!.Name;
        string workerRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", ".."));
        string workerDll = Path.Combine(workerRoot, "BizTalk.DataMapper.Worker", "bin", configuration, "net8.0", "win-x64", "BizTalk.DataMapper.Worker.dll");
        Assert.True(File.Exists(workerDll), $"Worker was not built: {workerDll}");

        var startInfo = new ProcessStartInfo
        {
            FileName = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet",
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false),
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
            CreateNoWindow = true
        };
        startInfo.ArgumentList.Add(workerDll);
        startInfo.ArgumentList.Add("--worker");
        using Process worker = Process.Start(startInfo)!;
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(35));
        Task<string> stderr = worker.StandardError.ReadToEndAsync(cancellation.Token);

        try
        {
            using (JsonDocument malformed = await Send(worker, new
            {
                id = 1,
                method = "liquidTestMap",
                @params = new { template = "{invalid}", inputJson = "{}" }
            }, cancellation.Token))
            {
                Assert.False(malformed.RootElement.GetProperty("result").GetProperty("success").GetBoolean());
            }

            const string template = """
                {"value":"{{ content.value | Replace: '\\', '\\' | Replace: '"', '\"' | Replace: '\n', '\n' }}","active":{{ content.active }},"nested":"{{ content.details['display/name'] }}","lower":"{{ content.details.foo }}","upper":"{{ content.details.Foo }}","hasKey":{% if content.details hasKey 'display/name' %}true{% else %}false{% endif %},"items":[{% for i in content.items %}{{ i.qty }}{% unless forloop.last %},{% endunless %}{% endfor %}]}
                """;
            const string text = "quote\" slash\\ line\n\u96ea\U0001f600";
            string input = JsonSerializer.Serialize(new
            {
                value = text,
                active = false,
                details = new Dictionary<string, string> { ["display/name"] = "nested \u96ea", ["foo"] = "lower", ["Foo"] = "upper" },
                items = new[] { new { qty = 1 }, new { qty = 2 } }
            }, WireOptions);
            using (JsonDocument response = await Send(worker, new
            {
                id = 2,
                method = "liquidTestMap",
                @params = new { template, inputJson = input }
            }, cancellation.Token))
            {
                JsonElement result = response.RootElement.GetProperty("result");
                Assert.True(result.GetProperty("success").GetBoolean(), result.ToString());
                using JsonDocument output = JsonDocument.Parse(result.GetProperty("outputJson").GetString()!);
                Assert.Equal(text, output.RootElement.GetProperty("value").GetString());
                Assert.False(output.RootElement.GetProperty("active").GetBoolean());
                Assert.Equal("nested \u96ea", output.RootElement.GetProperty("nested").GetString());
                Assert.Equal("lower", output.RootElement.GetProperty("lower").GetString());
                Assert.Equal("upper", output.RootElement.GetProperty("upper").GetString());
                Assert.True(output.RootElement.GetProperty("hasKey").GetBoolean());
                Assert.Equal(2, output.RootElement.GetProperty("items")[1].GetInt32());
            }

            const string schemaUri = "file:///C:/project%20with%20space/Schemas/root.json";
            const string mainSchema = """{"$ref":"defs/number.json#/$defs/Number"}""";
            var schemaDocuments = new Dictionary<string, string>
            {
                ["file:///C:/project%20with%20space/Schemas/defs/number.json"] = """{"$defs":{"Number":{"type":"integer","minimum":1}}}"""
            };
            using (JsonDocument references = await Send(worker, new
            {
                id = 8,
                method = "liquidTestMap",
                @params = new
                {
                    template = "{{ content }}", inputJson = "5",
                    sourceSchema = mainSchema, sourceSchemaBaseUri = schemaUri, sourceSchemaDocuments = schemaDocuments,
                    targetSchema = mainSchema, targetSchemaBaseUri = schemaUri, targetSchemaDocuments = schemaDocuments
                }
            }, cancellation.Token))
            {
                JsonElement result = references.RootElement.GetProperty("result");
                Assert.True(result.GetProperty("success").GetBoolean(), result.ToString());
                Assert.Equal("5", result.GetProperty("outputJson").GetString());
            }
            using (JsonDocument missingReference = await Send(worker, new
            {
                id = 9,
                method = "liquidTestMap",
                @params = new
                {
                    template = "true", inputJson = "5", sourceSchema = mainSchema,
                    sourceSchemaBaseUri = schemaUri, sourceSchemaDocuments = new Dictionary<string, string>()
                }
            }, cancellation.Token))
            {
                JsonElement result = missingReference.RootElement.GetProperty("result");
                Assert.False(result.GetProperty("success").GetBoolean());
                Assert.Contains("not supplied", result.GetProperty("error").GetString());
            }

            string pathological = JsonSerializer.Serialize(new string('a', 10_000) + "!");
            var elapsed = Stopwatch.StartNew();
            using (JsonDocument timedOut = await Send(worker, new
            {
                id = 3,
                method = "liquidTestMap",
                @params = new { template = "{{ content | Replace: '(a+)+$', 'x' }}", inputJson = pathological }
            }, cancellation.Token))
            {
                JsonElement result = timedOut.RootElement.GetProperty("result");
                Assert.False(result.GetProperty("success").GetBoolean());
                Assert.Contains("timed out", result.GetProperty("error").GetString(), StringComparison.OrdinalIgnoreCase);
                Assert.True(elapsed.Elapsed < TimeSpan.FromSeconds(20), "Liquid render did not respect its time limit.");
            }

            using (JsonDocument recursive = await Send(worker, new
            {
                id = 7,
                method = "liquidTestMap",
                @params = new { template = "true", inputJson = "{}", sourceSchema = """{"$ref":"#"}""" }
            }, cancellation.Token))
            {
                JsonElement result = recursive.RootElement.GetProperty("result");
                Assert.False(result.GetProperty("success").GetBoolean());
                Assert.Contains("recursive schema", result.GetProperty("error").GetString());
            }

            const string xslt = """
                <xsl:stylesheet xmlns:xsl="http://www.w3.org/1999/XSL/Transform" version="1.0">
                  <xsl:output omit-xml-declaration="yes"/>
                  <xsl:template match="/"><result><xsl:value-of select="/root/value"/></result></xsl:template>
                </xsl:stylesheet>
                """;
            using (JsonDocument xsltResponse = await Send(worker, new
            {
                id = 4,
                method = "testMap",
                @params = new { xslt, inputXml = "<root><value>\u96ea</value></root>", workingDirectory = workerRoot }
            }, cancellation.Token))
            {
                string output = xsltResponse.RootElement.GetProperty("result").GetProperty("outputXml").GetString()!;
                Assert.Contains("<result>\u96ea</result>", output);
            }

            using (JsonDocument afterFailure = await Send(worker, new
            {
                id = 5,
                method = "liquidTestMap",
                @params = new { template = "true", inputJson = "{}" }
            }, cancellation.Token))
            {
                Assert.True(afterFailure.RootElement.GetProperty("result").GetProperty("success").GetBoolean());
            }

            using JsonDocument shutdown = await Send(worker, new { id = 6, method = "shutdown", @params = new { } }, cancellation.Token);
            Assert.True(shutdown.RootElement.GetProperty("result").GetProperty("stopped").GetBoolean());
            await worker.WaitForExitAsync(cancellation.Token);
            Assert.Equal(0, worker.ExitCode);
            Assert.Equal(string.Empty, await stderr);
        }
        finally
        {
            if (!worker.HasExited)
            {
                worker.Kill(entireProcessTree: true);
                await worker.WaitForExitAsync();
            }
        }
    }

    private static async Task<JsonDocument> Send(Process worker, object request, CancellationToken cancellation)
    {
        string frame = JsonSerializer.Serialize(request, WireOptions);
        await worker.StandardInput.WriteLineAsync(frame.AsMemory(), cancellation);
        await worker.StandardInput.FlushAsync(cancellation);
        string? response = await worker.StandardOutput.ReadLineAsync(cancellation);
        Assert.NotNull(response);
        return JsonDocument.Parse(response!);
    }
}
