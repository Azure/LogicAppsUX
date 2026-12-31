using Newtonsoft.Json.Linq;

namespace LogicAppsLanguageServer.Handlers;

/// <summary>
/// Response containing workflows rendered from one workflow provider.
/// </summary>
public class GetRenderedWorkflowsResponse
{
  /// <summary>
  /// Gets or sets the rendered workflows.
  /// </summary>
  public IReadOnlyList<RenderedWorkflowDefinition> Workflows { get; set; } = [];

  /// <summary>
  /// Gets or sets the application assembly path used for rendering.
  /// </summary>
  public string? AssemblyPath { get; set; }

  /// <summary>
  /// Gets or sets the build timestamp.
  /// </summary>
  public DateTime? BuildTimeUtc { get; set; }

  /// <summary>
  /// Gets or sets a value indicating whether the source file is newer than the build.
  /// </summary>
  public bool SourceIsNewerThanBuild { get; set; }

  /// <summary>
  /// Gets or sets an error message.
  /// </summary>
  public string? Error { get; set; }
}

/// <summary>
/// Represents one rendered workflow definition.
/// </summary>
public class RenderedWorkflowDefinition
{
  /// <summary>
  /// Gets or sets the workflow name.
  /// </summary>
  public string Name { get; set; } = string.Empty;

  /// <summary>
  /// Gets or sets the workflow kind.
  /// </summary>
  public string Kind { get; set; } = string.Empty;

  /// <summary>
  /// Gets or sets the workflow definition.
  /// </summary>
  public JToken Definition { get; set; } = new JObject();
}
