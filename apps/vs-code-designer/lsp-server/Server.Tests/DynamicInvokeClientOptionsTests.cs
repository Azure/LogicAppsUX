using System.Text.Json;

using LogicAppsLanguageServer.Services.DynamicInvoke;

namespace LogicAppsLanguageServer.Tests;

public class DynamicInvokeClientOptionsTests
{
    [Fact]
    public void Deserialize_ResourceGroupName_UsesStringContract()
    {
        DynamicInvokeClientOptions? config = JsonSerializer.Deserialize<DynamicInvokeClientOptions>(
            """{"subscriptionId":"subscription-id","resourceGroup":"resource-group"}""");

        Assert.NotNull(config);
        Assert.Equal("resource-group", config.ResourceGroup);
    }

    [Fact]
    public void UpdateFrom_FullSnapshot_ReplacesAllValues()
    {
        var config = new DynamicInvokeClientOptions();
        config.UpdateFrom(new DynamicInvokeClientOptions
        {
            BaseUrl = "https://old.example.com",
            BearerToken = "existing-token",
            ResourceGroup = "old-resource-group",
            SubscriptionId = "old-subscription",
            ApiVersion = "old-api-version",
        });

        config.UpdateFrom(new DynamicInvokeClientOptions
        {
            BaseUrl = "https://new.example.com",
            BearerToken = "new-token",
            ResourceGroup = "new-resource-group",
            SubscriptionId = "new-subscription",
            ApiVersion = "new-api-version",
        });

        Assert.Equal("https://new.example.com", config.BaseUrl);
        Assert.Equal("new-subscription", config.SubscriptionId);
        Assert.Equal("new-resource-group", config.ResourceGroup);
        Assert.Equal("new-token", config.BearerToken);
        Assert.Equal("new-api-version", config.ApiVersion);
        DynamicInvokeClientOptionsSnapshot snapshot = config.CaptureSnapshot();
        Assert.Equal("https://new.example.com", snapshot.BaseUrl);
        Assert.Equal("new-subscription", snapshot.SubscriptionId);
        Assert.Equal("new-resource-group", snapshot.ResourceGroup);
        Assert.Equal("new-token", snapshot.BearerToken);
        Assert.Equal("new-api-version", snapshot.ApiVersion);
        Assert.Equal(2, snapshot.SnapshotId);
    }

    [Fact]
    public void UpdateFrom_EmptySnapshot_ClearsExistingConfiguration()
    {
        var config = new DynamicInvokeClientOptions();
        config.UpdateFrom(new DynamicInvokeClientOptions
        {
            BaseUrl = "https://old.example.com",
            BearerToken = "existing-token",
            ResourceGroup = "old-resource-group",
            SubscriptionId = "old-subscription",
        });

        config.UpdateFrom(new DynamicInvokeClientOptions
        {
            BaseUrl = string.Empty,
            BearerToken = string.Empty,
            ResourceGroup = string.Empty,
            SubscriptionId = string.Empty,
        });

        Assert.Empty(config.BaseUrl);
        Assert.Empty(config.SubscriptionId);
        Assert.Empty(config.ResourceGroup);
        Assert.Empty(config.BearerToken);
        Assert.Equal(2, config.CaptureSnapshot().SnapshotId);
    }

    [Fact]
    public void UpdateFrom_UnchangedSnapshot_DoesNotIncrementSnapshotId()
    {
        var config = new DynamicInvokeClientOptions();
        var update = new DynamicInvokeClientOptions
        {
            BaseUrl = "https://management.azure.com",
            BearerToken = "token",
            ResourceGroup = "resource-group",
            SubscriptionId = "subscription",
        };

        config.UpdateFrom(update);
        long snapshotId = config.CaptureSnapshot().SnapshotId;
        config.UpdateFrom(update);

        Assert.Equal(snapshotId, config.CaptureSnapshot().SnapshotId);
    }

    [Fact]
    public void CaptureSnapshot_ReturnsOneImmutableConfiguration()
    {
        var config = new DynamicInvokeClientOptions();
        config.UpdateFrom(new DynamicInvokeClientOptions
        {
            BaseUrl = "https://cloud-a",
            BearerToken = "token-a",
            ResourceGroup = "resource-group-a",
            SubscriptionId = "subscription-a",
        });
        DynamicInvokeClientOptionsSnapshot snapshotA = config.CaptureSnapshot();

        config.UpdateFrom(new DynamicInvokeClientOptions
        {
            BaseUrl = "https://cloud-b",
            BearerToken = "token-b",
            ResourceGroup = "resource-group-b",
            SubscriptionId = "subscription-b",
        });
        DynamicInvokeClientOptionsSnapshot snapshotB = config.CaptureSnapshot();

        Assert.Equal("https://cloud-a", snapshotA.BaseUrl);
        Assert.Equal("subscription-a", snapshotA.SubscriptionId);
        Assert.Equal("resource-group-a", snapshotA.ResourceGroup);
        Assert.Equal("token-a", snapshotA.BearerToken);
        Assert.Equal("https://cloud-b", snapshotB.BaseUrl);
        Assert.Equal(snapshotA.SnapshotId + 1, snapshotB.SnapshotId);
    }
}
