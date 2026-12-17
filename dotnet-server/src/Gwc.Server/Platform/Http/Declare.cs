using Gwc.Server.Generated;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.RateLimiting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace Gwc.Server.Platform.Http;

/// <summary>
/// Which of the member gates a route lifts (feature 009, 013, 050). Each is a declaration that shows up in a diff, and there is no
/// "none" member and no way to write <c>false</c>: <c>onboarding: false</c> is an omission spelled out, and Node refuses it too.
/// </summary>
[Flags]
public enum Lifts
{
    /// <summary>An applicant may reach the route: the approval gates stop here.</summary>
    Onboarding = 1,
    /// <summary>An approved member still answering profiling may reach the route.</summary>
    Profiling = 2,
    /// <summary>A member who has not chosen a city may reach the route (the city picker itself).</summary>
    City = 4,
}

/// <summary>
/// The access posture of one endpoint (<c>data-model.md</c> B1), port of Node's <c>config.auth</c>. It is endpoint metadata read by
/// <c>PostureGate</c> at boot (an endpoint without one refuses to start the server) and by the authorization handler per request.
/// Build it with <see cref="Posture"/>; the properties are public so a test can forge an invalid one and see <see cref="Validate"/> refuse it.
/// </summary>
public sealed record PostureMetadata
{
    public required Audience Audience { get; init; }
    public PermissionModule? Module { get; init; }
    public PermissionFlag? Flag { get; init; }
    public bool AnyStaff { get; init; }
    public bool Onboarding { get; init; }
    public bool Profiling { get; init; }
    public bool City { get; init; }
    public MemberPermission? Requires { get; init; }

    /// <summary>
    /// <c>validateAuthConfig</c> of <c>11-rbac.ts</c>, rule for rule. Empty means valid. The messages are Node's, so a boot failure
    /// reads the same on both servers. The factories make most of these states unwritable; the cast of an unknown enum value and a
    /// record <c>with</c> still can, which is why the gate asks anyway.
    /// </summary>
    public IReadOnlyList<string> Validate()
    {
        var problems = new List<string>();
        if (!Enum.IsDefined(Audience))
            problems.Add($"audience must be one of {string.Join(" | ", AudienceWire.All)}, got {(int)Audience}");

        if (Audience == Audience.Staff)
        {
            if (AnyStaff)
            {
                if (Module is not null || Flag is not null) problems.Add("anyStaff routes must not also declare a module or flag");
            }
            else
            {
                if (Module is null || !Enum.IsDefined(Module.Value))
                    problems.Add($"staff routes must declare a known module, got {Module?.ToString() ?? "nothing"}");
                if (Flag is null || !Enum.IsDefined(Flag.Value))
                    problems.Add($"staff routes must declare one of {string.Join(" | ", PermissionFlagWire.All)}, got {Flag?.ToString() ?? "nothing"}");
            }
        }
        if (Audience != Audience.Staff && (Module is not null || Flag is not null))
            problems.Add("module/flag are only meaningful on a staff route");
        if (Audience != Audience.Staff && AnyStaff)
            problems.Add("anyStaff is only meaningful on a staff route");
        if (Onboarding && Audience != Audience.Member) problems.Add("onboarding must be true and is only meaningful on a member route");
        if (Profiling && Audience != Audience.Member) problems.Add("profiling must be true and is only meaningful on a member route");
        if (City && Audience != Audience.Member) problems.Add("city must be true and is only meaningful on a member route");
        if (Requires is not null && (Audience != Audience.Member || !Enum.IsDefined(Requires.Value)))
            problems.Add("requires must name a known member permission and is only meaningful on a member route");
        return problems;
    }
}

/// <summary>The deadline class of an endpoint (<c>data-model.md</c> B2).</summary>
public sealed record RouteClassMetadata(RouteClass Class);

/// <summary>The named rate-limit buckets an endpoint spends, zero or more (<c>data-model.md</c> B3).</summary>
public sealed record BucketsMetadata(IReadOnlyList<Bucket> Buckets);

/// <summary>
/// What a route says it produces, where Node's route sets <c>config.produces</c>: three routes today (<c>/robots.txt</c>
/// <c>text/plain</c>, <c>/sitemap.xml</c> <c>application/xml</c>, media delivery <c>binary</c>). It is not the OpenAPI
/// <c>.Produces&lt;T&gt;()</c>, and it does not carry crawl posture, which <c>SurfacePosture</c> derives from the access and the path.
/// </summary>
public sealed record ContentTypeMetadata(string ContentType);

