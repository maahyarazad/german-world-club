using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GermanWorldClub.Shared.Contracts;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Errors;
using Gwc.Server.Platform.Resilience;
using Microsoft.Extensions.DependencyInjection;
using Polly;

namespace Gwc.Server.Platform.Integrations;

public enum SmsOutcome { Sent, DestinationNotAllowed, DestinationInvalid, Unavailable }

/// <summary>The three refusals of <c>integrations/sms.ts</c> with the exact English text clients have always shown. A 422 for a number the club does not text (retrying changes nothing); a 422 invalid-mobile when the PROVIDER says the number cannot receive; a 503 when a retry can work.</summary>
public static class SmsRefusals
{
    public static (ProblemResponse Problem, string Detail)? For(SmsOutcome outcome) => outcome switch
    {
        SmsOutcome.DestinationNotAllowed => (new ProblemResponse(Problems.SmsDestinationNotAllowed), "Verification codes cannot be sent to this number. Please use a different mobile number."),
        SmsOutcome.DestinationInvalid => (new ProblemResponse(Problems.InvalidMobile), "This mobile number is not valid. Please check the country and the number."),
        SmsOutcome.Unavailable => (new ProblemResponse(Problems.ServiceUnavailable with { Title = "Verification unavailable" }), "A verification code could not be sent right now. Please try again in a few minutes."),
        _ => null,
    };
}

/// <summary>
/// SMSGlobal's REST API, signed the way its SDK signs (<c>MAC id, ts, nonce, mac</c>: HMAC-SHA256 over "ts\nnonce\nMETHOD\npath\nhost\nport\n\n"). Only <see cref="SmsGateway"/> calls it,
/// with the country policy in front. A 4xx is a business answer (<see cref="DependencyRejectedException"/>, never trips the breaker); a 5xx or a timeout is the dependency failing.
/// </summary>
public sealed class SmsGlobalClient([FromKeyedServices("sms")] ResiliencePipeline pipeline, IHttpClientFactory http, GwcOptions options, TimeProvider time)
{
    public const string ClientName = "smsglobal";
    public const string Host = "https://api.smsglobal.com/v2";
    public const string DefaultMessage = "Your German World Club verification code is: {0}. It expires in 5 minutes.";

    public bool HasCredentials => !string.IsNullOrEmpty(options.SmsGlobalApiKey) && !string.IsNullOrEmpty(options.SmsGlobalApiSecret);

    /// <summary>Digits only, no leading + or 00: the form SMSGlobal expects.</summary>
    public static string Destination(string? mobile)
    {
        var digits = new string((mobile ?? "").Where(char.IsAsciiDigit).ToArray());
        return digits.StartsWith("00", StringComparison.Ordinal) ? digits[2..] : digits;
    }

    /// <summary>The Authorization header value for a request; <paramref name="nonce"/> and the timestamp are parameters so a test can pin them.</summary>
    public static string Mac(string key, string secret, long timestamp, long nonce, string method, string path) =>
        $"MAC id=\"{key}\", ts=\"{timestamp}\", nonce=\"{nonce}\", mac=\"{Convert.ToBase64String(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes($"{timestamp}\n{nonce}\n{method}\n{path}\napi.smsglobal.com\n443\n\n")))}\"";

    public async Task SendCodeAsync(string mobile, string code, CancellationToken cancellationToken)
    {
        var body = JsonSerializer.Serialize(new Dictionary<string, string>
        {
            ["origin"] = string.IsNullOrEmpty(options.SmsGlobalOrigin) ? "B P" : options.SmsGlobalOrigin,
            ["destination"] = Destination(mobile),
            ["message"] = string.Format(System.Globalization.CultureInfo.InvariantCulture, DefaultMessage, code),
        });
        await pipeline.ExecuteAsync(async ct =>
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, Host + "/sms") { Content = new StringContent(body, Encoding.UTF8, "application/json") };
            request.Headers.Authorization = AuthenticationHeaderValue.Parse(Mac(options.SmsGlobalApiKey!, options.SmsGlobalApiSecret!, time.GetUtcNow().ToUnixTimeSeconds(), RandomNumberGenerator.GetInt32(0, 10_000_000), "POST", "/v2/sms"));
            using var response = await http.CreateClient(ClientName).SendAsync(request, ct);
            if (response.IsSuccessStatusCode) return;
            var text = await response.Content.ReadAsStringAsync(ct);
            var status = (int)response.StatusCode;
            if (status is >= 400 and < 500) throw new DependencyRejectedException("sms", status, NamesDestination(text) ? "destination" : null);
            throw new HttpRequestException($"sms answered {status}");
        }, cancellationToken);
    }

    private static bool NamesDestination(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.TryGetProperty("errors", out var errors) && errors.ValueKind == JsonValueKind.Object && errors.TryGetProperty("destination", out _);
        }
        catch (JsonException) { return false; }
    }
}

