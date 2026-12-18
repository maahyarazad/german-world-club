using System.Net;
using System.Text.Json;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Integrations;
using Gwc.Server.Platform.Resilience;
using Gwc.Server.Tests.Repo;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Polly;
using Xunit;

namespace Gwc.Server.Tests.Auth;

public sealed class SmsPolicyTests
{
    private static JsonElement Doc() => JsonDocument.Parse(File.ReadAllText(Path.Combine(RepoPaths.DotnetServer, "contracts-generated", "vectors", "sms-policy.json"))).RootElement.Clone();

    [Fact]
    public void Every_recorded_decision_is_reproduced_under_every_recorded_configuration()
    {
        var total = 0;
        foreach (var config in Doc().GetProperty("policy").EnumerateArray())
        {
            var warnings = new List<string>();
            var policy = new SmsCountryPolicy(config.GetProperty("blocked").GetString(), config.GetProperty("allowed").GetString(), warnings.Add);
            Assert.Equal(config.GetProperty("activeCountries").GetInt32(), policy.Active.Count);
            Assert.Equal(config.GetProperty("warnings").EnumerateArray().Select(static w => w.GetString()), warnings);
            Assert.Equal(config.GetProperty("blockedCodes").EnumerateArray().Select(static c => c.GetString()), policy.BlockedCodes.Order(StringComparer.Ordinal));
            foreach (var d in config.GetProperty("decisions").EnumerateArray())
            {
                var got = policy.Resolve(d.GetProperty("input").GetString());
                var at = $"{config.GetProperty("name").GetString()} / '{d.GetProperty("input").GetString()}'";
                Assert.True(d.GetProperty("allowed").GetBoolean() == got.Allowed, at);
                Assert.True(d.GetProperty("dialingCode").GetString() == got.DialingCode, at + " code");
                Assert.True(d.GetProperty("name").GetString() == got.Name, at + " name");
                Assert.True(d.GetProperty("reason").GetString() == (got.Reason is { } r ? SmsCountryPolicy.Wire(r) : null), at + " reason");
                Assert.True(d.GetProperty("maskedDestination").GetString() == got.MaskedDestination, at + " mask");
                total++;
            }
        }
        Assert.True(total >= 100); // a loop over an empty list would pass too
    }

    [Fact]
    public void Normalisation_and_masking_match_the_recorded_ones()
    {
        foreach (var n in Doc().GetProperty("normalisation").EnumerateArray())
        {
            var input = n.GetProperty("input").GetString();
            Assert.Equal(n.GetProperty("digits").GetString(), SmsCountryPolicy.Normalize(input));
            Assert.Equal(n.GetProperty("masked").GetString(), SmsCountryPolicy.Mask(input));
        }
    }

    [Fact]
    public void The_precedence_holds_a_blocked_country_beats_the_allowlist_and_canada_is_refused_though_plus_one_is_approved()
    {
        var policy = new SmsCountryPolicy();
        Assert.Equal(SmsRefusal.CountryBlocked, policy.Resolve("+850 123 4567").Reason);
        Assert.Equal(SmsRefusal.NanpAreaNotAllowed, policy.Resolve("+1 416 555 0100").Reason);
        Assert.True(policy.Resolve("+1 212 555 0100").Allowed);
    }
}

