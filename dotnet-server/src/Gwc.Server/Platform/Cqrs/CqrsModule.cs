using DispatchR.Configuration;
using DispatchR.Extensions;
using FluentValidation;
using Gwc.Server.Platform.Cqrs.Behaviors;
using Microsoft.Extensions.DependencyInjection;

namespace Gwc.Server.Platform.Cqrs;

public static class CqrsModule
{
    /// <summary>
    /// Registers DispatchR over this assembly, the three behaviours in their fixed order (the first is the OUTERMOST: logging, then
    /// validation, then the transaction), the FluentValidation validators of every slice, and the notification queue.
    /// </summary>
    /// <param name="configure">Applied last. Tests add their own assembly and <c>IncludeHandlers</c> here; production passes nothing.</param>
    public static IServiceCollection AddCqrs(this IServiceCollection services, Action<ConfigurationOptions>? configure = null)
    {
        services.AddScoped<PendingNotifications>();
        services.AddValidatorsFromAssembly(typeof(CqrsModule).Assembly, includeInternalTypes: true);
        services.AddDispatchR(options =>
        {
            options.Assemblies.Add(typeof(CqrsModule).Assembly);
            options.RegisterPipelines = true;
            options.RegisterNotifications = true;
            options.PipelineOrder = [typeof(LoggingBehavior<,>), typeof(ValidationBehavior<,>), typeof(TransactionBehavior<,>)];
            configure?.Invoke(options);
        });
        return services;
    }
}
