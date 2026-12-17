using System.Text.Json;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.Extensions.DependencyInjection;

namespace Gwc.Server.Platform.Http.Json;

/// <summary>The one place the HTTP JSON options are set, so production and the tests that check them cannot differ.</summary>
public static class GwcJson
{
    /// <summary>
    /// Replaces the resolver with <see cref="GwcJsonContext"/> (an unregistered response type is a
    /// <see cref="NotSupportedException"/>, which is what makes the context an allow-list) and fixes the timestamp shape. The
    /// converters are added to the options as well as named in the context: a source-generated context used as a resolver of
    /// ANOTHER options object asks that object for a property's converter, so the context's own attribute would not be enough.
    /// </summary>
    public static JsonSerializerOptions Configure(JsonSerializerOptions options)
    {
        options.TypeInfoResolver = GwcJsonContext.Default;
        options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
        options.Converters.Add(new GwcDateTimeConverter());
        options.Converters.Add(new GwcDateTimeOffsetConverter());
        return options;
    }

    public static IServiceCollection AddGwcJson(this IServiceCollection services) =>
        services.ConfigureHttpJsonOptions((Microsoft.AspNetCore.Http.Json.JsonOptions o) => Configure(o.SerializerOptions));
}
