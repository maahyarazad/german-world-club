using System.Text;
using Gwc.Server.Platform.Budgets;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Http;
using Gwc.Server.Platform.Logging;
using Gwc.Server.Tests.Fixtures;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Serilog;
using Xunit;

namespace Gwc.Server.Tests.Logging;

/// <summary>FR-048 / SC-016: no credential, token, one-time code or contact detail reaches a log line. A data-protection control, not tidiness.</summary>
public sealed class ScrubberTests
{
    private const string Password = "correct-horse-battery-staple";
    private const string Otp = "482193";
    private const string Email = "anna.schmidt+club@example.de";
    private const string Mobile = "+971500000123";
    private const string RefreshToken = "rt_supersecret_value_8fK2mQ9xLp4vN7wZ3bY6cH1dJ5gT0sRa";
    private const string Bearer = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJsZWFrIn0.c2lnbmF0dXJlLWxlYWtlZA";
    private const string CookieValue = "gwc_at=sessioncookie-leak-9f8e7d";

    private static readonly string[] AllSecrets = [Password, Otp, Email, Mobile, RefreshToken, Bearer, CookieValue, "sessioncookie-leak"];

    /// <summary>Every line whose text contains any secret: the scanner the end-to-end test trusts, itself proven below.</summary>
    internal static IReadOnlyList<string> Leaks(string output, IEnumerable<string> secrets) =>
        [.. output.Split('\n', StringSplitOptions.RemoveEmptyEntries).Where(line => secrets.Any(s => line.Contains(s, StringComparison.Ordinal)))];

    // ------------------------------------------------------------------ the scanner itself

    [Fact]
    public void The_scanner_flags_a_deliberately_leaking_line_and_passes_a_clean_one()
    {
        var output = $"{{\"@mt\":\"login\",\"password\":\"{Password}\"}}\n{{\"@mt\":\"fine\",\"Elapsed\":1.5}}\n";

        var leaks = Leaks(output, AllSecrets);

        Assert.Single(leaks);
        Assert.Contains(Password, leaks[0], StringComparison.Ordinal);
    }

    // ------------------------------------------------------------------ the free-text scrub (port of scrub.test.ts)

