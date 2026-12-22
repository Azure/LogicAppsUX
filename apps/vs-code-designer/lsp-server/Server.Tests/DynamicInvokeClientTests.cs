using System.Net;
using System.Net.Http.Json;

using Microsoft.Extensions.DependencyInjection;

using LogicAppsLanguageServer.Services.DynamicInvoke;

using ZiggyCreatures.Caching.Fusion;

namespace LogicAppsLanguageServer.Tests;

public class DynamicInvokeClientTests
{
    [Fact]
    public async Task GetAsync_ExpiredEntryAndHttpFailure_ReturnsStaleValue()
    {
        const string url = "https://example.test/data";
        var handler = new SequenceHttpMessageHandler(
            new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("cached-value"),
            },
            new HttpResponseMessage(HttpStatusCode.InternalServerError));
        using ServiceProvider serviceProvider = CreateServiceProvider(handler);
        DynamicInvokeClient service = serviceProvider.GetRequiredService<DynamicInvokeClient>();
        IFusionCache cache = serviceProvider.GetRequiredService<IFusionCache>();

        Assert.Equal("cached-value", await service.GetAsync(url));
        await cache.ExpireAsync($"GET:0:{url}");

        Assert.Equal("cached-value", await service.GetAsync(url));
    }

    [Fact]
    public async Task GetAsync_ConfigurationChange_UsesANewCacheSnapshotId()
    {
        const string url = "https://example.test/data";
        var options = new DynamicInvokeClientOptions();
        options.UpdateFrom(CreateOptions("token-a"));
        var handler = new SequenceHttpMessageHandler(
            new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("snapshot-a") },
            new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("snapshot-b") });
        using ServiceProvider serviceProvider = CreateServiceProvider(handler, options);
        DynamicInvokeClient service = serviceProvider.GetRequiredService<DynamicInvokeClient>();

        Assert.Equal("snapshot-a", await service.GetAsync(url));
        options.UpdateFrom(CreateOptions("token-a"));
        Assert.Equal("snapshot-a", await service.GetAsync(url));
        options.UpdateFrom(CreateOptions("token-b"));
        Assert.Equal("snapshot-b", await service.GetAsync(url));
    }

    [Fact]
    public async Task PostJsonAsync_ProvidedSnapshotControlsAuthorizationAndCacheSnapshotId()
    {
        const string url = "https://example.test/dynamicInvoke";
        var options = new DynamicInvokeClientOptions();
        options.UpdateFrom(CreateOptions("token-a"));
        DynamicInvokeClientOptionsSnapshot snapshotA = options.CaptureSnapshot();
        options.UpdateFrom(CreateOptions("token-b"));
        DynamicInvokeClientOptionsSnapshot snapshotB = options.CaptureSnapshot();
        var handler = new AuthorizationEchoHandler();
        using ServiceProvider serviceProvider = CreateServiceProvider(handler, options);
        DynamicInvokeClient service = serviceProvider.GetRequiredService<DynamicInvokeClient>();
        var payload = new { request = "same-payload" };

        EchoResponse? first = await service.PostJsonAsync<EchoResponse>(url, payload, snapshotA);
        EchoResponse? second = await service.PostJsonAsync<EchoResponse>(url, payload, snapshotB);

        Assert.Equal("token-a", first?.Token);
        Assert.Equal("token-b", second?.Token);
        Assert.Equal(["token-a", "token-b"], handler.Tokens);
    }

    private static DynamicInvokeClientOptions CreateOptions(string token)
    {
        return new DynamicInvokeClientOptions
        {
            BaseUrl = "https://management.azure.com",
            BearerToken = $"Bearer {token}",
            ResourceGroup = "resource-group",
            SubscriptionId = "subscription-id",
        };
    }

    private static ServiceProvider CreateServiceProvider(
        HttpMessageHandler handler,
        DynamicInvokeClientOptions? options = null)
    {
        var services = new ServiceCollection();
        services.AddFusionCache();
        services.AddHttpClient("DynamicInvokeClient")
            .ConfigurePrimaryHttpMessageHandler(() => handler);
        services.AddSingleton(options ?? new DynamicInvokeClientOptions());
        services.AddSingleton<DynamicInvokeClient>();
        return services.BuildServiceProvider();
    }

    private sealed record EchoResponse(string? Token);

    private sealed class AuthorizationEchoHandler : HttpMessageHandler
    {
        public List<string?> Tokens { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            string? token = request.Headers.Authorization?.Parameter;
            Tokens.Add(token);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = JsonContent.Create(new EchoResponse(token)),
            });
        }
    }

    private sealed class SequenceHttpMessageHandler(params HttpResponseMessage[] responses) : HttpMessageHandler
    {
        private readonly Queue<HttpResponseMessage> responses = new(responses);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            return Task.FromResult(responses.Dequeue());
        }
    }
}
