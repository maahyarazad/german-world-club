using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Gwc.Server.Platform.Http.Json;

/// <summary>
/// Timestamps on the wire: <c>yyyy-MM-dd'T'HH:mm:ss.fff'Z'</c>, always. Node's <c>timestamptz</c> becomes a JavaScript
/// <c>Date</c> (milliseconds) and <c>toISOString()</c> writes three fractional digits and a <c>Z</c>; .NET's default is seven
/// digits, and an offset for a <see cref="DateTimeOffset"/>, so a client comparing strings would see every timestamp differ.
/// The extra digits are CUT, not rounded, because that is what a JavaScript Date does when the driver parses microseconds
/// (<c>Date.UTC</c> truncates the fraction). A <see cref="DateTimeKind.Unspecified"/> value is read as UTC: every timestamp
/// column is <c>timestamptz</c>, which Npgsql returns as UTC, so Unspecified only ever comes from code that built it by hand.
/// A microsecond <c>version</c> is not a DateTime: PostgreSQL formats it as a string and it is never routed through here.
/// </summary>
public sealed class GwcDateTimeConverter : JsonConverter<DateTime>
{
    private const string Format = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'";

    public override DateTime Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        DateTime.Parse(reader.GetString() ?? throw new JsonException("a timestamp was expected"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal);

    public override void Write(Utf8JsonWriter writer, DateTime value, JsonSerializerOptions options)
    {
        var utc = value.Kind == DateTimeKind.Unspecified ? DateTime.SpecifyKind(value, DateTimeKind.Utc) : value.ToUniversalTime();
        writer.WriteStringValue(utc.ToString(Format, CultureInfo.InvariantCulture));
    }
}

/// <summary>The same shape for a <see cref="DateTimeOffset"/>: converted to UTC first, so an offset never reaches the wire.</summary>
public sealed class GwcDateTimeOffsetConverter : JsonConverter<DateTimeOffset>
{
    private const string Format = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'";

    public override DateTimeOffset Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        DateTimeOffset.Parse(reader.GetString() ?? throw new JsonException("a timestamp was expected"), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal);

    public override void Write(Utf8JsonWriter writer, DateTimeOffset value, JsonSerializerOptions options) =>
        writer.WriteStringValue(value.UtcDateTime.ToString(Format, CultureInfo.InvariantCulture));
}
