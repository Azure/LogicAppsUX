using System.Text.Json.Serialization;

namespace LogicAppsLanguageServer.Services.DynamicInvoke;

public sealed record DynamicInvokeClientOptionsSnapshot(
    string BaseUrl,
    string SubscriptionId,
    string ResourceGroup,
    string BearerToken,
    string ApiVersion,
    long SnapshotId);

/// <summary>
/// Options for Azure dynamic invoke requests.
/// </summary>
/// <remarks>
/// This class stores dynamic invoke configuration such as base URL,
/// subscription ID, resource group, bearer token, and API version. It supports JSON serialization
/// and provides a method to update configuration values from another instance.
/// </remarks>
public class DynamicInvokeClientOptions
{
    private readonly object updateLock = new();
    private DynamicInvokeClientOptionsSnapshot snapshot = new(
        string.Empty,
        string.Empty,
        string.Empty,
        string.Empty,
        "2018-07-01-preview",
        0);

    [JsonPropertyName("baseUrl")]
    public string BaseUrl { get; set; } = string.Empty;

    [JsonPropertyName("subscriptionId")]
    public string SubscriptionId { get; set; } = string.Empty;

    [JsonPropertyName("resourceGroup")]
    public string ResourceGroup { get; set; } = string.Empty;

    [JsonPropertyName("bearerToken")]
    public string BearerToken { get; set; } = string.Empty;

    [JsonPropertyName("apiVersion")]
    public string ApiVersion { get; set; } = "2018-07-01-preview";

    public DynamicInvokeClientOptionsSnapshot CaptureSnapshot()
    {
        return Volatile.Read(ref snapshot);
    }

    public bool TryExecuteForSnapshot(long snapshotId, Action action)
    {
        lock (updateLock)
        {
            if (snapshot.SnapshotId != snapshotId)
            {
                return false;
            }

            action();
            return true;
        }
    }

    public void UpdateFrom(DynamicInvokeClientOptions? updateConfig)
    {
        if (updateConfig == null)
        {
            return;
        }

        string baseUrl = updateConfig.BaseUrl ?? string.Empty;
        string subscriptionId = updateConfig.SubscriptionId ?? string.Empty;
        string resourceGroup = updateConfig.ResourceGroup ?? string.Empty;
        string bearerToken = updateConfig.BearerToken ?? string.Empty;
        string apiVersion = updateConfig.ApiVersion ?? "2018-07-01-preview";

        lock (updateLock)
        {
            DynamicInvokeClientOptionsSnapshot current = snapshot;
            if (string.Equals(current.BaseUrl, baseUrl, StringComparison.Ordinal) &&
                string.Equals(current.SubscriptionId, subscriptionId, StringComparison.Ordinal) &&
                string.Equals(current.ResourceGroup, resourceGroup, StringComparison.Ordinal) &&
                string.Equals(current.BearerToken, bearerToken, StringComparison.Ordinal) &&
                string.Equals(current.ApiVersion, apiVersion, StringComparison.Ordinal))
            {
                return;
            }

            var next = new DynamicInvokeClientOptionsSnapshot(
                baseUrl,
                subscriptionId,
                resourceGroup,
                bearerToken,
                apiVersion,
                current.SnapshotId + 1);
            Interlocked.Exchange(ref snapshot, next);

            BaseUrl = baseUrl;
            SubscriptionId = subscriptionId;
            ResourceGroup = resourceGroup;
            BearerToken = bearerToken;
            ApiVersion = apiVersion;
        }
    }
}
