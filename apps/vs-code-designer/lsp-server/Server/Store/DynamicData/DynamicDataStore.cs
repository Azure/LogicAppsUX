using System.Collections.Concurrent;

namespace LogicAppsLanguageServer.Store.DynamicData;

/// <summary>
/// Dynamic data slice of the LSP store.
/// Manages dynamic values across LSP handlers (HoverHandler, CompletionHandler).
/// This allows handlers to share fetched dynamic values without making duplicate API calls.
/// </summary>
public class DynamicDataStore
{
    /// <summary>
    /// Cache key format: "{connector}:{operation}:{connectionName}"
    /// Value: List of dynamic value items (with id, title, etc.)
    /// </summary>
    private readonly ConcurrentDictionary<string, DynamicValuesCacheEntry> cache = new();
    private readonly object cacheLock = new();
    private readonly Action<long>? onSnapshotCacheCleared;
    private readonly TimeProvider timeProvider;
    private long currentSnapshotId;

    public DynamicDataStore(TimeProvider? timeProvider = null)
        : this(timeProvider, null)
    {
    }

    internal DynamicDataStore(TimeProvider? timeProvider, Action<long>? onSnapshotCacheCleared)
    {
        this.timeProvider = timeProvider ?? TimeProvider.System;
        this.onSnapshotCacheCleared = onSnapshotCacheCleared;
    }

    internal int Count
    {
        get
        {
            lock (cacheLock)
            {
                return cache.Count;
            }
        }
    }

    internal long CurrentSnapshotId
    {
        get
        {
            lock (cacheLock)
            {
                return currentSnapshotId;
            }
        }
    }

    /// <summary>
    /// Stores dynamic values for a specific operation.
    /// </summary>
    /// <param name="connector">The connector identifier.</param>
    /// <param name="operation">The operation name.</param>
    /// <param name="connectionName">The connection name.</param>
    /// <param name="values">The list of dynamic value items to store.</param>
    public void Set(string connector, string operation, string connectionName, List<DynamicValueItem> values, long snapshotId = 0)
    {
        lock (cacheLock)
        {
            if (snapshotId < currentSnapshotId)
            {
                return;
            }

            AdvanceSnapshotId(snapshotId);
            string key = BuildKey(connector, operation, connectionName, snapshotId);
            cache[key] = new DynamicValuesCacheEntry
            {
                Values = values,
                Timestamp = timeProvider.GetUtcNow().UtcDateTime,
            };
        }
    }

    /// <summary>
    /// Retrieves dynamic values for a specific operation.
    /// </summary>
    /// <param name="connector">The connector identifier.</param>
    /// <param name="operation">The operation name.</param>
    /// <param name="connectionName">The connection name.</param>
    /// <returns>A list of dynamic value items if found and not expired; otherwise, null.</returns>
    public List<DynamicValueItem>? Get(string connector, string operation, string connectionName, long snapshotId = 0)
    {
        lock (cacheLock)
        {
            if (snapshotId < currentSnapshotId)
            {
                return null;
            }

            AdvanceSnapshotId(snapshotId);
            string key = BuildKey(connector, operation, connectionName, snapshotId);
            if (cache.TryGetValue(key, out DynamicValuesCacheEntry? entry))
            {
                TimeSpan age = timeProvider.GetUtcNow().UtcDateTime - entry.Timestamp;
                if (age.TotalMinutes < 5)
                {
                    return entry.Values;
                }

                cache.TryRemove(key, out _);
            }

            return null;
        }
    }

    /// <summary>
    /// Clears all cached dynamic values.
    /// </summary>
    public void Clear()
    {
        lock (cacheLock)
        {
            cache.Clear();
        }
        Console.Error.WriteLine("[DynamicDataStore] Cleared all cached values");
    }

    /// <summary>
    /// Clears cached values for a specific connector.
    /// </summary>
    /// <param name="connector">The connector identifier.</param>
    public void ClearConnector(string connector)
    {
        lock (cacheLock)
        {
            var keysToRemove = cache.Keys.Where(k => k.StartsWith($"{connector}:", StringComparison.OrdinalIgnoreCase)).ToList();
            foreach (string? key in keysToRemove)
            {
                cache.TryRemove(key, out _);
            }
        }
    }

    private void AdvanceSnapshotId(long snapshotId)
    {
        if (snapshotId <= currentSnapshotId)
        {
            return;
        }

        cache.Clear();
        onSnapshotCacheCleared?.Invoke(snapshotId);
        currentSnapshotId = snapshotId;
    }

    private static string BuildKey(string connector, string operation, string connectionName, long snapshotId)
    {
        return $"{connector.ToLowerInvariant()}:{operation.ToLowerInvariant()}:{connectionName}:{snapshotId}";
    }
}
