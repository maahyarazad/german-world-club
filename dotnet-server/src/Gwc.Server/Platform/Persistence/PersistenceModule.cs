using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Config;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Gwc.Server.Platform.Persistence;

public static class PersistenceModule
{
    /// <summary>
    /// ONE <see cref="NpgsqlDataSource"/> for the process (it owns the connection pool and the enum mappings), a scoped
    /// <see cref="GwcDbContext"/> per request, and no tracking unless a command asks for it (T025's transaction behaviour).
    /// There is no <c>Migrate</c>, no <c>EnsureCreated</c> and no <c>Migrations/</c> folder: the schema belongs to Node's SQL
    /// (<c>contracts/data-access.md</c> §1). Context pooling is off until the benchmark (T195) shows a reason to turn it on.
    /// </summary>
    public static IServiceCollection AddPersistence(this IServiceCollection services, GwcOptions options, int tightestDeadlineMs)
    {
        var connectionString = DatabaseUrl.Convert(options.DatabaseUrl, tightestDeadlineMs, options.IsTesting).ConnectionString;

        services.AddSingleton(TimeProvider.System);
        services.AddSingleton(_ => CreateDataSource(connectionString));
        services.AddDbContext<GwcDbContext>((provider, context) => Configure(context, provider.GetRequiredService<NpgsqlDataSource>()));

        services.AddSingleton<IDbContextFactory<GwcDbContext>, GwcDbContextFactory>();

        services.AddSingleton<ModelWarmUp>();
        services.AddHostedService(provider => provider.GetRequiredService<ModelWarmUp>());
        return services;
    }

    /// <summary>The one data source: its connection pool, and the PostgreSQL enum mappings the wire needs.</summary>
    public static NpgsqlDataSource CreateDataSource(string connectionString)
    {
        var builder = new NpgsqlDataSourceBuilder(connectionString);
        builder.MapEnums();
        return builder.Build();
    }

    /// <summary>
    /// How a <see cref="GwcDbContext"/> is configured. A public method of its own so that the test fixtures build their
    /// contexts through the very same call as production does, which is what "mapped exactly as in production" means.
    /// </summary>
    public static DbContextOptionsBuilder Configure(DbContextOptionsBuilder context, NpgsqlDataSource dataSource) => context
        .UseNpgsql(dataSource, npgsql => npgsql.MapEnums())
        .UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking);
}
