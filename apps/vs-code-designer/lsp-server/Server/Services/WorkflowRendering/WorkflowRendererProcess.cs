using System.Diagnostics;

namespace LogicAppsLanguageServer.Services.WorkflowRendering;

/// <summary>
/// Runs workflow provider code in an isolated child process.
/// </summary>
internal static class WorkflowRendererProcess
{
  internal const string RendererPathEnvironmentVariable = "LOGIC_APPS_WORKFLOW_RENDERER_PATH";
  private static readonly TimeSpan RenderTimeout = TimeSpan.FromSeconds(30);

  /// <summary>
  /// Renders workflows from the specified provider.
  /// </summary>
  public static async Task<string> RunAsync(
      string projectRoot,
      string assemblyPath,
      string providerTypeName,
      CancellationToken cancellationToken)
  {
    string outputPath = Path.Combine(Path.GetTempPath(), $"logicapps-rendered-workflows-{Guid.NewGuid():N}.json");
    try
    {
      using Process process = CreateProcess(projectRoot, assemblyPath, providerTypeName, outputPath);
      if (!process.Start())
      {
        throw new InvalidOperationException("Failed to start the workflow renderer process.");
      }

      Task standardOutputTask = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
      Task<string> standardErrorTask = process.StandardError.ReadToEndAsync();
      using CancellationTokenSource timeoutSource = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
      timeoutSource.CancelAfter(RenderTimeout);

      try
      {
        await process.WaitForExitAsync(timeoutSource.Token);
      }
      catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
      {
        TryKill(process);
        throw new TimeoutException($"Workflow rendering exceeded the {RenderTimeout.TotalSeconds}-second timeout.");
      }
      catch
      {
        TryKill(process);
        throw;
      }

      await standardOutputTask;
      string standardError = await standardErrorTask;
      if (process.ExitCode != 0)
      {
        throw new InvalidOperationException(
            string.IsNullOrWhiteSpace(standardError)
                ? $"Workflow rendering failed with exit code {process.ExitCode}."
                : standardError.Trim());
      }

      if (!File.Exists(outputPath))
      {
        throw new InvalidOperationException("The workflow renderer did not produce an output file.");
      }

      return await File.ReadAllTextAsync(outputPath, cancellationToken);
    }
    finally
    {
      try
      {
        File.Delete(outputPath);
      }
      catch
      {
      }
    }
  }

  private static Process CreateProcess(string projectRoot, string assemblyPath, string providerTypeName, string outputPath)
  {
    string rendererAssemblyPath = ResolveRendererAssemblyPath();
    string currentProcessPath = Environment.ProcessPath ?? string.Empty;
    string processPath = string.Equals(
        Path.GetFileNameWithoutExtension(currentProcessPath),
        "dotnet",
        StringComparison.OrdinalIgnoreCase)
        ? currentProcessPath
        : "dotnet";
    var startInfo = new ProcessStartInfo
    {
      FileName = processPath,
      WorkingDirectory = projectRoot,
      UseShellExecute = false,
      RedirectStandardOutput = true,
      RedirectStandardError = true,
      CreateNoWindow = true,
    };

    startInfo.ArgumentList.Add(rendererAssemblyPath);
    startInfo.ArgumentList.Add("--assembly");
    startInfo.ArgumentList.Add(assemblyPath);
    startInfo.ArgumentList.Add("--provider");
    startInfo.ArgumentList.Add(providerTypeName);
    startInfo.ArgumentList.Add("--output");
    startInfo.ArgumentList.Add(outputPath);

    return new Process { StartInfo = startInfo };
  }

  private static string ResolveRendererAssemblyPath()
  {
    string? configuredPath = Environment.GetEnvironmentVariable(RendererPathEnvironmentVariable);
    if (!string.IsNullOrWhiteSpace(configuredPath) && File.Exists(configuredPath))
    {
        return Path.GetFullPath(configuredPath);
    }

    string packagedPath = Path.Combine(AppContext.BaseDirectory, "WorkflowRenderer", "LogicAppsWorkflowRenderer.dll");
    if (File.Exists(packagedPath))
    {
        return packagedPath;
    }

    throw new FileNotFoundException(
        "The Logic Apps workflow renderer executable was not found.",
        packagedPath);
  }

  private static void TryKill(Process process)
  {
    try
    {
      if (!process.HasExited)
      {
        process.Kill(entireProcessTree: true);
      }
    }
    catch
    {
    }
  }
}
