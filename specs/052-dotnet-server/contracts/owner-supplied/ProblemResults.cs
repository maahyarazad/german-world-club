using GermanWorldClub.Shared.Contracts;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;

namespace GermanWorldClub.Api.Http;

/// <summary>
/// Turns a <see cref="Problem"/> into an HTTP response without throwing.
/// Lives in the API project (not the shared library) because it needs ASP.NET Core.
/// </summary>
public static class ProblemResults
{
    /// <summary>For minimal APIs, endpoint filters and exception handlers.</summary>
    public static IResult ToResult(this Problem problem, string? detail = null)
        => new ProblemResult(problem, detail);

    /// <summary>For MVC controllers, whose actions return <see cref="IActionResult"/>.</summary>
    public static IActionResult ToActionResult(this Problem problem, string? detail = null)
        => new ProblemActionResult(problem, detail);
}

internal sealed class ProblemResult(Problem problem, string? detail) : IResult
{
    public Task ExecuteAsync(HttpContext httpContext)
    {
        httpContext.Response.StatusCode = problem.Status;

        // application/problem+json is the RFC 9457 media type. ProblemResponse carries
        // its own JsonPropertyName attributes, so the wire shape does not depend on
        // the app's JSON naming policy.
        return httpContext.Response.WriteAsJsonAsync(
            problem.ToResponse(detail, httpContext.Request.Path.Value),
            options: null,
            contentType: "application/problem+json",
            cancellationToken: httpContext.RequestAborted);
    }
}

internal sealed class ProblemActionResult(Problem problem, string? detail) : IActionResult
{
    public Task ExecuteResultAsync(ActionContext context)
        => new ProblemResult(problem, detail).ExecuteAsync(context.HttpContext);
}
