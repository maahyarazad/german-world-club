using GermanWorldClub.Api.Http;
using GermanWorldClub.Shared.Contracts;
using Microsoft.AspNetCore.Diagnostics;

namespace Gwc.Server.Platform.Errors;

public static class ErrorsModule
{
    public static IServiceCollection AddGwcErrors(this IServiceCollection services)
    {
        services.AddSingleton<ServerFaultRecorder>();
        services.AddSingleton<IErrorPageWriter, ErrorPageWriter>();
        services.AddExceptionHandler<ProblemExceptionHandler>();
        // A malformed or missing body is an exception to OUR handler in every environment, not a framework-written 400 with its own body.
        services.ConfigureHttpJsonOptions(static _ => { });
        services.Configure<Microsoft.AspNetCore.Http.Json.JsonOptions>(static _ => { });
        services.Configure<Microsoft.AspNetCore.Routing.RouteHandlerOptions>(static o => o.ThrowOnBadRequest = true);
        return services;
    }

    /// <summary>Slots 4 and 4b of the pipeline: exceptions become problems, and a bodiless 4xx/5xx from anywhere downstream becomes one too.</summary>
    public static WebApplication UseGwcErrors(this WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        app.UseExceptionHandler(new ExceptionHandlerOptions
        {
            // Only reached if our own handler declined or threw: still a problem, never an HTML page or an empty 500.
            ExceptionHandler = static context => Problems.Internal.ToResult().ExecuteAsync(context),
            // A client's mistake (a malformed body, an oversize upload) is a 4xx we answered, not a server fault, so it does not also log an
            // error with a stack trace. A 5xx keeps the framework's own diagnostics: that line is the log entry for the fault.
            SuppressDiagnosticsCallback = static context => context.HttpContext.Response.StatusCode < 500,
        });
        app.UseGwcStatusPages();
        return app;
    }
}
