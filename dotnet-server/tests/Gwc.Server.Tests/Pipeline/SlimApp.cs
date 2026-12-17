using Gwc.Server.Platform.Config;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

namespace Gwc.Server.Tests.Envelope;

/// <summary>A built application with the server's own options and nothing else: enough for <c>Pipeline.Build</c>, which reads them to decide which slots apply.</summary>
internal static class SlimApp
{
    public static WebApplication Build(string? trustProxy = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Services.AddSingleton(GwcOptions.Parse(name => name switch
        {
            "DATABASE_URL" => "postgres://gwc_test:gwc_test@127.0.0.1:1/gwc_test",
            "TRUST_PROXY" => trustProxy,
            _ => null,
        }));
        return builder.Build();
    }
}
