using Microsoft.Extensions.Logging;

namespace Gwc.Server.Platform.Cqrs;

/// <summary>Source-generated log messages for the pipeline. Never the request itself: a command carries passwords, codes and tokens.</summary>
internal static partial class CqrsLog
{
    [LoggerMessage(EventId = 1, Level = LogLevel.Information, Message = "CQRS_REQUEST {Request} {Outcome} in {ElapsedMs} ms")]
    public static partial void Completed(ILogger logger, string request, string outcome, double elapsedMs);

    [LoggerMessage(EventId = 2, Level = LogLevel.Warning, Message = "CQRS_NOTIFICATION_FAILED {Notification}: the command had already committed, so the failure changes nothing for the caller")]
    public static partial void NotificationFailed(ILogger logger, string notification, Exception exception);
}
