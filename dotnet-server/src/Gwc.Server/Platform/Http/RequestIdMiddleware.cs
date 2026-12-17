using GermanWorldClub.Api.Http;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Logging;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// Request correlation (FR-047; feature 012, research R10), the port of <c>plugins/00-request-context.ts</c>. Every request's id is a ULID
/// the SERVER generates, always. A client-supplied <c>x-request-id</c> is never adopted as that id (it used to be, which let a client repeat an
/// id, pick one that sorts anywhere, or collide with another request's in <c>audit_log</c>): it is kept as a separate client correlation id,
/// echoed on <c>x-client-request-id</c> and bound into the request's log lines as <c>ClientRequestId</c>. The id is the request's
/// <see cref="HttpContext.TraceIdentifier"/>, is echoed as <c>x-request-id</c>, is on every log line and in every problem body.
/// </summary>
public sealed class RequestIdMiddleware(RequestDelegate next, UlidFactory ids)
{
    public const string RequestHeader = "x-request-id";
    public const string EchoHeader = "x-client-request-id";

    public async Task InvokeAsync(HttpContext context)
    {
        var id = ids.Next();
        context.TraceIdentifier = id;
        context.Features.Set<IRequestIdFeature>(new RequestIdFeature(id));

        var client = ClientIdOf(context);
        // On starting, not now: the exception handler clears the response's headers when it answers, and these must survive it.
        context.Response.OnStarting(static state =>
        {
            var (response, requestId, clientId) = ((HttpResponse, string, string?))state;
            response.Headers[RequestHeader] = requestId;
            // Only when the client sent one: an echo on every response would be a header nobody asked for.
            if (clientId is not null) response.Headers[EchoHeader] = clientId;
            return Task.CompletedTask;
        }, (context.Response, id, client));

        using (RequestLogContext.Bind(id, client))
        {
            await next(context);
        }
    }

    /// <summary>The client's correlation id if it sent exactly one well-formed one, else null. Two headers of the same name are not one id.</summary>
    internal static string? ClientIdOf(HttpContext context)
    {
        var supplied = context.Request.Headers[RequestHeader];
        return supplied.Count == 1 && RequestIds.IsClientRequestId(supplied[0]) ? supplied[0] : null;
    }

    private sealed class RequestIdFeature(string id) : IRequestIdFeature
    {
        public string Id { get; } = id;
    }
}
