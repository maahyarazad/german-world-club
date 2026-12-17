namespace Gwc.Server.Platform.Budgets;

/// <summary>
/// The 17 route classes of <c>server/src/config/budgets.ts</c> (<c>ROUTE_BUDGETS</c>), with the same deadlines and inline calls.
/// <c>mail</c> appears in <c>email-send</c> only: an onboarding code is waited for by someone watching the screen, so it is sent inside
/// the request; every other mail is queued. Compared with the recorded table by <c>BudgetGateTests</c>.
/// </summary>
public static class RouteClasses
{
    private static RouteClass Make(string name, int deadlineMs, params string[] calls) => new() { Name = name, DeadlineMs = deadlineMs, Calls = calls };

    public static RouteClass PublicPage { get; } = Make("public-page", 3_000, "redis");
    public static RouteClass Sitemap { get; } = Make("sitemap", 10_000, "redis");
    public static RouteClass Auth { get; } = Make("auth", 5_000, "redis");
    /// <summary>Every route that texts a code: register, contact, sign-in and resend. 10250 (sms + redis) &lt; 20000 &lt; the request timeout.</summary>
    public static RouteClass OtpSend { get; } = Make("otp-send", 20_000, "sms", "redis");
    public static RouteClass EmailSend { get; } = Make("email-send", 15_000, "mail", "redis");
    public static RouteClass MemberRead { get; } = Make("member-read", 2_000, "redis");
    public static RouteClass MemberWrite { get; } = Make("member-write", 5_000, "geocoding", "redis");
    /// <summary>
    /// The deadline starts when the request's headers arrive and a multipart body is read INSIDE the handler, so this covers the whole
    /// upload: the time a phone takes to send the file. At 8 s a member's photo on a mobile uplink was answered 503 before it finished
    /// arriving. 25 s sits under the 30 s request timeout, which is still the ceiling on a stalled client.
    /// </summary>
    public static RouteClass MediaUpload { get; } = Make("media-upload", 25_000, "mediaImage", "redis");
    public static RouteClass Checkout { get; } = Make("checkout", 12_000, "payments", "redis");
    public static RouteClass Marketplace { get; } = Make("marketplace", 3_000, "redis");
    public static RouteClass Messaging { get; } = Make("messaging", 3_000, "redis");
    public static RouteClass Threads { get; } = Make("threads", 3_000, "redis");
    public static RouteClass AdminRead { get; } = Make("admin-read", 5_000, "redis");
    public static RouteClass AdminWrite { get; } = Make("admin-write", 5_000, "redis");
    public static RouteClass AdminReport { get; } = Make("admin-report", 28_000, "redis");
    /// <summary>25250 &lt; 28000 &lt; the request timeout. The margin is thin on purpose: a model call is the slowest thing this server waits on.</summary>
    public static RouteClass Rag { get; } = Make("rag", 28_000, "ragEmbed", "ragGenerate", "redis");
    public static RouteClass Health { get; } = Make("health", 1_000);

    public static IReadOnlyList<RouteClass> All { get; } =
    [
        PublicPage, Sitemap, Auth, OtpSend, EmailSend, MemberRead, MemberWrite, MediaUpload, Checkout,
        Marketplace, Messaging, Threads, AdminRead, AdminWrite, AdminReport, Rag, Health,
    ];

    public static RouteClass? ByName(string name) => All.FirstOrDefault(c => string.Equals(c.Name, name, StringComparison.Ordinal));

    /// <summary>
    /// The tightest route deadline. Node bounds the database's <c>statement_timeout</c> by it (<c>db/pool.ts</c>: tightest minus 100 ms,
    /// at least 250), and counts <c>health</c> in the minimum, so it is 1000 and the statement timeout is 900 ms. Kept identical: a
    /// different bound would be a behaviour change this port does not get to make.
    /// </summary>
    public static int TightestDeadlineMs { get; } = All.Min(c => c.DeadlineMs);

    public static int StatementTimeoutMs { get; } = Math.Max(250, TightestDeadlineMs - 100);
}