/// <summary>
/// The factories for an access posture. A route says exactly one of these, and "public" is an affirmative act that shows up in a
/// diff. The member factory takes <see cref="Lifts"/> and a permission, never a boolean, so the posture <c>onboarding: false</c>
/// cannot be written at all.
/// </summary>
public sealed class Posture
{
    private Posture(PostureMetadata metadata) => Metadata = metadata;

    public PostureMetadata Metadata { get; }

    public static Posture Public() => new(new PostureMetadata { Audience = Audience.Public });

    /// <param name="lifts">Which gates this route lifts; omit for none. Passing <c>default</c> is refused, because it is "none" spelled out.</param>
    /// <param name="requires">A member permission flag the route needs (<c>granted[requires] === true</c> in Node).</param>
    public static Posture Member(Lifts? lifts = null, MemberPermission? requires = null)
    {
        if (lifts is { } l && l == 0)
            throw new ArgumentException("Pass the gates the route lifts, or omit the argument: an empty set is an omission spelled out.", nameof(lifts));
        var set = lifts ?? 0;
        return new(new PostureMetadata
        {
            Audience = Audience.Member,
            Onboarding = set.HasFlag(Lifts.Onboarding),
            Profiling = set.HasFlag(Lifts.Profiling),
            City = set.HasFlag(Lifts.City),
            Requires = requires,
        });
    }

    /// <summary>A staff route on one module and one flag. An unknown value is accepted here and refused at boot by the gate, which names the route.</summary>
    public static Posture Staff(PermissionModule module, PermissionFlag flag) =>
        new(new PostureMetadata { Audience = Audience.Staff, Module = module, Flag = flag });

    /// <summary>The one staff route with no module: the capabilities endpoint (knowing what you may do is not a privilege on settings).</summary>
    public static Posture AnyStaff() => new(new PostureMetadata { Audience = Audience.Staff, AnyStaff = true });

    public static Posture Merchant() => new(new PostureMetadata { Audience = Audience.Merchant });

    public static Posture Partner() => new(new PostureMetadata { Audience = Audience.Partner });
}

public static class DeclareExtensions
{
    /// <summary>
    /// The ONLY way to attach a posture, a route class and buckets to an endpoint, and there is no overload without a posture, so a route
    /// cannot be mapped "and declared later". Declaring twice on one endpoint (or on a group that already declared) is an error at build,
    /// naming the endpoint, because two postures on one route leave no way to tell which governs.
    /// </summary>
    public static RouteHandlerBuilder Declare(this RouteHandlerBuilder builder, Posture posture, RouteClass routeClass, params Bucket[] buckets)
    {
        ArgumentNullException.ThrowIfNull(posture);
        ArgumentNullException.ThrowIfNull(routeClass);
        ArgumentNullException.ThrowIfNull(buckets);
        var named = new BucketsMetadata([.. buckets]);

        builder.Add(endpoint =>
        {
            if (endpoint.Metadata.OfType<PostureMetadata>().Any())
                throw new InvalidOperationException($"{endpoint.DisplayName ?? "an endpoint"} declares its access posture twice: say it once, on the endpoint or on its group.");
            endpoint.Metadata.Add(posture.Metadata);
            endpoint.Metadata.Add(new RouteClassMetadata(routeClass));
            endpoint.Metadata.Add(named);
        });
        // A bucket keyed by account, phone, challenge or session can only be counted once authentication and binding have run, so declaring one
        // is also what attaches stage 2. A route cannot name such a bucket and forget the filter that enforces it.
        if (buckets.Any(static b => b.Dimension != BucketDimension.Ip)) builder.AddEndpointFilter(new AccountStageFilter());
        return builder;
    }

    /// <summary>For the three routes whose Node registration sets <c>config.produces</c>; see <see cref="ContentTypeMetadata"/>.</summary>
    public static RouteHandlerBuilder DeclaresContentType(this RouteHandlerBuilder builder, string contentType)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(contentType);
        builder.Add(endpoint => endpoint.Metadata.Add(new ContentTypeMetadata(contentType)));
        return builder;
    }
}
