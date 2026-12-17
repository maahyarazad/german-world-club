namespace Gwc.Server.Tests.Fixtures;

/// <summary>A clock a test sets and advances by hand. Nothing here reads the real time, so a test about "the same millisecond" is not a race.</summary>
internal sealed class ManualClock(DateTimeOffset start) : TimeProvider
{
    private DateTimeOffset _now = start;

    public override DateTimeOffset GetUtcNow() => _now;

    public void Set(DateTimeOffset value) => _now = value;

    public void Advance(TimeSpan by) => _now += by;
}
