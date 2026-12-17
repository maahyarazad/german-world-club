using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.Extensions.DependencyInjection;

namespace Gwc.Server.Tests.Envelope;

/// <summary>A body the test endpoints bind. The server's JSON context REPLACES the resolver (an unregistered type is refused), so a test's own types are added to it for the test host only.</summary>
public sealed record ProbeBody(string Name);

[JsonSerializable(typeof(ProbeBody))]
internal sealed partial class TestJsonContext : JsonSerializerContext;

internal static class TestJson
{
    /// <summary>PostConfigure, so it runs after the server's own <c>Configure</c> has set the resolver.</summary>
    public static IServiceCollection AddTestJson(this IServiceCollection services) =>
        services.PostConfigure<JsonOptions>(static o =>
            o.SerializerOptions.TypeInfoResolver = JsonTypeInfoResolver.Combine(TestJsonContext.Default, o.SerializerOptions.TypeInfoResolver!));
}
