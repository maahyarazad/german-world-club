using FluentValidation;
using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Platform.Http;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Logging;
using Microsoft.Net.Http.Headers;

namespace Gwc.Server.Platform.Errors;

/// <summary>
/// One error envelope for every route (FR-049, FR-017): the port of <c>plugins/14-error-handler.ts</c>. <c>detail</c> never leaks internals: a
/// failed query is "An internal error occurred." plus the request id, with the real cause in the log and, for an unexpected fault, in
/// <c>server_faults</c>.
/// <para>
/// Why the status is set here and not left to the middleware: .NET 10's exception handler resets the response to 500 before it calls a handler,
/// and a <see cref="BadHttpRequestException"/> does not carry its own status into that. Every answer below says its status explicitly.
/// </para>
/// </summary>
public sealed class ProblemExceptionHandler(ServerFaultRecorder faults, ILogger<ProblemExceptionHandler> logger) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext context, Exception exception, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(exception);

        // A caller that went away cannot be answered, and is not a fault: nothing to write, nothing to record.
        if (exception is OperationCanceledException && context.RequestAborted.IsCancellationRequested)
        {
            logger.LogDebug("REQUEST_ABORTED the client closed the connection before the answer");
            return true;
        }

        var (response, detail) = Classify(exception);
        if (response.Type == Problems.Internal.Type)
        {
            // Not awaited, on purpose (FR-004): the answer must not wait on, or be changed by, the database, which is often the very thing
            // that failed. The recorder never throws; discarding the task only says so. The framework logs the exception itself (5xx are
            // not suppressed in ErrorsModule), so this does not log it a second time.
            _ = faults.Record(FaultOf(context, exception, response.Status));
        }
        else
        {
            logger.LogWarning("REQUEST_REJECTED {Status} {Type}", response.Status, response.Type);
        }

        // The status is set before the body is written: see the remarks.
        context.Response.StatusCode = response.Status;
        await response.ToResult(detail).ExecuteAsync(context);
        return true;
    }

    /// <summary>Port of <c>problemFor</c> and <c>detailFor</c>. A null detail lets the writer fall back to the title, as Node does.</summary>
    public static (ProblemResponse Response, string? Detail) Classify(Exception exception) => exception switch
    {
        ValidationException invalid => (Validation(invalid), null),
        BadHttpRequestException bad => (ForStatus(bad.StatusCode), null),
        // A dependency that is down, timed out or has its breaker open: a deliberate 503 with its own type, never the generic INTERNAL (so it is not recorded as a fault).
        Resilience.DependencyUnavailableException => (new ProblemResponse(Problems.ServiceUnavailable), null),
        // A body that is not the JSON it said it was, when no framework wrapper turned it into a BadHttpRequestException.
        System.Text.Json.JsonException => (ForStatus(StatusCodes.Status400BadRequest), null),
        _ => (new ProblemResponse(Problems.Internal), null),
    };

    /// <summary>
    /// The catalogue entry for a bare HTTP status, exactly as Node chooses it. A 4xx with no entry of its own is a <c>conflict</c> carrying the
    /// status and the standard reason phrase as its title: Node used the framework's message there, which in .NET names parameter and type
    /// names, so the phrase is used instead and nothing internal is read out.
    /// </summary>
    public static ProblemResponse ForStatus(int status) => status switch
    {
        404 => new ProblemResponse(Problems.NotFound),
        429 => new ProblemResponse(Problems.RateLimited),
        401 => new ProblemResponse(Problems.Unauthenticated),
        403 => new ProblemResponse(Problems.InsufficientPermission),
        413 => new ProblemResponse(Problems.MediaTooLarge),
        503 => new ProblemResponse(Problems.ServiceUnavailable),
        >= 400 and < 500 => new ProblemResponse(Problems.Conflict with { Title = Microsoft.AspNetCore.WebUtilities.ReasonPhrases.GetReasonPhrase(status) is { Length: > 0 } phrase ? phrase : "Request error", Status = status }),
        _ => new ProblemResponse(Problems.Internal),
    };

    private static ProblemResponse Validation(ValidationException invalid)
    {
        var errors = invalid.Errors.Select(static e => new FieldError(PathOf(e.PropertyName), e.ErrorMessage)).ToArray();
        // A number that is not a mobile that exists is its own refusal (feature 031), so a client can show it on the number field.
        return errors.Any(static e => e.Path == "mobile") ? ValidationProblemResponse.InvalidMobile(errors) : ValidationProblemResponse.Failed(errors);
    }

    private static string PathOf(string property) => string.IsNullOrEmpty(property) ? "(body)" : char.ToLowerInvariant(property[0]) + property[1..];

    private static ServerFaultInput FaultOf(HttpContext context, Exception exception, int status) => new(
        RequestId: context.TraceIdentifier,
        ClientRequestId: RequestIdMiddleware.ClientIdOf(context),
        Method: context.Request.Method,
        // The pattern, never the URL: no path values, no query string. The exception middleware CLEARS the matched endpoint before it calls a
        // handler, so the one the request was routed to is read from the feature it keeps for exactly this.
        Route: (context.Features.Get<IExceptionHandlerFeature>()?.Endpoint as RouteEndpoint)?.RoutePattern.RawText,
        Status: status,
        ErrorName: exception.GetType().Name,
        ErrorCode: CodeOf(exception),
        Message: exception.Message,
        Stack: exception.StackTrace,
        PrincipalKind: context.Features.Get<IPrincipalFeature>()?.Principal.KindName,
        PrincipalId: context.Features.Get<IPrincipalFeature>()?.Principal.Id.ToString());

    /// <summary>A short machine code where the exception has one: a PostgreSQL SQLSTATE or a socket error. Never a driver's detail text, which echoes values.</summary>
    private static string? CodeOf(Exception exception) => exception switch
    {
        Npgsql.PostgresException pg => pg.SqlState,
        System.Net.Sockets.SocketException socket => socket.SocketErrorCode.ToString(),
        _ => null,
    };
}
