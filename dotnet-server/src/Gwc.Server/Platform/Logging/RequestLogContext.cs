using Serilog.Core;
using Serilog.Events;

namespace Gwc.Server.Platform.Logging;

/// <summary>
/// The request id and the client's correlation id for whatever is running on this async flow, put on every log event by
/// <see cref="RequestLogContextEnricher"/>. It is an enricher and not <c>LogContext.PushProperty</c> because the host's own log scope
/// already carries a <c>RequestId</c> (Kestrel's connection-local one, <c>0HN…:00000001</c>), the first value to reach an event wins, and
/// that one is not the id the response echoes and every problem body carries. An enricher overwrites it.
/// </summary>
public static class RequestLogContext
{
    private static readonly AsyncLocal<(string RequestId, string? ClientRequestId)?> Current = new();

    /// <summary>Binds the ids for the duration of the returned scope. Disposing it restores the previous binding (nested requests do not occur, but a test's do).</summary>
    public static IDisposable Bind(string requestId, string? clientRequestId)
    {
        var previous = Current.Value;
        Current.Value = (requestId, clientRequestId);
        return new Restore(previous);
    }

    internal static (string RequestId, string? ClientRequestId)? Value => Current.Value;

    private sealed class Restore((string RequestId, string? ClientRequestId)? previous) : IDisposable
    {
        public void Dispose() => Current.Value = previous;
    }
}

/// <summary>Adds <c>RequestId</c> (and <c>ClientRequestId</c> when the client sent one) to every event written while a request is bound.</summary>
public sealed class RequestLogContextEnricher : ILogEventEnricher
{
    public void Enrich(LogEvent logEvent, ILogEventPropertyFactory propertyFactory)
    {
        ArgumentNullException.ThrowIfNull(logEvent);
        if (RequestLogContext.Value is not { } ids) return;
        logEvent.AddOrUpdateProperty(new LogEventProperty("RequestId", new ScalarValue(ids.RequestId)));
        if (ids.ClientRequestId is not null)
            logEvent.AddOrUpdateProperty(new LogEventProperty("ClientRequestId", new ScalarValue(ids.ClientRequestId)));
    }
}
