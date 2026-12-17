using System.Globalization;
using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Microsoft.Extensions.Primitives;

namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// What the two stages write. <c>ratelimit-limit/remaining/reset</c> go on EVERY response, success included (FR-042: Node's <c>addHeaders</c>,
/// with <c>enableDraftSpec</c>, spells them without <c>x-</c>); <c>retry-after</c> only on a refusal. When a route spends two buckets, the headers
/// describe the TIGHTER one (the lower remaining), which is the one a client has to wait for.
/// </summary>
public static class RateLimitResponses
{
    private const string ItemKey = "gwc.ratelimit.decisions";

    internal static void Record(HttpContext context, WindowDecision decision)
    {
        if (context.Items[ItemKey] is not State state)
        {
            state = new State(decision);
            context.Items[ItemKey] = state;
            // OnStarting, not at the end of the middleware: a streamed or failing response still carries them, and the exception handler's
            // header reset cannot take them away (they are written as the response starts).
            context.Response.OnStarting(static s =>
            {
                var (response, st) = ((HttpResponse, State))s;
                var d = st.Tightest;
                response.Headers["ratelimit-limit"] = d.Limit.ToString(CultureInfo.InvariantCulture);
                response.Headers["ratelimit-remaining"] = d.Remaining.ToString(CultureInfo.InvariantCulture);
                response.Headers["ratelimit-reset"] = d.ResetSeconds.ToString(CultureInfo.InvariantCulture);
                return Task.CompletedTask;
            }, (context.Response, state));
        }
        else state.Add(decision);
    }

    /// <summary>The <c>rate-limited</c> problem and <c>retry-after</c>, written by whichever stage refused.</summary>
    public static async Task RejectAsync(HttpContext context, WindowDecision decision)
    {
        Record(context, decision);
        context.Response.StatusCode = Problems.RateLimited.Status;
        context.Response.Headers["retry-after"] = new StringValues(decision.ResetSeconds.ToString(CultureInfo.InvariantCulture));
        await Problems.RateLimited.ToResult($"Rate limit exceeded. Retry after {decision.ResetSeconds}s.").ExecuteAsync(context);
    }

    /// <summary>A fail-closed bucket whose store is down: a deliberate 503, never a 500, so it is not recorded as a fault and does not flood the table during the outage it describes.</summary>
    public static async Task RefuseAsync(HttpContext context)
    {
        context.Response.StatusCode = Problems.ServiceUnavailable.Status;
        context.Response.Headers["retry-after"] = "10";
        await Problems.ServiceUnavailable.ToResult().ExecuteAsync(context);
    }

    private sealed class State(WindowDecision first)
    {
        public WindowDecision Tightest { get; private set; } = first;
        public void Add(WindowDecision d) { if (d.Remaining < Tightest.Remaining) Tightest = d; }
    }
}
