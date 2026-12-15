using LogicAppsLanguageServer.Services.Connections;

namespace LogicAppsLanguageServer.Tests;

public class ConnectionsServiceTests
{
    [Fact]
    public void InitializationConfiguration_IsAvailableToHandlers()
    {
        var service = new ConnectionsService();
        ConnectionsConfig initializationConfig = CreateConfig("initialized");

        service.UpdateConnections(initializationConfig);

        Assert.Same(initializationConfig, service.GetConnections());
        Assert.Equal(1, service.GetConnectionCount());
    }

    [Fact]
    public void NotificationConfiguration_ReplacesInitializationConfiguration()
    {
        var service = new ConnectionsService();
        service.UpdateConnections(CreateConfig("initialized"));
        ConnectionsConfig notificationConfig = CreateConfig("notification-one", "notification-two");

        service.UpdateConnections(notificationConfig);

        Assert.Same(notificationConfig, service.GetConnections());
        Assert.Equal(2, service.GetConnectionCount());
    }

    [Fact]
    public void NullNotification_ClearsConfiguration()
    {
        var service = new ConnectionsService();
        service.UpdateConnections(CreateConfig("initialized"));

        service.UpdateConnections(null);

        Assert.Null(service.GetConnections());
        Assert.Equal(0, service.GetConnectionCount());
    }

    private static ConnectionsConfig CreateConfig(params string[] connectionNames)
    {
        return new ConnectionsConfig
        {
            ManagedApiConnections = connectionNames.ToDictionary(
                connectionName => connectionName,
                _ => new ManagedApiConnection()),
        };
    }
}
