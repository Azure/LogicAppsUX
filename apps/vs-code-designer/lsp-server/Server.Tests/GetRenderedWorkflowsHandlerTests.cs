using OmniSharp.Extensions.LanguageServer.Protocol;

using LogicAppsLanguageServer.Handlers;
using LogicAppsLanguageServer.Services;

namespace LogicAppsLanguageServer.Tests;

public class GetRenderedWorkflowsHandlerTests
{
    [Fact]
    public async Task DocumentOutsideProjectRoot_ReturnsError()
    {
        string projectRoot = Path.Combine(Path.GetTempPath(), $"render-project-{Guid.NewGuid():N}");
        var projectRootService = new ProjectRootService();
        projectRootService.Configure(projectRoot);
        var handler = new GetRenderedWorkflowsHandler(projectRootService);

        GetRenderedWorkflowsResponse response = await handler.HandleAsync(
            new GetRenderedWorkflowsParams
            {
                Uri = Path.Combine(Path.GetTempPath(), "outside", "Workflow.cs"),
                ProviderTypeName = "Contoso.WorkflowProvider",
            },
            CancellationToken.None);

        Assert.Equal("The document is outside the configured project root.", response.Error);
    }

    [Fact]
    public async Task MissingBuild_ReturnsActionableError()
    {
        string projectRoot = Path.Combine(Path.GetTempPath(), $"render-project-{Guid.NewGuid():N}");
        Directory.CreateDirectory(projectRoot);
        string documentPath = Path.Combine(projectRoot, "Workflow.cs");
        await File.WriteAllTextAsync(documentPath, string.Empty);
        await File.WriteAllTextAsync(
            Path.Combine(projectRoot, "WorkflowApp.csproj"),
            "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>");
        var projectRootService = new ProjectRootService();
        projectRootService.Configure(projectRoot);
        var handler = new GetRenderedWorkflowsHandler(projectRootService);

        try
        {
            GetRenderedWorkflowsResponse response = await handler.HandleAsync(
                new GetRenderedWorkflowsParams
                {
                    DocumentUri = DocumentUri.FromFileSystemPath(documentPath),
                    ProviderTypeName = "Contoso.WorkflowProvider",
                },
                CancellationToken.None);

            Assert.Equal("No successful codeful build was found. Build the project and try again.", response.Error);
        }
        finally
        {
            Directory.Delete(projectRoot, recursive: true);
        }
    }
}
