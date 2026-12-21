using Newtonsoft.Json.Linq;

using LogicAppsLanguageServer.Services.WorkflowRendering;

namespace LogicAppsLanguageServer.Tests
{
    public class WorkflowRendererProcessTests
    {
        [Fact]
        public async Task RendersSelectedProviderInChildProcess()
        {
            string projectRoot = Path.Combine(Path.GetTempPath(), $"workflow-renderer-{Guid.NewGuid():N}");
            Directory.CreateDirectory(projectRoot);
            string? originalRendererPath = Environment.GetEnvironmentVariable(WorkflowRendererProcess.RendererPathEnvironmentVariable);
            Environment.SetEnvironmentVariable(WorkflowRendererProcess.RendererPathEnvironmentVariable, GetRendererAssemblyPath());

            try
            {
                string json = await WorkflowRendererProcess.RunAsync(
                    projectRoot,
                    typeof(RendererFixtures.TestWorkflowProvider).Assembly.Location,
                    typeof(RendererFixtures.TestWorkflowProvider).FullName!,
                    CancellationToken.None);

                JObject artifacts = JObject.Parse(json);
                Assert.Equal("Stateful", artifacts["flows"]?["orders"]?["kind"]?.Value<string>());
                Assert.NotNull(artifacts["flows"]?["orders"]?["definition"]);
            }
            finally
            {
                Environment.SetEnvironmentVariable(WorkflowRendererProcess.RendererPathEnvironmentVariable, originalRendererPath);
                Directory.Delete(projectRoot, recursive: true);
            }
        }

        private static string GetRendererAssemblyPath()
        {
            var outputDirectory = new DirectoryInfo(AppContext.BaseDirectory);
            string configuration = outputDirectory.Parent?.Name
                ?? throw new InvalidOperationException("Unable to determine the test build configuration.");
            string lspRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", ".."));
            return Path.Combine(
                lspRoot,
                "WorkflowRenderer",
                "bin",
                configuration,
                "net10.0",
                "LogicAppsWorkflowRenderer.dll");
        }
    }
}

namespace LogicAppsLanguageServer.Tests.RendererFixtures
{
    public sealed class TestWorkflowProvider : Microsoft.Azure.Workflows.Sdk.IWorkflowProvider
    {
        public Microsoft.Azure.Workflows.Sdk.FlowDefinition[] GetWorkflows()
        {
            Console.Write(new string('x', 256 * 1024));
            return
            [
                new Microsoft.Azure.Workflows.Sdk.FlowDefinition
                {
                    Name = "orders",
                    Kind = "Stateful",
                    Definition = new
                    {
                        triggers = new { },
                        actions = new { },
                    },
                },
            ];
        }
    }
}

namespace Microsoft.Azure.Workflows.Sdk
{
    using Newtonsoft.Json;
    using Newtonsoft.Json.Serialization;

    public interface IWorkflowProvider
    {
        FlowDefinition[] GetWorkflows();
    }

    public sealed class FlowDefinition
    {
        [JsonIgnore]
        public string Name { get; set; } = string.Empty;

        public string Kind { get; set; } = string.Empty;

        public object Definition { get; set; } = new();
    }

    public sealed class WorkflowDefinitionCollector
    {
        public Dictionary<string, FlowDefinition> Collect(IEnumerable<IWorkflowProvider> workflowProviders)
        {
            return workflowProviders
                .SelectMany(provider => provider.GetWorkflows())
                .ToDictionary(workflow => workflow.Name);
        }
    }

    public static class JsonExtensions
    {
        public static string ToJson(this object value)
        {
            return JsonConvert.SerializeObject(
                value,
                new JsonSerializerSettings
                {
                    ContractResolver = new CamelCasePropertyNamesContractResolver(),
                });
        }
    }
}