public sealed class SmsGatewayTests
{
    private sealed class Stub(Func<HttpRequestMessage, HttpResponseMessage> answer) : HttpMessageHandler
    {
        public List<(HttpRequestMessage Request, string Body)> Seen { get; } = [];
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Seen.Add((request, request.Content is null ? "" : await request.Content.ReadAsStringAsync(cancellationToken)));
            return answer(request);
        }
    }

    private sealed class Sink : ISmsDevelopmentSink { public List<string> Lines { get; } = []; public void Write(string line) => Lines.Add(line); }

    private static GwcOptions Options(bool keys = true, bool devLog = false) => GwcOptions.Parse(name => name switch
    {
        "DATABASE_URL" => "postgres://gwc_test:x@127.0.0.1:1/gwc_test", "NODE_ENV" => "test",
        "SMSGLOBAL_API_KEY" => keys ? "key" : null, "SMSGLOBAL_API_SECRET" => keys ? "secret" : null, "SMS_DEV_LOG" => devLog ? "true" : "false",
        _ => null,
    });

    private static (SmsGateway Gateway, Stub Http, Sink Sink) Build(Func<HttpRequestMessage, HttpResponseMessage> answer, GwcOptions options)
    {
        var stub = new Stub(answer);
        var services = new ServiceCollection();
        services.AddHttpClient(SmsGlobalClient.ClientName).ConfigurePrimaryHttpMessageHandler(() => stub);
        var provider = services.BuildServiceProvider();
        var pipeline = DependencyPipelines.Build(Dependencies.Sms);
        var sink = new Sink();
        var client = new SmsGlobalClient(pipeline, provider.GetRequiredService<IHttpClientFactory>(), options, TimeProvider.System);
        return (new SmsGateway(client, new SmsCountryPolicy(), options, NullLogger<SmsGateway>.Instance, options.EffectiveSmsDevLog ? sink : null), stub, sink);
    }

    private static HttpResponseMessage Json(HttpStatusCode code, string body = "{}") => new(code) { Content = new StringContent(body) };

    [Fact]
    public async Task A_code_goes_to_the_provider_in_its_own_form_signed_and_nothing_else_is_in_the_message()
    {
        var (gateway, http, _) = Build(_ => Json(HttpStatusCode.OK), Options());
        Assert.Equal(SmsOutcome.Sent, await gateway.SendOtpAsync("+49 151 1234 5678", "4821", "auth.sign-in", null, default));
        var (request, body) = Assert.Single(http.Seen);
        Assert.Equal("https://api.smsglobal.com/v2/sms", request.RequestUri!.ToString());
        Assert.StartsWith("MAC id=\"key\"", request.Headers.Authorization!.ToString(), StringComparison.Ordinal);
        using var doc = JsonDocument.Parse(body);
        Assert.Equal("4915112345678", doc.RootElement.GetProperty("destination").GetString());
        Assert.Equal("B P", doc.RootElement.GetProperty("origin").GetString());
        Assert.Equal("Your German World Club verification code is: 4821. It expires in 5 minutes.", doc.RootElement.GetProperty("message").GetString());
    }

    [Fact]
    public async Task The_signature_is_what_the_providers_own_SDK_computes()
    {
        Needs.Require(Need.NodeModules);
        const string script = "const c=require('crypto');const [k,s,ts,n,m,p]=process.argv.slice(1);"
            + "const auth=`${ts}\\n${n}\\n${m}\\n${p}\\napi.smsglobal.com\\n443\\n\\n`;const h=c.createHmac('sha256',s).update(auth).digest('base64');"
            + "process.stdout.write(`MAC id=\"${k}\", ts=\"${ts}\", nonce=\"${n}\", mac=\"${h}\"`)";
        var result = await Shell.RunAsync("node", ["-e", script, "key", "secret", "1800000000", "1234567", "POST", "/v2/sms"], RepoPaths.DotnetServer);
        Assert.Equal(result.Output.Trim(), SmsGlobalClient.Mac("key", "secret", 1_800_000_000, 1_234_567, "POST", "/v2/sms"));
    }

    [Fact]
    public async Task A_number_the_club_does_not_text_is_refused_before_any_request_leaves()
    {
        var (gateway, http, _) = Build(_ => Json(HttpStatusCode.OK), Options());
        Assert.Equal(SmsOutcome.DestinationNotAllowed, await gateway.SendOtpAsync("+850 123 4567", "1234", "auth.sign-in", null, default));
        Assert.Equal(SmsOutcome.DestinationNotAllowed, gateway.CheckDestination("+1 416 555 0100", "onboarding.register"));
        Assert.Empty(http.Seen);
    }

    [Fact]
    public async Task A_provider_400_naming_the_destination_is_an_invalid_number_and_any_other_failure_is_a_try_again_later()
    {
        Assert.Equal(SmsOutcome.DestinationInvalid, await Build(_ => Json(HttpStatusCode.BadRequest, """{"errors":{"destination":["bad"]}}"""), Options()).Gateway.SendOtpAsync("+49 151 1234 5678", "1", "r", null, default));
        Assert.Equal(SmsOutcome.Unavailable, await Build(_ => Json(HttpStatusCode.BadRequest, """{"errors":{"origin":["bad"]}}"""), Options()).Gateway.SendOtpAsync("+49 151 1234 5678", "1", "r", null, default));
        Assert.Equal(SmsOutcome.Unavailable, await Build(_ => Json(HttpStatusCode.InternalServerError), Options()).Gateway.SendOtpAsync("+49 151 1234 5678", "1", "r", null, default));
        Assert.Equal(SmsOutcome.Unavailable, await Build(_ => Json(HttpStatusCode.OK), Options(keys: false)).Gateway.SendOtpAsync("+49 151 1234 5678", "1", "r", null, default));
    }

    [Fact]
    public async Task In_development_the_code_is_printed_and_a_refusal_never_fails_sign_in()
    {
        var (gateway, http, sink) = Build(_ => Json(HttpStatusCode.BadRequest, """{"errors":{"destination":["fake"]}}"""), Options(devLog: true));
        Assert.Equal(SmsOutcome.Sent, await gateway.SendOtpAsync("+49 151 1234 5678", "4821", "auth.sign-in", null, default));
        Assert.Single(http.Seen); // the real send is still attempted
        Assert.Contains(sink.Lines, l => l == "SMS (development) code 4821 for *********5678");

        var (offGateway, _, offSink) = Build(_ => Json(HttpStatusCode.OK), Options(devLog: false));
        await offGateway.SendOtpAsync("+49 151 1234 5678", "4821", "r", null, default);
        Assert.Empty(offSink.Lines); // counter-assertion: nothing is printed outside development
    }

    [Fact]
    public void The_refusals_carry_the_texts_and_statuses_clients_know()
    {
        Assert.Equal(422, SmsRefusals.For(SmsOutcome.DestinationNotAllowed)!.Value.Problem.Status);
        Assert.Equal("Verification unavailable", SmsRefusals.For(SmsOutcome.Unavailable)!.Value.Problem.Title);
        Assert.Equal(503, SmsRefusals.For(SmsOutcome.Unavailable)!.Value.Problem.Status);
        Assert.Equal(422, SmsRefusals.For(SmsOutcome.DestinationInvalid)!.Value.Problem.Status);
        Assert.Null(SmsRefusals.For(SmsOutcome.Sent));
    }
}
