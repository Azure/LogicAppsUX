using System.Text.Json;

using LogicAppsLanguageServer.Services;

namespace LogicAppsLanguageServer.Tests;

public class ProjectRootServiceTests
{
    [Fact]
    public void Configure_CanonicalizesRootAndContainsBoundarySafeDescendants()
    {
        string parent = Path.Combine(Path.GetTempPath(), $"project-root-{Guid.NewGuid():N}");
        string root = Path.Combine(parent, "project");
        string sibling = Path.Combine(parent, "project-other", "workflow.cs");
        string document = Path.Combine(root, "workflows", "workflow.cs");
        var service = new ProjectRootService();

        service.Configure(Path.Combine(root, ".", string.Empty));

        Assert.Equal(Path.TrimEndingDirectorySeparator(Path.GetFullPath(root)), service.ProjectRoot);
        Assert.True(service.Contains(root));
        Assert.True(service.Contains(document));
        Assert.True(service.Contains(new Uri(document).AbsoluteUri));
        Assert.False(service.Contains(sibling));
        Assert.False(service.Contains(parent));
        Assert.False(service.Contains("untitled:workflow.cs"));
    }

    [Fact]
    public void Contains_NormalizesParentSegmentsBeforeCheckingBoundary()
    {
        string parent = Path.Combine(Path.GetTempPath(), $"project-root-{Guid.NewGuid():N}");
        string root = Path.Combine(parent, "project");
        var service = new ProjectRootService();
        service.Configure(root);

        Assert.True(service.Contains(Path.Combine(root, "nested", "..", "workflow.cs")));
        Assert.False(service.Contains(Path.Combine(root, "..", "outside", "workflow.cs")));
    }

    [Fact]
    public void Contains_UsesPlatformPathCaseSensitivity()
    {
        string parent = Path.Combine(Path.GetTempPath(), $"project-root-{Guid.NewGuid():N}");
        string root = Path.Combine(parent, "Project");
        string differentlyCasedDocument = Path.Combine(parent, "project", "workflow.cs");
        var service = new ProjectRootService();

        service.Configure(root);

        Assert.Equal(OperatingSystem.IsWindows(), service.Contains(differentlyCasedDocument));
    }

    [Fact]
    public void Contains_WithoutConfiguredRoot_PreservesUnrestrictedBehavior()
    {
        var service = new ProjectRootService();

        Assert.True(service.Contains("untitled:workflow.cs"));
        Assert.True(service.Contains(null));
    }

    [Fact]
    public void Configure_InvalidRootFailsClosed()
    {
        var service = new ProjectRootService();

        service.Configure("untitled:workflow.cs");

        Assert.Null(service.ProjectRoot);
        Assert.False(service.Contains(Path.Combine(Path.GetTempPath(), "workflow.cs")));
    }

    [Fact]
    public void InitializationOptions_DeserializesProjectRoot()
    {
        string root = Path.Combine(Path.GetTempPath(), $"project-root-{Guid.NewGuid():N}");
        string json = JsonSerializer.Serialize(new
        {
            projectRoot = root,
        });

        LanguageServerInitializationOptions? options = JsonSerializer.Deserialize<LanguageServerInitializationOptions>(json);

        Assert.Equal(root, options?.ProjectRoot);
    }
}
