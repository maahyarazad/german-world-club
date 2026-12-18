using System.Security.Cryptography;
using System.Text;
using Gwc.Server.Platform.Http;

namespace Gwc.Server.Platform.RateLimiting;

/// <summary>
/// The key a bucket counts against (<c>keyForBucket</c> in <c>07-rate-limit.ts</c>). A key never holds unbounded user input as typed: an email, a
/// number or a challenge id is hashed, so a key is a fixed size and a Redis key listing does not leak a member's contact details.
/// The price is that those windows are not shared with the Node server while both run; the <c>ip</c> and principal-id keys are.
/// </summary>
public static class RateLimitKeys
{
    /// <summary>Where a pre-limiter step leaves the number a limit should count against when it is not in the body (the resend route finds it from the challenge).</summary>
    public const string PhoneItem = "gwc.rate-limit.phone";

    public static string Ip(Bucket bucket, HttpContext context) => $"{bucket.Name}:{context.Connection.RemoteIpAddress}";

    /// <param name="body">The request's typed body, if it carries the fields a dimension reads.</param>
    public static string For(Bucket bucket, HttpContext context, IRateLimitSubject? body)
    {
        ArgumentNullException.ThrowIfNull(bucket);
        ArgumentNullException.ThrowIfNull(context);
        var principal = context.Features.Get<IPrincipalFeature>()?.Principal;
        var fallback = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var value = bucket.Dimension switch
        {
            BucketDimension.Ip => fallback,
            BucketDimension.Account => principal?.Id.ToString() ?? Hash(body?.Email?.Trim().ToLowerInvariant()) ?? fallback,
            BucketDimension.Phone => Hash(context.Items[PhoneItem] as string) ?? Hash(body?.Mobile) ?? principal?.Id.ToString() ?? fallback,
            BucketDimension.Challenge => Hash(body?.ChallengeId) ?? fallback,
            BucketDimension.Session => principal?.SessionId.ToString() ?? fallback,
            _ => fallback,
        };
        return $"{bucket.Name}:{value}";
    }

    private static string? Hash(string? input) =>
        string.IsNullOrEmpty(input) ? null : Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(input)))[..32];
}

/// <summary>
/// What a request body tells the limiter about who is asking. A request record that has an email, a mobile or a challenge id implements it, so the
/// account-stage filter finds it among the bound arguments without reading the body a second time.
/// </summary>
public interface IRateLimitSubject
{
    string? Email => null;
    string? Mobile => null;
    string? ChallengeId => null;

    /// <summary>
    /// For a route whose limit counts against a number the body does not carry (the resend route finds it from the challenge): resolve it BEFORE the limiter reads the key. Takes no HTTP type, so a request
    /// record in <c>Features</c> can implement it.
    /// </summary>
    ValueTask<string?> ResolvePhoneKeyAsync(IServiceProvider services, CancellationToken cancellationToken) => ValueTask.FromResult<string?>(null);
}