    [Theory]
    [InlineData("anna.schmidt+club@example.de")]
    [InlineData("+49 151 2345-6789")]
    [InlineData("eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlLXZhbHVlLWhlcmU")]
    [InlineData("a3f9c2e81b7d4056a3f9c2e81b7d4056a3f9c2e8")]
    [InlineData("rt_8fK2mQ9xLp4vN7wZ3bY6cH1dJ5gT0sRa")]
    public void FaultScrubber_removes_a_secret_and_keeps_the_sentence_around_it(string secret)
    {
        var scrubbed = FaultScrubber.Scrub($"lookup failed for {secret} while saving", 2000);

        Assert.DoesNotContain(secret, scrubbed, StringComparison.Ordinal);
        Assert.Contains("[redacted]", scrubbed, StringComparison.Ordinal);
        Assert.Contains("lookup failed for", scrubbed, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("duplicate key value violates unique constraint \"members_email_key\"")]
    [InlineData("listing 3f2b8c1e-7a4d-4e5f-9b6a-0c1d2e3f4a5b not found")]
    [InlineData("at CreatePost (/srv/app/dotnet-server/src/Features/Threads/Compose/Compose.Handler.cs:120)")]
    [InlineData("deadline passed at 2026-09-24T10:15:00Z")]
    [InlineData("connect ECONNREFUSED 127.0.0.1:5432")]
    public void FaultScrubber_leaves_ordinary_diagnostic_text_intact_so_the_record_still_says_what_failed(string message)
    {
        Assert.Equal(message, FaultScrubber.Scrub(message, 2000));
    }

    [Fact]
    public void FaultScrubber_truncates_after_scrubbing()
    {
        Assert.Equal(2000, FaultScrubber.Scrub(new string('x', 5000), 2000).Length);
        Assert.Equal("short", FaultScrubber.Scrub("short", 2000));
    }

    [Fact]
    public void The_trace_id_of_a_line_survives_but_the_same_run_anywhere_else_does_not()
    {
        const string trace = "4bf92f3577b34da6a3ce929d0e0e4736";

        Assert.Equal($"{{\"@tr\":\"{trace}\",\"@sp\":\"00f067aa0ba902b7\"}}", FaultScrubber.ScrubSecrets($"{{\"@tr\":\"{trace}\",\"@sp\":\"00f067aa0ba902b7\"}}"));
        Assert.DoesNotContain(trace, FaultScrubber.ScrubSecrets($"{{\"Header\":\"{trace}\"}}"), StringComparison.Ordinal);
    }

    [Fact]
    public void A_log_line_keeps_its_numbers_and_ids_but_loses_a_token()
    {
        // The rendered-line scrub has no phone rule on purpose: a JSON line is full of numbers.
        const string line = "{\"@t\":\"2026-12-17T10:20:30.1234567Z\",\"Elapsed\":1234567.5,\"RequestId\":\"01ARZ3NDEKTSV4RRFFQ69G5FAV\",\"Id\":\"3f2b8c1e-7a4d-4e5f-9b6a-0c1d2e3f4a5b\"}";

        Assert.Equal(line, FaultScrubber.ScrubSecrets(line));
        Assert.DoesNotContain(RefreshToken, FaultScrubber.ScrubSecrets($"{{\"x\":\"{RefreshToken}\"}}"), StringComparison.Ordinal);
    }

    // ------------------------------------------------------------------ the search text

    [Theory]
    [InlineData("/marketplace?q=anna.schmidt", "/marketplace?q=[redacted]")]
    [InlineData("/marketplace?category=jobs&q=bob&page=2", "/marketplace?category=jobs&q=[redacted]&page=2")]
    [InlineData("/marketplace?q=", "/marketplace?q=[redacted]")]
    [InlineData("/marketplace", "/marketplace")]
    [InlineData("/marketplace?query=bob&qq=bob", "/marketplace?query=bob&qq=bob")]
    [InlineData("/marketplace?xq=bob", "/marketplace?xq=bob")]
    public void QueryMasker_hides_the_typed_search_text_and_nothing_else(string url, string expected)
    {
        Assert.Equal(expected, QueryMasker.Mask(url));
    }

    // ------------------------------------------------------------------ the property-name list

    [Theory]
    [InlineData("authorization")]
    [InlineData("cookie")]
    [InlineData("x-csrf-token")]
    [InlineData("set-cookie")]
    [InlineData("password")]
    [InlineData("newPassword")]
    [InlineData("code")]
    [InlineData("otp")]
    [InlineData("token")]
    [InlineData("refreshToken")]
    [InlineData("accessToken")]
    [InlineData("email")]
    [InlineData("mobile")]
    [InlineData("phone")]
    [InlineData("billing")]
    [InlineData("code_hash")]
    [InlineData("token_hash")]
    [InlineData("password_hash")]
    [InlineData("PasswordHash")]
    [InlineData("Email")]
    [InlineData("DATABASE_URL")]
    public void Every_name_in_Nodes_REDACT_PATHS_is_sensitive_in_any_spelling(string name)
    {
        Assert.True(LogScrubber.IsSensitive(name), name);
    }

    [Theory]
    [InlineData("StatusCode")]
    [InlineData("RequestId")]
    [InlineData("RouteUrl")]
    [InlineData("Elapsed")]
    [InlineData("Codec")]
    [InlineData("")]
    public void An_ordinary_name_is_not_sensitive(string name)
    {
        // Counter-assertion: a list that matched everything would pass the test above.
        Assert.False(LogScrubber.IsSensitive(name), name);
    }

    private static string Capture(Action<Serilog.ILogger> write)
    {
        var options = GwcOptions.Parse(name => new Dictionary<string, string?> { ["DATABASE_URL"] = "postgres://u:p@h/d_test", ["ASPNETCORE_ENVIRONMENT"] = "Testing" }.GetValueOrDefault(name));
        var writer = new StringWriter();
        using var logger = LoggingModule.ConfigureLogger(new LoggerConfiguration(), options, writer).CreateLogger();
        write(logger);
        return writer.ToString();
    }

    [Fact]
    public void A_sensitive_name_is_redacted_at_any_depth_in_a_structure_a_dictionary_and_a_sequence()
    {
        var output = Capture(log =>
        {
            log.Information("probe {@Body}", new { Password, Nested = new { Code = Otp, Deeper = new { RefreshToken } }, Visible = "visible-value" });
            log.Information("probe {@Map}", new Dictionary<string, object> { ["email"] = Email, ["ok"] = "visible-too" });
            log.Information("probe {@List}", new[] { new { Mobile, Name = "visible-three" } });
            log.Information("probe {Email} {Phone}", Email, Mobile);
        });

        Assert.Empty(Leaks(output, [Password, Otp, Email, Mobile, RefreshToken]));
        Assert.Contains("[redacted]", output, StringComparison.Ordinal);
        // Counter-assertion: only the sensitive values went; the rest of every event survived.
        Assert.Contains("visible-value", output, StringComparison.Ordinal);
        Assert.Contains("visible-too", output, StringComparison.Ordinal);
        Assert.Contains("visible-three", output, StringComparison.Ordinal);
    }

    [Fact]
    public void An_exception_message_that_quotes_a_value_is_scrubbed_in_the_finished_line()
    {
        var output = Capture(log => log.Error(new InvalidOperationException($"no member with email {Email} (token {RefreshToken})"), "lookup failed"));

        Assert.Empty(Leaks(output, [Email, RefreshToken]));
        Assert.Contains("lookup failed", output, StringComparison.Ordinal);
        Assert.Contains("InvalidOperationException", output, StringComparison.Ordinal);
    }

    [Fact]
    public void LOG_LEVEL_silent_writes_nothing_and_a_level_above_the_event_writes_nothing()
    {
        string Run(string level)
        {
            var options = GwcOptions.Parse(n => new Dictionary<string, string?> { ["DATABASE_URL"] = "postgres://u:p@h/d_test", ["LOG_LEVEL"] = level }.GetValueOrDefault(n));
            var writer = new StringWriter();
            using var logger = LoggingModule.ConfigureLogger(new LoggerConfiguration(), options, writer).CreateLogger();
            logger.Information("an info line");
            logger.Fatal("a fatal line");
            return writer.ToString();
        }

        Assert.Equal("", Run("silent"));
        var warn = Run("warn");
        Assert.DoesNotContain("an info line", warn, StringComparison.Ordinal);
        Assert.Contains("a fatal line", warn, StringComparison.Ordinal);
        Assert.Contains("an info line", Run("info"), StringComparison.Ordinal);
    }

    // ------------------------------------------------------------------ a real request, on a real socket

    [Fact]
    public async Task A_request_carrying_every_sensitive_field_leaves_no_secret_in_the_log_and_one_line_per_request()
    {
        var output = new StringWriter();
        await using var server = await new KestrelFixture()
            .WithServices(s => s.AddSingleton(new LogOutput(output)))
            .WithTestEndpoints(app => app.MapPost("/test/probe", (ILogger<ScrubberTests> log) =>
            {
                log.LogInformation("probe {@Body}", new { Password, Code = Otp, RefreshToken, Email, Mobile, Visible = "still-here" });
                log.LogInformation("sent to {Email}", Email);
                return Results.Ok();
            }).Declare(Posture.Public(), RouteClasses.PublicPage))
            .StartAsync();

        using var request = new HttpRequestMessage(HttpMethod.Post, $"/test/probe?q={Uri.EscapeDataString(Email)}&category=jobs");
        request.Headers.TryAddWithoutValidation("Authorization", $"Bearer {Bearer}");
        request.Headers.TryAddWithoutValidation("Cookie", CookieValue);
        request.Headers.TryAddWithoutValidation("x-request-id", "client-trace-0001");
        request.Content = new StringContent($"{{\"password\":\"{Password}\",\"code\":\"{Otp}\"}}", Encoding.UTF8, "application/json");
        using var response = await server.Client.SendAsync(request);
        var requestId = response.Headers.GetValues("x-request-id").Single();
        await server.DisposeAsync();

        var text = output.ToString();
        Assert.Empty(Leaks(text, AllSecrets));
        Assert.Contains("still-here", text, StringComparison.Ordinal);

        var requestLines = text.Split('\n').Where(l => l.Contains("responded", StringComparison.Ordinal)).ToArray();
        var line = Assert.Single(requestLines);
        Assert.Contains("/test/probe?q=[redacted]&category=jobs", line, StringComparison.Ordinal);
        Assert.Contains("\"RouteUrl\":\"/test/probe\"", line, StringComparison.Ordinal);
        Assert.Contains("\"StatusCode\":200", line, StringComparison.Ordinal);
        Assert.Contains($"\"RequestId\":\"{requestId}\"", line, StringComparison.Ordinal);
        Assert.Contains("\"ClientRequestId\":\"client-trace-0001\"", line, StringComparison.Ordinal);
        // The handler's own lines carry the same request id: that is what makes a request's lines findable.
        Assert.All(text.Split('\n').Where(l => l.Contains("probe", StringComparison.Ordinal) || l.Contains("sent to", StringComparison.Ordinal)),
            l => Assert.Contains($"\"RequestId\":\"{requestId}\"", l, StringComparison.Ordinal));
    }
}
