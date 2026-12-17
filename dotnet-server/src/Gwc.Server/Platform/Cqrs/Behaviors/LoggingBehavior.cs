using DispatchR.Abstractions.Send;
using Microsoft.Extensions.Logging;

namespace Gwc.Server.Platform.Cqrs.Behaviors;

/// <summary>
/// Outermost: times the whole pipeline and says how it ended. Logs the request's TYPE and the outcome (<c>ok</c>, the problem type,
/// or <c>fault</c>), never its content. A fault is rethrown untouched; the error handler records it, so logging it here too would
/// write every fault twice.
/// </summary>
public sealed class LoggingBehavior<TRequest, TResponse>(ILogger<LoggingBehavior<TRequest, TResponse>> logger, TimeProvider time)
    : IPipelineBehavior<TRequest, ValueTask<TResponse>>
    where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>
{
    public required IRequestHandler<TRequest, ValueTask<TResponse>> NextPipeline { get; set; }

    public async ValueTask<TResponse> Handle(TRequest request, CancellationToken cancellationToken)
    {
        var started = time.GetTimestamp();
        var outcome = "fault";
        try
        {
            var response = await NextPipeline.Handle(request, cancellationToken);
            outcome = response is IResultOutcome { IsFailure: true } failed ? failed.ProblemType ?? "refused" : "ok";
            return response;
        }
        finally
        {
            if (logger.IsEnabled(LogLevel.Information))
                CqrsLog.Completed(logger, typeof(TRequest).Name, outcome, time.GetElapsedTime(started).TotalMilliseconds);
        }
    }
}