/// <summary>
/// The one way this server sends an SMS (<c>decorators/send-otp.ts</c>). 1) the country policy; 2) SMSGlobal must be configured, else refuse rather than skip the code; 3) send, and a provider
/// error is logged with its own answer and refused with a 503, never waved through, because a sign-in without its second factor is an authentication bypass. ONE exception: a 400 naming
/// the <c>destination</c> means the number cannot receive an SMS, a 422 <c>invalid-mobile</c>. Verifying a code is not gated, so a code sent before the allowlist narrowed still redeems.
/// </summary>
public sealed class SmsGateway(SmsGlobalClient client, SmsCountryPolicy policy, GwcOptions options, ILogger<SmsGateway> logger, ISmsDevelopmentSink? development = null)
{
    public SmsCountryPolicy Policy => policy;

    /// <summary>Checked before any row is written (registration asks it first), so a refused number leaves nothing behind.</summary>
    public SmsOutcome CheckDestination(string mobile, string route, Guid? accountId = null)
    {
        var decision = policy.Resolve(mobile);
        if (decision.Allowed) return SmsOutcome.Sent;
        logger.LogWarning("SMS_BLOCKED_COUNTRY {Route} {AccountId} {DialingCode} {Country} {Reason} {Destination}", route, accountId, decision.DialingCode, decision.Name, SmsCountryPolicy.Wire(decision.Reason!.Value), decision.MaskedDestination);
        return SmsOutcome.DestinationNotAllowed;
    }

    public async Task<SmsOutcome> SendOtpAsync(string mobile, string code, string route, Guid? accountId, CancellationToken cancellationToken)
    {
        if (CheckDestination(mobile, route, accountId) is var gate && gate != SmsOutcome.Sent) return gate;
        var masked = SmsCountryPolicy.Mask(SmsGlobalClient.Destination(mobile));
        var devLog = options.EffectiveSmsDevLog && development is not null;

        // In development the code is ALSO printed (the real SMS is still sent), and a provider refusal is printed and swallowed, so sign-in never depends on the destination being a real number.
        if (devLog)
        {
            development!.Write($"SMS (development) code {code} for {masked}");
            if (!client.HasCredentials) { development.Write($"SMS (development): SMSGlobal is not configured, so only the terminal has the code for {masked}"); return SmsOutcome.Sent; }
        }
        else if (!client.HasCredentials)
        {
            logger.LogError("SMSGlobal is not configured, no code was sent {Route} {Destination}", route, masked);
            return SmsOutcome.Unavailable;
        }

        try
        {
            await client.SendCodeAsync(mobile, code, cancellationToken);
            return SmsOutcome.Sent;
        }
        catch (DependencyRejectedException rejected) when (rejected.Code == "destination" && !devLog)
        {
            logger.LogWarning("SMS_DESTINATION_REFUSED {Route} {Destination} {ProviderStatus}", route, masked, rejected.Status);
            return SmsOutcome.DestinationInvalid;
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            if (devLog) { development!.Write($"SMS (development): SMSGlobal refused {masked}: {ex.GetType().Name}"); return SmsOutcome.Sent; }
            logger.LogError("SMS_PROVIDER_ERROR {Route} {Destination} {Failure}", route, masked, ex is DependencyRejectedException r ? $"status {r.Status}" : ex.GetType().Name);
            return SmsOutcome.Unavailable;
        }
    }
}

/// <summary>Where the development code goes: a plain console line, NOT the structured logger, which redacts one-time codes centrally. Reading the code is the whole purpose; constitution 4.0.0 records the exception, and config refuses it in production.</summary>
public interface ISmsDevelopmentSink { void Write(string line); }

public sealed class ConsoleSmsSink : ISmsDevelopmentSink
{
    public void Write(string line) => Console.Out.WriteLine(line);
}

public static class SmsModule
{
    public static IServiceCollection AddGwcSms(this IServiceCollection services, GwcOptions options)
    {
        services.AddHttpClient(SmsGlobalClient.ClientName);
        services.AddSingleton(new SmsCountryPolicy(options.SmsBlockedCountries, options.SmsAllowedCountries));
        services.AddSingleton<SmsGlobalClient>();
        if (options.EffectiveSmsDevLog) services.AddSingleton<ISmsDevelopmentSink, ConsoleSmsSink>();
        services.AddSingleton<SmsGateway>();
        return services;
    }
}
