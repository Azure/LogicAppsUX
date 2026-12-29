using LogicAppsLanguageServer.Store.DynamicData;

namespace LogicAppsLanguageServer.Tests;

public class DynamicDataStoreTests
{
    [Fact]
    public void Set_NewerSnapshotId_ClearsOlderSnapshotEntries()
    {
        var store = new DynamicDataStore();
        List<DynamicValueItem> oldA = CreateValues("old-a");
        List<DynamicValueItem> oldB = CreateValues("old-b");
        List<DynamicValueItem> current = CreateValues("current");

        store.Set("connector", "operation-a", "connection", oldA, snapshotId: 1);
        store.Set("connector", "operation-b", "connection", oldB, snapshotId: 1);
        store.Set("connector", "operation-c", "connection", current, snapshotId: 2);

        Assert.Equal(2, store.CurrentSnapshotId);
        Assert.Equal(1, store.Count);
        Assert.Null(store.Get("connector", "operation-a", "connection", snapshotId: 1));
        Assert.Null(store.Get("connector", "operation-b", "connection", snapshotId: 1));
        Assert.Same(current, store.Get("connector", "operation-c", "connection", snapshotId: 2));
    }

    [Fact]
    public void Set_StaleLateWrite_IsIgnored()
    {
        var store = new DynamicDataStore();
        List<DynamicValueItem> current = CreateValues("current");
        List<DynamicValueItem> stale = CreateValues("stale");

        store.Set("connector", "current-operation", "connection", current, snapshotId: 2);
        store.Set("connector", "stale-operation", "connection", stale, snapshotId: 1);

        Assert.Null(store.Get("connector", "stale-operation", "connection", snapshotId: 1));
        Assert.Same(current, store.Get("connector", "current-operation", "connection", snapshotId: 2));
    }

    [Fact]
    public void Get_StaleSnapshotId_ReturnsNullWithoutAffectingCurrentSnapshotId()
    {
        var store = new DynamicDataStore();
        List<DynamicValueItem> current = CreateValues("current");

        store.Set("connector", "operation", "connection", current, snapshotId: 2);

        Assert.Null(store.Get("connector", "operation", "connection", snapshotId: 1));
        Assert.Same(current, store.Get("connector", "operation", "connection", snapshotId: 2));
    }

