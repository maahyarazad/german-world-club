using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Gwc.Server.Tests.Rdg;

// SPIKE S1 (T029): shapes that RAISE NO DIAGNOSTIC and may still not be compiled. Kept in their own file so the
// "every call is intercepted" test on SpikeEndpoints.cs stays strict, and a test below records what the generator does with these.
public static class SpikeUnsupported
{
    public static void Map(WebApplication app)
    {
        RequestDelegate asRequestDelegate = context => context.Response.WriteAsync("rd");
        app.MapGet("/unsupported/request-delegate", asRequestDelegate);
    }
}
