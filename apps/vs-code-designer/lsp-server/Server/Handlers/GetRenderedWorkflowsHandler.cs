using System.Xml.Linq;

using Newtonsoft.Json.Linq;

using OmniSharp.Extensions.LanguageServer.Protocol;

using LogicAppsLanguageServer.Services;
using LogicAppsLanguageServer.Services.WorkflowRendering;

namespace LogicAppsLanguageServer.Handlers;

/// <summary>
/// Renders workflows from the last successful build of a workflow provider.
/// </summary>
public class GetRenderedWorkflowsHandler(ProjectRootService projectRootService)
{
  private readonly ProjectRootService projectRootService = projectRootService;

  /// <summary>
  /// Handles a rendered-workflows request.
  /// </summary>
  public async Task<GetRenderedWorkflowsResponse> HandleAsync(GetRenderedWorkflowsParams request, CancellationToken cancellationToken)
  {
    try
    {
      DocumentUri? documentUri = ResolveDocumentUri(request);
      if (documentUri is null)
      {
        return Error("No document URI was provided.");
      }

      if (!this.projectRootService.Contains(documentUri.ToString()))
      {
        return Error("The document is outside the configured project root.");
      }

      if (string.IsNullOrWhiteSpace(request.ProviderTypeName))
      {
        return Error("No workflow provider type was provided.");
      }

      string? projectRoot = this.projectRootService.ProjectRoot;
      if (string.IsNullOrWhiteSpace(projectRoot))
      {
        return Error("The Logic Apps project root is not configured.");
      }

      string? assemblyPath = FindProjectAssembly(projectRoot);
      if (assemblyPath is null)
      {
        return Error("No successful codeful build was found. Build the project and try again.");
      }

      string outputJson = await WorkflowRendererProcess.RunAsync(
          projectRoot,
          assemblyPath,
          request.ProviderTypeName,
          cancellationToken);

      JObject artifacts = JObject.Parse(outputJson);
      JObject? flows = artifacts["flows"] as JObject;
      if (flows is null)
      {
        return Error("The workflow renderer returned an invalid workflows payload.");
      }

      IReadOnlyList<RenderedWorkflowDefinition> workflows = flows.Properties()
          .Select(property => new RenderedWorkflowDefinition
          {
            Name = property.Name,
            Kind = property.Value["kind"]?.Value<string>() ?? "Stateful",
            Definition = property.Value["definition"]?.DeepClone() ?? new JObject(),
          })
          .ToArray();

      DateTime buildTimeUtc = File.GetLastWriteTimeUtc(assemblyPath);

      return new GetRenderedWorkflowsResponse
      {
        Workflows = workflows,
        AssemblyPath = assemblyPath,
        BuildTimeUtc = buildTimeUtc,
        SourceIsNewerThanBuild = HasNewerProjectSource(projectRoot, buildTimeUtc),
      };
    }
    catch (OperationCanceledException)
    {
      throw;
    }
    catch (Exception ex)
    {
      return Error(ex.Message);
    }
  }

  private static DocumentUri? ResolveDocumentUri(GetRenderedWorkflowsParams request)
  {
    if (request.DocumentUri is not null)
    {
      return request.DocumentUri;
    }

    if (string.IsNullOrWhiteSpace(request.Uri))
    {
      return null;
    }

    return Path.IsPathFullyQualified(request.Uri)
        ? DocumentUri.FromFileSystemPath(request.Uri)
        : DocumentUri.From(request.Uri);
  }

  private static string? FindProjectAssembly(string projectRoot)
  {
    string? projectFile = Directory.EnumerateFiles(projectRoot, "*.csproj", SearchOption.TopDirectoryOnly).FirstOrDefault();
    if (projectFile is null)
    {
      return null;
    }

    XDocument project = XDocument.Load(projectFile);
    string? assemblyName = project.Descendants()
        .FirstOrDefault(element => element.Name.LocalName == "AssemblyName")
        ?.Value
        ?.Trim();

    if (string.IsNullOrWhiteSpace(assemblyName))
    {
      assemblyName = Path.GetFileNameWithoutExtension(projectFile);
    }

    string assemblyPath = Path.Combine(projectRoot, "lib", "codeful", $"{assemblyName}.dll");
    return File.Exists(assemblyPath) ? assemblyPath : null;
  }

  private static bool HasNewerProjectSource(string projectRoot, DateTime buildTimeUtc)
  {
    string[] ignoredDirectories = ["bin", "obj", "lib", "workflow-designtime"];
    return Directory.EnumerateFiles(projectRoot, "*.cs", SearchOption.AllDirectories)
        .Where(filePath =>
        {
          string relativePath = Path.GetRelativePath(projectRoot, filePath);
          string? topLevelDirectory = relativePath.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)[0];
          return !ignoredDirectories.Contains(topLevelDirectory, StringComparer.OrdinalIgnoreCase);
        })
        .Any(filePath => File.GetLastWriteTimeUtc(filePath) > buildTimeUtc);
  }

  private static GetRenderedWorkflowsResponse Error(string message)
  {
    return new GetRenderedWorkflowsResponse { Error = message };
  }
}
