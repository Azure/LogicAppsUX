using MediatR;

using OmniSharp.Extensions.LanguageServer.Protocol;

namespace LogicAppsLanguageServer.Handlers;

/// <summary>
/// Request parameters for rendering workflows from a workflow provider.
/// </summary>
public class GetRenderedWorkflowsParams : IRequest<GetRenderedWorkflowsResponse>
{
  /// <summary>
  /// Gets or sets the source document URI.
  /// </summary>
  public DocumentUri? DocumentUri { get; set; }

  /// <summary>
  /// Gets or sets the source document URI or file path.
  /// </summary>
  public string? Uri { get; set; }

  /// <summary>
  /// Gets or sets the fully qualified workflow provider type name.
  /// </summary>
  public string? ProviderTypeName { get; set; }
}
