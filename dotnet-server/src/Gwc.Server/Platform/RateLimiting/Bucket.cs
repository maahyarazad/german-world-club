namespace Gwc.Server.Platform.RateLimiting;

/// <summary>What a bucket is counted against. <see cref="Ip"/> is keyed in the middleware stage (before authentication, so an
/// unauthenticated flood is cheap to refuse); every other dimension is keyed in the endpoint-filter stage, where the body or the
/// principal that names it has been read.</summary>
public enum BucketDimension { Ip, Account, Phone, Challenge, Session }

/// <summary>What a bucket does when its store (Redis) is unreachable. There is no default on purpose: whether a lockout still
/// holds when the store is down is a decision about each bucket, and only the three read buckets fail open.</summary>
public enum StoreErrorPolicy { FailOpen, FailClosed }

/// <summary>
/// A named rate limit (<c>data-model.md</c> B3). A bucket is NOT a quota: a 429 means "retry later and it will work", and a business
/// quota lives in PostgreSQL under a row lock (<c>Platform/Persistence/Counters.cs</c>). Every member is <c>required</c>, so a bucket
/// cannot be written without saying how it keys and how it fails. The table of the 17 buckets is <c>Buckets.cs</c> (T068); this
/// type is here because <c>Declare</c> takes one.
/// </summary>
public sealed record Bucket
{
    public required string Name { get; init; }
    public required BucketDimension Dimension { get; init; }
    public required int Max { get; init; }
    public required TimeSpan Window { get; init; }
    public required StoreErrorPolicy OnStoreError { get; init; }
}
