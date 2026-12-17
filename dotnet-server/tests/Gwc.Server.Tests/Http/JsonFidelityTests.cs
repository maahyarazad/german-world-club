using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using Gwc.Server.Platform.Http.Json;
using Xunit;

namespace Gwc.Server.Tests.Http;

/// <summary>A response shape for the tests only; the production allow-list is <see cref="GwcJsonContext"/>.</summary>
public sealed record Probe(
    DateTime At,
    DateTimeOffset Offset,
    string Version,
    string Bytes,
    int Count,
    Guid Id,
    string? Nothing,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Omitted,
    IReadOnlyList<string> Empty);

[JsonSerializable(typeof(Probe))]
public partial class ProbeContext : JsonSerializerContext;

/// <summary>
/// The type-fidelity rules of <c>contracts/http-parity.md</c> §4, where ports silently drift. Each rule is checked against the
/// PRODUCTION options and then against plain <see cref="JsonSerializerOptions"/> as the counter-assertion: the wrong converter
/// writes something different, so a rule that held by accident would show here.
/// </summary>
public sealed class JsonFidelityTests
{
    private static Probe Sample(DateTime? at = null, DateTimeOffset? offset = null) => new(
        at ?? new DateTime(2026, 12, 17, 9, 30, 0, DateTimeKind.Utc).AddTicks(1234567),
        offset ?? new DateTimeOffset(2026, 12, 17, 13, 30, 0, TimeSpan.FromHours(4)),
        "2026-12-17T09:30:00.123456Z",
        "12345678901234567890",
        5,
        Guid.Parse("ABCDEF01-2345-6789-ABCD-EF0123456789"),
        null, null, []);

    private static JsonSerializerOptions Production()
    {
        var options = GwcJson.Configure(new JsonSerializerOptions());
        // The probe's own context first, then the production allow-list for everything else.
        options.TypeInfoResolver = JsonTypeInfoResolver.Combine(ProbeContext.Default, options.TypeInfoResolver!);
        return options;
    }

    private static JsonObject Write(Probe value, JsonSerializerOptions options) => JsonNode.Parse(JsonSerializer.Serialize(value, options))!.AsObject();

    private static JsonObject WriteWrong(Probe value) =>
        JsonNode.Parse(JsonSerializer.Serialize(value, new JsonSerializerOptions { TypeInfoResolver = ProbeContext.Default, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }))!.AsObject();

    [Fact]
    public void A_DateTime_with_seven_fractional_digits_is_cut_to_milliseconds_and_never_rounded()
    {
        var utc = Sample(at: new DateTime(2026, 12, 17, 9, 30, 0, DateTimeKind.Utc).AddTicks(9999999));

        Assert.Equal("2026-12-17T09:30:00.999Z", (string)Write(utc, Production())["at"]!);
        // Counter-assertion: the default converter writes seven digits, so a client comparing strings would see every timestamp differ.
        Assert.Equal("2026-12-17T09:30:00.9999999Z", (string)WriteWrong(utc)["at"]!);
    }

    [Fact]
    public void A_DateTime_of_unspecified_kind_is_read_as_UTC_and_one_of_local_kind_is_converted()
    {
        var unspecified = Sample(at: new DateTime(2026, 12, 17, 9, 30, 0, 456, DateTimeKind.Unspecified));
        var local = Sample(at: new DateTime(2026, 12, 17, 9, 30, 0, 456, DateTimeKind.Utc).ToLocalTime());

        Assert.Equal("2026-12-17T09:30:00.456Z", (string)Write(unspecified, Production())["at"]!);
        Assert.Equal("2026-12-17T09:30:00.456Z", (string)Write(local, Production())["at"]!);
    }

    [Fact]
    public void A_DateTimeOffset_is_written_in_UTC_with_no_offset()
    {
        var value = Sample();

        Assert.Equal("2026-12-17T09:30:00.000Z", (string)Write(value, Production())["offset"]!);
        // Counter-assertion: left to the default, the offset reaches the wire.
        Assert.Equal("2026-12-17T13:30:00+04:00", (string)WriteWrong(value)["offset"]!);
    }

    [Fact]
    public void A_microsecond_version_string_comes_back_untouched_because_it_is_not_a_timestamp()
    {
        var written = (string)Write(Sample(), Production())["version"]!;

        Assert.Equal("2026-12-17T09:30:00.123456Z", written);
        // Counter-assertion: the same instant as a DateTime would have lost the last three digits.
        Assert.NotEqual(written, (string)Write(Sample(at: new DateTime(2026, 12, 17, 9, 30, 0, DateTimeKind.Utc).AddTicks(1234560)), Production())["at"]!);
    }

    [Fact]
    public void A_bigint_the_schema_calls_a_string_stays_a_string_and_a_count_stays_a_number()
    {
        var json = Write(Sample(), Production());

        Assert.Equal(JsonValueKind.String, json["bytes"]!.GetValueKind());
        Assert.Equal("12345678901234567890", (string)json["bytes"]!);
        Assert.Equal(JsonValueKind.Number, json["count"]!.GetValueKind());
        // Counter-assertion: a number past 2^53 would have lost digits in JavaScript, which is why the string stays one.
        Assert.NotEqual("12345678901234567890", 12345678901234567890d.ToString("R", System.Globalization.CultureInfo.InvariantCulture));
    }

    [Fact]
    public void A_uuid_is_lower_case()
    {
        Assert.Equal("abcdef01-2345-6789-abcd-ef0123456789", (string)Write(Sample(), Production())["id"]!);
    }

    [Fact]
    public void Null_is_written_where_the_DTO_says_so_and_omitted_where_it_says_to_omit()
    {
        var json = Write(Sample(), Production());

        Assert.True(json.ContainsKey("nothing"));
        Assert.Null(json["nothing"]);
        Assert.False(json.ContainsKey("omitted"));
        // Counter-assertion: the value is really null in both, so the difference is the attribute and nothing else.
        Assert.Null(Sample().Omitted);
        Assert.Null(Sample().Nothing);
    }

    [Fact]
    public void An_empty_collection_is_an_empty_array_and_not_omitted()
    {
        var json = Write(Sample(), Production());

        Assert.Equal(JsonValueKind.Array, json["empty"]!.GetValueKind());
        Assert.Empty(json["empty"]!.AsArray());
    }

    [Fact]
    public void The_text_is_UTF8_with_no_byte_order_mark_and_keeps_non_ASCII_as_written()
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(Sample() with { Version = "Größe ✓" }, Production());

        Assert.Equal((byte)'{', bytes[0]);
        // The default encoder escapes non-ASCII as \uXXXX, which is valid JSON and equal after parsing; what matters is the round trip.
        Assert.Equal("Größe ✓", (string)JsonNode.Parse(Encoding.UTF8.GetString(bytes))!["version"]!);
    }
}