    [Fact]
    public void Get_NewerSnapshotId_ClearsEntriesAndAdvancesSnapshotId()
    {
        var store = new DynamicDataStore();
        store.Set("connector", "operation", "connection", CreateValues("old"), snapshotId: 1);

        Assert.Null(store.Get("connector", "missing", "connection", snapshotId: 2));

        Assert.Equal(2, store.CurrentSnapshotId);
        Assert.Equal(0, store.Count);
        store.Set("connector", "late", "connection", CreateValues("stale"), snapshotId: 1);
        Assert.Equal(0, store.Count);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SnapshotIdAdvance_BlocksStaleWriteUntilClearAndAdvanceAreAtomic(bool advanceWithGet)
    {
        using var snapshotIdCleared = new ManualResetEventSlim();
        using var continueSnapshotIdAdvance = new ManualResetEventSlim();
        var store = new DynamicDataStore(
            timeProvider: null,
            onSnapshotCacheCleared: snapshotId =>
            {
                if (snapshotId == 2)
                {
                    snapshotIdCleared.Set();
                    continueSnapshotIdAdvance.Wait();
                }
            });
        List<DynamicValueItem> stale = CreateValues("stale");
        List<DynamicValueItem> current = CreateValues("current");
        store.Set("connector", "seed", "connection", CreateValues("seed"), snapshotId: 1);

        Task snapshotIdAdvance = Task.Run(() =>
        {
            if (advanceWithGet)
            {
                store.Get("connector", "missing", "connection", snapshotId: 2);
            }
            else
            {
                store.Set("connector", "current", "connection", current, snapshotId: 2);
            }
        });
        Assert.True(await Task.Run(() => snapshotIdCleared.Wait(TimeSpan.FromSeconds(5))));
        Task staleWrite = Task.Run(() => store.Set("connector", "stale", "connection", stale, snapshotId: 1));

        try
        {
            Task completed = await Task.WhenAny(staleWrite, Task.Delay(TimeSpan.FromMilliseconds(250)));
            Assert.NotSame(staleWrite, completed);
        }
        finally
        {
            continueSnapshotIdAdvance.Set();
        }
        await Task.WhenAll(snapshotIdAdvance, staleWrite);

        int expectedCount = advanceWithGet ? 0 : 1;
        Assert.Equal(2, store.CurrentSnapshotId);
        Assert.Equal(expectedCount, store.Count);
        Assert.Null(store.Get("connector", "stale", "connection", snapshotId: 1));
        if (!advanceWithGet)
        {
            Assert.Same(current, store.Get("connector", "current", "connection", snapshotId: 2));
        }
    }

    [Fact]
    public void Clear_PreservesSnapshotIdWatermarkAndRejectsStaleWrites()
    {
        var store = new DynamicDataStore();
        store.Set("connector", "current", "connection", CreateValues("current"), snapshotId: 2);

        store.Clear();
        store.Set("connector", "stale", "connection", CreateValues("stale"), snapshotId: 1);

        Assert.Equal(2, store.CurrentSnapshotId);
        Assert.Equal(0, store.Count);
    }

    [Fact]
    public void ClearConnector_PreservesSnapshotIdWatermarkAndCurrentPeers()
    {
        var store = new DynamicDataStore();
        List<DynamicValueItem> peer = CreateValues("peer");
        store.Set("connector-a", "operation", "connection", CreateValues("removed"), snapshotId: 2);
        store.Set("connector-b", "operation", "connection", peer, snapshotId: 2);

        store.ClearConnector("connector-a");
        store.Set("connector-a", "stale", "connection", CreateValues("stale"), snapshotId: 1);

        Assert.Equal(2, store.CurrentSnapshotId);
        Assert.Equal(1, store.Count);
        Assert.Null(store.Get("connector-a", "operation", "connection", snapshotId: 2));
        Assert.Same(peer, store.Get("connector-b", "operation", "connection", snapshotId: 2));
    }

    [Fact]
    public void Set_SameSnapshotId_PreservesNormalCacheBehavior()
    {
        var store = new DynamicDataStore();
        List<DynamicValueItem> original = CreateValues("original");
        List<DynamicValueItem> replacement = CreateValues("replacement");
        List<DynamicValueItem> peer = CreateValues("peer");

        store.Set("connector", "operation", "connection", original, snapshotId: 7);
        store.Set("connector", "peer-operation", "connection", peer, snapshotId: 7);
        store.Set("connector", "operation", "connection", replacement, snapshotId: 7);

        Assert.Same(replacement, store.Get("connector", "operation", "connection", snapshotId: 7));
        Assert.Same(peer, store.Get("connector", "peer-operation", "connection", snapshotId: 7));
    }

    [Fact]
    public void Get_PreservesFiveMinuteTtlAndDoesNotRefreshOnRead()
    {
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero));
        var store = new DynamicDataStore(clock);
        List<DynamicValueItem> expiring = CreateValues("expiring");
        List<DynamicValueItem> fresh = CreateValues("fresh");

        store.Set("connector", "expiring-operation", "connection", expiring, snapshotId: 3);
        clock.Advance(TimeSpan.FromMinutes(4) + TimeSpan.FromSeconds(59));
        Assert.Same(expiring, store.Get("connector", "expiring-operation", "connection", snapshotId: 3));

        store.Set("connector", "fresh-operation", "connection", fresh, snapshotId: 3);
        clock.Advance(TimeSpan.FromSeconds(1));

        Assert.Null(store.Get("connector", "expiring-operation", "connection", snapshotId: 3));
        Assert.Same(fresh, store.Get("connector", "fresh-operation", "connection", snapshotId: 3));
    }

    private static List<DynamicValueItem> CreateValues(string value)
    {
        return [new DynamicValueItem(value, $"{value}-description")];
    }

    private sealed class ManualTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        private DateTimeOffset currentUtcNow = utcNow;

        public override DateTimeOffset GetUtcNow() => currentUtcNow;

        public void Advance(TimeSpan elapsed)
        {
            currentUtcNow += elapsed;
        }
    }
}
