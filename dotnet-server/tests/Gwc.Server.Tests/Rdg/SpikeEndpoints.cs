using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Http;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;

namespace Gwc.Server.Tests.Rdg;

// SPIKE S1 (T029). Each endpoint is one pattern the slices will use or might be tempted to use. They are mapped by
// RdgCoverageTests and checked against the files the Request Delegate Generator emitted. Keep each Map* call on its own
// line and the name of its pattern in the route, so the generated files can be matched to it.

public sealed record SpikeBody(string Name);

public interface ISpikeService { string Hello(); }

public sealed class SpikeService : ISpikeService { public string Hello() => "hello"; }

public static class SpikeEndpoints
{
    private static readonly RouteClass Class = new() { Name = "member-read" };

    /// <summary>Mapped by the test on a plain WebApplication.</summary>
    public static void Map(WebApplication app)
    {
        var group = app.MapGroup("/spike");

        group.MapGet("/group-get", () => "group-get");                                         // MapGroup + MapGet, a static-able lambda
        group.MapSlicePost();                                                                  // an extension method wrapping a literal MapPost
        group.MapGet("/method-group", MethodGroupHandler).Declare(Posture.Public(), Class);    // a method group with [FromServices] and a token
        group.MapPost("/body", BodyHandler).Declare(Posture.Public(), Class);                  // [FromBody] + [FromServices] + CancellationToken
        group.MapMethods("/map-methods-head", ["HEAD"], () => Results.Ok());                   // an explicit HEAD
        group.MapMethods("/map-methods-two", ["GET", "HEAD"], () => "two");                    // several verbs
        group.Map("/any-method", () => "any");                                                 // every verb
        group.MapGet("/value-task", ValueTaskHandler);                                         // the slice shape: ValueTask<IResult>
        group.MapDelete("/delete", () => Results.NoContent());
        group.MapPut("/put", (SpikeBody body) => body.Name);
        group.MapPatch("/patch", (SpikeBody body) => body.Name);
    }

    /// <summary>The slice convention (slice-conventions.md section 3): an extension method with a literal Map call inside.</summary>
    public static RouteHandlerBuilder MapSlicePost(this RouteGroupBuilder group) =>
        group.MapPost("/slice-post", SlicePostHandler).Declare(Posture.Public(), Class);

    private static string MethodGroupHandler([FromServices] ISpikeService service, CancellationToken ct) => service.Hello();

    private static string BodyHandler([FromBody] SpikeBody body, [FromServices] ISpikeService service, CancellationToken ct) => body.Name + service.Hello();

    private static string SlicePostHandler(SpikeBody body) => body.Name;

    private static ValueTask<IResult> ValueTaskHandler(CancellationToken ct) => ValueTask.FromResult(Results.Ok("vt"));
}
