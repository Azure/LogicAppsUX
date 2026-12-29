using System.Net;

using Microsoft.Extensions.DependencyInjection;

using OmniSharp.Extensions.LanguageServer.Protocol.Models;

using LogicAppsLanguageServer.Handlers;
using LogicAppsLanguageServer.Handlers.CompletionHandler;
using LogicAppsLanguageServer.Handlers.HoverHandler;
using LogicAppsLanguageServer.Services.Connections;
using LogicAppsLanguageServer.Services.DynamicInvoke;
using LogicAppsLanguageServer.Store.DynamicData;

using ZiggyCreatures.Caching.Fusion;

namespace LogicAppsLanguageServer.Tests;

public class DynamicResponseSnapshotTests
{
    [Fact]
    public async Task CompletionResponseFromPreviousSnapshot_PreservesBaseItemsAndDoesNotCache()
    {
        var options = new DynamicInvokeClientOptions();
        options.UpdateFrom(CreateOptions("token-a"));
        DynamicInvokeClientOptionsSnapshot snapshot = options.CaptureSnapshot();
        var httpHandler = new BlockingHttpMessageHandler();
        using ServiceProvider services = CreateServiceProvider(httpHandler, options);
        DynamicInvokeClient client = services.GetRequiredService<DynamicInvokeClient>();
        var store = new DynamicDataStore();
        var handler = new CompletionHandler(
            null,
            new DocumentBufferStore(),
            new ConnectionsService(),
            client,
            store,
            new NoOpTelemetryService());
        var baseItems = new List<CompletionItem>
        {
            new() { Label = "base-item" },
        };

        Task<List<CompletionItem>> request = handler.FetchAndApplyDynamicValuesAsync(
            baseItems,
            "connector",
            "operation",
            "connection",
            "https://example.test/dynamicInvoke",
            CreatePayload(),
            snapshot,
            commentLine: 0,
            commentChar: 0,
            commentPrefix: " // ",
            CancellationToken.None);
        await httpHandler.RequestStarted.Task;
        options.UpdateFrom(CreateOptions("token-b"));
        httpHandler.ReleaseResponse();
        List<CompletionItem> result = await request;

        Assert.Same(baseItems, result);
        Assert.DoesNotContain(result, item => item.Label == "Stale form");
        Assert.Equal(0, store.Count);
    }

    [Fact]
    public async Task HoverResponseFromPreviousSnapshot_ReturnsNoValuesAndDoesNotCache()
    {
        var options = new DynamicInvokeClientOptions();
        options.UpdateFrom(CreateOptions("token-a"));
        DynamicInvokeClientOptionsSnapshot snapshot = options.CaptureSnapshot();
        var httpHandler = new BlockingHttpMessageHandler();
        using ServiceProvider services = CreateServiceProvider(httpHandler, options);
        DynamicInvokeClient client = services.GetRequiredService<DynamicInvokeClient>();
        var store = new DynamicDataStore();
        var handler = new HoverHandler(
            null,
            new DocumentBufferStore(),
            new ConnectionsService(),
            client,
            store,
            new NoOpTelemetryService());

        Task<IEnumerable<HoverHandlerTypes.ParameterValue>?> request = handler.FetchAndStoreDynamicValuesAsync(
            "connector",
            "operation",
            "connection",
            "https://example.test/dynamicInvoke",
            CreatePayload(),
            snapshot);
        await httpHandler.RequestStarted.Task;
        options.UpdateFrom(CreateOptions("token-b"));
        httpHandler.ReleaseResponse();
        IEnumerable<HoverHandlerTypes.ParameterValue>? result = await request;

        Assert.Null(result);
        Assert.Equal(0, store.Count);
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

    private static HoverHandlerTypes.DynamicInvokePayload CreatePayload()
    {
        return new HoverHandlerTypes.DynamicInvokePayload
        {
            Request = new HoverHandlerTypes.DynamicInvokeRequest
            {
                Method = "GET",
                Path = "/forms",
            },
        };
    }

    private static ServiceProvider CreateServiceProvider(
        HttpMessageHandler handler,
        DynamicInvokeClientOptions options)
    {
        var services = new ServiceCollection();
        services.AddFusionCache();
        services.AddHttpClient("DynamicInvokeClient")
            .ConfigurePrimaryHttpMessageHandler(() => handler);
        services.AddSingleton(options);
        services.AddSingleton<DynamicInvokeClient>();
        return services.BuildServiceProvider();
    }

    private sealed class BlockingHttpMessageHandler : HttpMessageHandler
    {
        private readonly TaskCompletionSource<HttpResponseMessage> response =
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource RequestStarted { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        public void ReleaseResponse()
        {
            response.TrySetResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    """{"response":{"statusCode":"200","body":[{"id":"stale-id","title":"Stale form"}]}}"""),
            });
        }

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            RequestStarted.TrySetResult();
            return await response.Task.WaitAsync(cancellationToken);
        }
    }
}
