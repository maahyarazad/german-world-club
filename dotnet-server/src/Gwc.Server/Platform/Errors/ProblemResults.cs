// Writes a ProblemResponse. Minimal APIs only: nothing here is an MVC type (NoMvcTests).
using System.Text.Json;
using GermanWorldClub.Shared.Contracts;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace GermanWorldClub.Api.Http
{
    /// <summary>Set by the request-id middleware (T056); read when a problem is written.</summary>
    public interface IRequestIdFeature { string Id { get; } }

    /// <summary>
    /// Implemented in Platform/Errors (T059, the port of modules/public/templates/error-page.ts) and registered at
    /// start-up. Absent, as in a unit test: every error is JSON.
    /// </summary>
    public interface IErrorPageWriter
    {
        Task WriteAsync(HttpContext context, int status, string title, string? requestId);
    }

    /// <summary>
    /// Node answers in two body families. <b>Envelope</b> is the error handler, the not-found handler and
    /// load shedding. <b>Inline</b> is a controller that builds the body by hand (marketplace, messaging,
    /// RAG): <c>application/json</c>, no <c>requestId</c>, <c>instance</c> keeps the query string, and
    /// <c>detail</c> is present only when the call site gave one. Inline exists so parity can be exact;
    /// unifying it is a decision for node-drift-notes.md, not a quiet change.
    /// </summary>
    public enum ProblemStyle { Envelope, Inline }

    public readonly record struct ProblemOptions(
        ProblemStyle Style = ProblemStyle.Envelope,
        int? RetryAfterSeconds = null,
        bool VerbatimDetail = false);

    public static class ProblemResults
    {
        /// <summary>A problem with nothing to add.</summary>
        public static IResult ToResult(this Problem problem, string? detail = null, ProblemOptions options = default)
            => new ProblemResult(new ProblemResponse(problem), detail, options);

        /// <summary>A problem that carries typed data. The catalogue entry comes from the record itself.</summary>
        public static IResult ToResult(this ProblemResponse response, string? detail = null, ProblemOptions options = default)
            => new ProblemResult(response, detail, options);
    }

    internal sealed class ProblemResult(ProblemResponse body, string? detail, ProblemOptions options) : IResult
    {
        public async Task ExecuteAsync(HttpContext httpContext)
        {
            var inline = options.Style == ProblemStyle.Inline;
            var raw = httpContext.Features.Get<IHttpRequestFeature>()?.RawTarget ?? httpContext.Request.Path.Value ?? "/";
            var q = raw.IndexOf('?');
            var requestId = httpContext.Features.Get<IRequestIdFeature>()?.Id;

            // Node's detailFor: a 5xx never leaks; a 4xx is the raiser's text, else the type's own default, else the title.
            var shownDetail = inline ? detail ?? body.Detail
                : body.Status >= 500 && !options.VerbatimDetail ? "An internal error occurred."
                : detail ?? body.Detail ?? body.Title;

            var final = body with
            {
                Detail = shownDetail,
                // request.url.split('?')[0] on the envelope; request.url on a hand-built body. Raw: still encoded.
                Instance = inline || q < 0 ? raw : raw[..q],
                RequestId = inline ? null : requestId,
            };

            var response = httpContext.Response;
            response.StatusCode = final.Status;
            if (options.RetryAfterSeconds is { } seconds)
                response.Headers.RetryAfter = seconds.ToString(System.Globalization.CultureInfo.InvariantCulture);

            // Node's wantsHtml: the envelope answers a browser's navigation with the club's error page.
            if (!inline && WantsHtml(httpContext) && httpContext.RequestServices.GetService<IErrorPageWriter>() is { } page)
            {
                await page.WriteAsync(httpContext, final.Status, final.Title, requestId);
                return;
            }

            // The RUNTIME type is written, so a subtype's members land in the same object, and the type must be
            // in GwcJsonContext. That is an error only if the context REPLACES the resolver (see the file header).
            await response.WriteAsJsonAsync(final, final.GetType(), (JsonSerializerOptions?)null,
                inline ? "application/json; charset=utf-8" : "application/problem+json; charset=utf-8",
                httpContext.RequestAborted);
        }

        private static bool WantsHtml(HttpContext c)
            => c.Request.Headers.Accept.ToString().Contains("text/html", StringComparison.Ordinal)
               && !(c.Request.Path.Value ?? "").StartsWith("/api", StringComparison.Ordinal);
    }
}
