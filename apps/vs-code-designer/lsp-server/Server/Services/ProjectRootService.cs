namespace LogicAppsLanguageServer.Services;

/// <summary>
/// Tracks the configured project root and determines whether document paths belong to it.
/// </summary>
public sealed class ProjectRootService
{
    private static readonly StringComparison PathComparison =
        OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    private bool isConfigured;
    private string? projectRoot;

    public string? ProjectRoot => projectRoot;

    public void Configure(string? rootPath)
    {
        if (string.IsNullOrWhiteSpace(rootPath))
        {
            isConfigured = false;
            projectRoot = null;
            return;
        }

        isConfigured = true;
        projectRoot = TryCanonicalizePathOrUri(rootPath, out string canonicalRoot)
            ? canonicalRoot
            : null;
    }

    public bool Contains(string? pathOrUri)
    {
        if (!isConfigured)
        {
            return true;
        }

        if (projectRoot is null ||
            !TryCanonicalizePathOrUri(pathOrUri, out string canonicalPath))
        {
            return false;
        }

        return IsPathWithinRoot(projectRoot, canonicalPath);
    }

    private static bool TryCanonicalizePathOrUri(string? pathOrUri, out string canonicalPath)
    {
        canonicalPath = string.Empty;
        if (string.IsNullOrWhiteSpace(pathOrUri))
        {
            return false;
        }

        string path = pathOrUri;
        if (!Path.IsPathFullyQualified(path))
        {
            if (!Uri.TryCreate(path, UriKind.Absolute, out Uri? uri) || !uri.IsFile)
            {
                return false;
            }

            path = uri.LocalPath;
        }

        try
        {
            canonicalPath = CanonicalizePath(path);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static string CanonicalizePath(string path)
    {
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
    }

    private static bool IsPathWithinRoot(string rootPath, string candidatePath)
    {
        if (string.Equals(rootPath, candidatePath, PathComparison))
        {
            return true;
        }

        string relativePath = Path.GetRelativePath(rootPath, candidatePath);
        return !Path.IsPathRooted(relativePath)
            && !string.Equals(relativePath, "..", PathComparison)
            && !relativePath.StartsWith($"..{Path.DirectorySeparatorChar}", PathComparison)
            && !relativePath.StartsWith($"..{Path.AltDirectorySeparatorChar}", PathComparison);
    }
}
