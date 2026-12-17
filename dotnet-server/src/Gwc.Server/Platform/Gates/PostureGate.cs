using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Http.Json;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;

namespace Gwc.Server.Platform.Gates;

/// <summary>
/// Principle II: every route says who may call it, or the server does not start. Before <c>app.Run()</c> every endpoint is enumerated and refused if it has no
/// <see cref="PostureMetadata"/>, naming <c>METHOD /pattern</c>. Making a route public is an affirmative act that shows up in a diff (<c>Posture.Public()</c>), and
/// an omission is a boot failure and not a quiet default. It also applies the rules of <c>validateAuthConfig</c> (<c>11-rbac.ts</c>) to what was declared, and a
/// check Node did not need: the response allow-list is a source-generated JSON context that REPLACES the default resolver, so a body or response type missing from
/// it is a 500 at the first request and never an error at start. Here it is an error at start.
/// <para>
/// A third-party or framework <c>Map*</c> (the OpenAPI document, static files) declares nothing itself. It is registered inside a group that declares its posture
/// once, and a group-level filter enforces it, because a bare registration would otherwise be an unguarded route (CLAUDE.md, "A third-party plugin's routes are still your routes").
/// </para>
/// </summary>
public static class PostureGate
{
    public static IReadOnlyList<string> Problems(IEnumerable<Endpoint> endpoints, System.Text.Json.JsonSerializerOptions? json = null)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        var problems = new List<string>();
        foreach (var endpoint in endpoints)
        {
            var name = Describe(endpoint);
            var posture = endpoint.Metadata.GetMetadata<PostureMetadata>();
            if (posture is null)
            {
                problems.Add($"{name} declares no access posture (say Posture.Public() if it is meant to be public)");
                continue;
            }

            foreach (var problem in posture.Validate()) problems.Add($"{name}: {problem}");
            if (endpoint.Metadata.GetMetadata<RouteClassMetadata>() is null) problems.Add($"{name} declares no route class (a deadline)");
            problems.AddRange(UnregisteredJsonTypes(endpoint, json ?? GwcJsonContext.Default.Options).Select(type => $"{name}: {type} is not registered in GwcJsonContext, so it cannot be read or written (a 500 at the first request)"));
        }
        return problems;
    }

    /// <exception cref="BootRefusedException">Naming every offending endpoint.</exception>
    public static void Verify(IEnumerable<Endpoint> endpoints, System.Text.Json.JsonSerializerOptions? json = null)
    {
        var problems = Problems(endpoints, json);
        if (problems.Count > 0) throw new BootRefusedException("PostureGate", problems);
    }

    public static void Verify(WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        // The application's own data sources, not the DI-registered composite: that one is only joined to them when the host starts, which is after this gate.
        Verify(((IEndpointRouteBuilder)app).DataSources.SelectMany(static d => d.Endpoints),
            app.Services.GetRequiredService<Microsoft.Extensions.Options.IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions>>().Value.SerializerOptions);
    }

    /// <summary>The JSON types an endpoint reads or writes that the context does not know. An <c>IResult</c> carries no type, so nothing is asked of it.</summary>
    private static IEnumerable<string> UnregisteredJsonTypes(Endpoint endpoint, System.Text.Json.JsonSerializerOptions json)
    {
        var types = new HashSet<Type>();
        foreach (var produces in endpoint.Metadata.GetOrderedMetadata<IProducesResponseTypeMetadata>())
            if (produces.Type is { } t && t != typeof(void) && !t.IsAssignableTo(typeof(IResult))) types.Add(t);
        foreach (var accepts in endpoint.Metadata.GetOrderedMetadata<IAcceptsMetadata>())
            if (accepts.RequestType is { } t && accepts.ContentTypes.Any(static c => c.Contains("json", StringComparison.OrdinalIgnoreCase))) types.Add(t);

        foreach (var type in types)
            if (json.GetTypeInfo(type) is null) yield return type.FullName ?? type.Name;
    }

    private static string Describe(Endpoint endpoint)
    {
        var methods = endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods;
        var verb = methods is { Count: > 0 } ? string.Join(",", methods) : "ANY";
        var pattern = (endpoint as RouteEndpoint)?.RoutePattern.RawText ?? endpoint.DisplayName ?? "(unnamed)";
        return $"{verb} {pattern}";
    }
}
