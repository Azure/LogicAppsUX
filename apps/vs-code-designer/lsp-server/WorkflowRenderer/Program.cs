using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json.Nodes;

namespace LogicAppsWorkflowRenderer;

internal static class Program
{
    private static async Task<int> Main(string[] args)
    {
        try
        {
            string assemblyPath = GetRequiredArgument(args, "--assembly", isPath: true);
            string providerTypeName = GetRequiredArgument(args, "--provider", isPath: false);
            string outputPath = GetRequiredArgument(args, "--output", isPath: true);

            var loadContext = new ProjectAssemblyLoadContext(assemblyPath);
            try
            {
                Assembly projectAssembly = loadContext.LoadFromAssemblyPath(assemblyPath);
                Type providerType = projectAssembly.GetType(providerTypeName, throwOnError: false)
                    ?? throw new InvalidOperationException($"Workflow provider '{providerTypeName}' was not found.");
                Type workflowProviderInterface = providerType.GetInterfaces()
                    .FirstOrDefault(type => type.FullName == "Microsoft.Azure.Workflows.Sdk.IWorkflowProvider")
                    ?? throw new InvalidOperationException($"Type '{providerTypeName}' does not implement IWorkflowProvider.");

                if (providerType.GetConstructor(Type.EmptyTypes) is null)
                {
                    throw new InvalidOperationException(
                        $"Workflow provider '{providerTypeName}' requires constructor services and cannot be rendered at design time.");
                }

                object provider = Activator.CreateInstance(providerType)
                    ?? throw new InvalidOperationException($"Workflow provider '{providerTypeName}' could not be created.");
                Assembly sdkAssembly = workflowProviderInterface.Assembly;
                Type jsonExtensionsType = sdkAssembly.GetType("Microsoft.Azure.Workflows.Sdk.JsonExtensions", throwOnError: false)
                    ?? throw new InvalidOperationException("The Logic Apps SDK JSON serializer was not found.");
                MethodInfo toJsonMethod = jsonExtensionsType.GetMethod(
                    "ToJson",
                    BindingFlags.Public | BindingFlags.Static,
                    binder: null,
                    types: [typeof(object)],
                    modifiers: null)
                    ?? throw new InvalidOperationException("The Logic Apps SDK JSON serializer is missing its ToJson method.");
                string json = RenderProvider(provider, providerTypeName, workflowProviderInterface, sdkAssembly, toJsonMethod);

                await File.WriteAllTextAsync(outputPath, json);
                return 0;
            }
            finally
            {
                loadContext.Unload();
            }
        }
        catch (Exception ex)
        {
            await Console.Error.WriteLineAsync(ex.GetBaseException().Message);
            return 1;
        }
    }

    private static string RenderProvider(
        object provider,
        string providerTypeName,
        Type workflowProviderInterface,
        Assembly sdkAssembly,
        MethodInfo toJsonMethod)
    {
        Type? collectorType = sdkAssembly.GetType("Microsoft.Azure.Workflows.Sdk.WorkflowDefinitionCollector", throwOnError: false);
        if (collectorType is not null)
        {
            object collector = Activator.CreateInstance(collectorType)
                ?? throw new InvalidOperationException("The workflow definition collector could not be created.");
            Array providers = Array.CreateInstance(workflowProviderInterface, 1);
            providers.SetValue(provider, 0);
            MethodInfo collectMethod = collectorType.GetMethod("Collect", BindingFlags.Public | BindingFlags.Instance)
                ?? throw new InvalidOperationException("The workflow definition collector is missing its Collect method.");
            object collectedWorkflows = collectMethod.Invoke(collector, [providers])
                ?? throw new InvalidOperationException("The workflow definition collector returned no workflows.");
            string collectedJson = toJsonMethod.Invoke(null, [collectedWorkflows]) as string
                ?? throw new InvalidOperationException("The Logic Apps SDK returned an invalid workflows payload.");
            if (collectedWorkflows.GetType().GetProperty("Flows") is not null)
            {
                return collectedJson;
            }

            return new JsonObject
            {
                ["flows"] = JsonNode.Parse(collectedJson),
            }.ToJsonString();
        }

        MethodInfo getWorkflowsMethod = workflowProviderInterface.GetMethod("GetWorkflows")
            ?? throw new InvalidOperationException("IWorkflowProvider is missing its GetWorkflows method.");
        Array? workflows = getWorkflowsMethod.Invoke(provider, null) as Array;
        var flows = new JsonObject();
        if (workflows is null)
        {
            return new JsonObject { ["flows"] = flows }.ToJsonString();
        }

        foreach (object? workflow in workflows)
        {
            if (workflow is null)
            {
                throw new InvalidOperationException($"Workflow provider '{providerTypeName}' returned a null workflow.");
            }

            string? name = workflow.GetType().GetProperty("Name")?.GetValue(workflow) as string;
            if (string.IsNullOrEmpty(name))
            {
                throw new InvalidOperationException(
                    $"Workflow provider '{providerTypeName}' returned a workflow with a null or empty Name.");
            }
            if (flows.ContainsKey(name))
            {
                throw new InvalidOperationException(
                    $"Duplicate workflow name '{name}' detected. Provider '{providerTypeName}' registered a workflow with a name that is already in use.");
            }

            string workflowJson = toJsonMethod.Invoke(null, [workflow]) as string
                ?? throw new InvalidOperationException($"Workflow '{name}' could not be serialized.");
            flows[name] = JsonNode.Parse(workflowJson);
        }

        return new JsonObject { ["flows"] = flows }.ToJsonString();
    }

    private static string GetRequiredArgument(string[] args, string name, bool isPath)
    {
        int index = Array.IndexOf(args, name);
        if (index < 0 || index + 1 >= args.Length || string.IsNullOrWhiteSpace(args[index + 1]))
        {
            throw new ArgumentException($"Required argument '{name}' was not provided.");
        }

        return isPath ? Path.GetFullPath(args[index + 1]) : args[index + 1];
    }

    private sealed class ProjectAssemblyLoadContext(string assemblyPath) : AssemblyLoadContext(isCollectible: true)
    {
        private readonly AssemblyDependencyResolver resolver = new(assemblyPath);

        protected override Assembly? Load(AssemblyName assemblyName)
        {
            string? path = this.resolver.ResolveAssemblyToPath(assemblyName);
            return path is null ? null : this.LoadFromAssemblyPath(path);
        }

        protected override IntPtr LoadUnmanagedDll(string unmanagedDllName)
        {
            string? path = this.resolver.ResolveUnmanagedDllToPath(unmanagedDllName);
            return path is null ? IntPtr.Zero : this.LoadUnmanagedDllFromPath(path);
        }
    }
}
