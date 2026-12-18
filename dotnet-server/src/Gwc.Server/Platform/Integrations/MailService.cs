using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Gwc.Server.Generated;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Persistence;
using Gwc.Server.Platform.Resilience;
using MailKit;
using MailKit.Net.Smtp;
using MailKit.Security;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using MimeKit;
using Polly;

namespace Gwc.Server.Platform.Integrations;

public sealed record MailMessageSpec(string To, string Template, string SubjectKey, JsonElement Variables);

/// <summary>What the outbox and the instant path hand to a transport. A seam so a test sends nothing: the real one is <see cref="SmtpMailSender"/>.</summary>
public interface IMailSender
{
    bool Configured { get; }
    Task SendAsync(MailMessageSpec message, CancellationToken cancellationToken);
}

public static class MailIds
{
    /// <summary>Derived from the message's content, so a repeat is recognisably the same: sha256("to:template:subjectKey") hex, first 32 characters.</summary>
    public static string MessageId(string to, string template, string subjectKey) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{to}:{template}:{subjectKey}")))[..32];

    /// <summary>How long a failed delivery waits, by attempt. Capped: mail is patient, not abandoned.</summary>
    public static int RetryDelaySeconds(int attempts) => (int)Math.Min(3600, 30L * (1L << Math.Max(0, attempts - 1)));
}

/// <summary>
/// Mail over SMTP (<c>integrations/mail.ts</c>). Declared fallback: enqueue for later. A slow or down mail server delays a mail, never the registration or reset that asked for it; the
/// exception is the email verification code, which is sent in the request and refused with 503 on failure (a late code is a stale code).
/// </summary>
public sealed class SmtpMailSender([FromKeyedServices("mail")] ResiliencePipeline pipeline, GwcOptions options, TimeProvider time) : IMailSender
{
    public bool Configured => !string.IsNullOrEmpty(options.SmtpHost);
    private string Origin => options.CanonicalOrigin?.GetLeftPart(UriPartial.Authority) ?? "";

    /// <summary>The message as it goes on the wire: text and HTML as multipart/alternative, the logo inline by <c>cid:</c>, the same Message-Id on a retry, and the headers that stop auto-responders answering a machine.</summary>
    public MimeMessage Compose(MailMessageSpec message)
    {
        var id = MailIds.MessageId(message.To, message.Template, message.SubjectKey);
        var rendered = MailTemplates.Render(message.Template, message.Variables, Origin, time.GetUtcNow().Year);
        var mime = new MimeMessage { MessageId = $"{id}@german-world-club", Subject = rendered.Subject };
        mime.From.Add(MailboxAddress.Parse(options.EffectiveMailFrom ?? throw new InvalidOperationException("MAIL_FROM or SMTP_USER is not set")));
        mime.To.Add(MailboxAddress.Parse(message.To));
        mime.Headers.Add("Auto-Submitted", "auto-generated");
        mime.Headers.Add("X-Auto-Response-Suppress", "All");

        var body = new BodyBuilder { TextBody = rendered.Text, HtmlBody = rendered.Html };
        var logo = body.LinkedResources.Add("gwc-logo-header.png", Convert.FromBase64String(MailAssets.LogoBase64), new ContentType("image", "png"));
        logo.ContentId = MailTemplates.LogoCid;
        logo.ContentDisposition = new ContentDisposition(ContentDisposition.Inline) { FileName = "gwc-logo-header.png" };
        mime.Body = body.ToMessageBody();
        return mime;
    }

    public async Task SendAsync(MailMessageSpec message, CancellationToken cancellationToken)
    {
        // Thrown, so the outbox keeps the row and says why in last_error.
        if (!Configured) throw new InvalidOperationException("SMTP is not configured (set SMTP_HOST)");
        var mime = Compose(message);
        await pipeline.ExecuteAsync(async ct =>
        {
            // Inside the 10 s the mail breaker allows, so a stuck server fails the attempt instead of pinning the delivery job.
            using var client = new SmtpClient { Timeout = 8_000 };
            // 465 is TLS from the first byte; every other port upgrades with STARTTLS when offered.
            await client.ConnectAsync(options.SmtpHost!, options.SmtpPort, options.SmtpPort == 465 ? SecureSocketOptions.SslOnConnect : SecureSocketOptions.StartTlsWhenAvailable, ct);
            if (!string.IsNullOrEmpty(options.SmtpUser)) await client.AuthenticateAsync(options.SmtpUser, options.SmtpPass ?? "", ct);
            await client.SendAsync(new SendRequest(mime), ct);
            await client.DisconnectAsync(true, ct);
        }, cancellationToken);
    }
}

/// <summary>
/// Outbound mail through the outbox (<c>decorators/mail.ts</c>, migration 021). <see cref="EnqueueAsync"/> writes a row and the <c>mail.deliver</c> job sends it, so mail is in no route's budget. Pass the
/// caller's context when the mail must exist only if its surrounding transaction commits.
/// </summary>
public sealed class MailService(IMailSender sender, IDbContextFactory<GwcDbContext> contexts, GwcOptions options, ILogger<MailService> logger, ISmsDevelopmentSink? development = null)
{
    private const int LeaseSeconds = 300;

    private sealed record DueRow(long Id, string MessageId, string ToAddress, string Template, string Variables, int Attempts);

    public async Task EnqueueAsync(MailMessageSpec message, GwcDbContext? db, CancellationToken cancellationToken)
    {
        var id = MailIds.MessageId(message.To, message.Template, message.SubjectKey);
        var variables = message.Variables.ValueKind == JsonValueKind.Undefined ? "{}" : message.Variables.GetRawText();
        async Task Run(GwcDbContext context) => await context.Database.ExecuteSqlAsync($"""
            INSERT INTO mail_outbox (message_id, to_address, template, variables) VALUES ({id}, {message.To}::citext, {message.Template}, {variables}::jsonb)
            ON CONFLICT (message_id) DO NOTHING
            """, cancellationToken);
        if (db is not null) await Run(db);
        else { await using var own = contexts.CreateDbContext(); await Run(own); }
        // Development only, on purpose: a laptop has no real provider, so without this nobody can finish onboarding locally.
        if (options.IsDevelopment) logger.LogInformation("mail queued (development: contents logged) {To} {Template} {Variables}", message.To, message.Template, variables);
    }

    /// <summary>
    /// Send now, in the request, or not at all, for a one-time code somebody is holding the screen open for. Deliberately NOT backed by the outbox: a code that arrives minutes later is worse than none, and
    /// until delivered it would sit readable in <c>mail_outbox</c>. Returns false on ANY failure (unconfigured, down, slow, breaker open); the caller answers 503 <c>service-unavailable</c> and nothing is written.
    /// </summary>
    public async Task<bool> SendInstantlyAsync(MailMessageSpec message, CancellationToken cancellationToken)
    {
        if (options.IsDevelopment)
        {
            logger.LogInformation("mail sent instantly (development: contents logged) {To} {Template}", message.To, message.Template);
            if (options.EffectiveSmsDevLog && message.Variables.ValueKind == JsonValueKind.Object && message.Variables.TryGetProperty("code", out var code) && code.ValueKind == JsonValueKind.String)
                development?.Write($"Email (development) code {code.GetString()} for {message.To}");
            if (!sender.Configured) return true;
        }
        try
        {
            await sender.SendAsync(message, cancellationToken);
            return true;
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            // The type, never the variables: they hold the code.
            logger.LogWarning("instant mail failed; not queued {Template} {Failure}", message.Template, ex.GetType().Name);
            return false;
        }
    }

    /// <summary>
    /// Drain what is due (the <c>mail.deliver</c> job). Rows are CLAIMED (their next attempt pushed out by a lease) in one short statement, then sent outside any transaction: holding one open across fifty
    /// network round trips would pin a connection for minutes, and the lease makes a crash safe. <c>SKIP LOCKED</c> lets two instances drain at once; the same Message-Id on a retry means a delivery whose
    /// acknowledgement was lost is recognisable as a repeat.
    /// </summary>
    public async Task<int> DeliverDueAsync(int batchSize, CancellationToken cancellationToken)
    {
        await using var db = contexts.CreateDbContext();
        var rows = await db.Database.SqlQuery<DueRow>($"""
            UPDATE mail_outbox SET next_attempt_at = now() + make_interval(secs => {LeaseSeconds})
             WHERE id IN (SELECT id FROM mail_outbox WHERE sent_at IS NULL AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT {batchSize} FOR UPDATE SKIP LOCKED)
            RETURNING id AS "Id", message_id AS "MessageId", to_address::text AS "ToAddress", template AS "Template", variables::text AS "Variables", attempts AS "Attempts"
            """).ToListAsync(cancellationToken);

        var delivered = 0;
        foreach (var row in rows)
        {
            try
            {
                using var vars = JsonDocument.Parse(row.Variables);
                await sender.SendAsync(new(row.ToAddress, row.Template, row.MessageId, vars.RootElement.Clone()), cancellationToken);
                // Cleared once delivered: a verification code or reset token has no business outliving its delivery in a table somebody might dump.
                await db.Database.ExecuteSqlAsync($"UPDATE mail_outbox SET sent_at = now(), variables = '{{}}'::jsonb, last_error = NULL WHERE id = {row.Id}", cancellationToken);
                delivered++;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                var attempts = row.Attempts + 1;
                var error = ex.Message.Length > 500 ? ex.Message[..500] : ex.Message;
                await db.Database.ExecuteSqlAsync($"UPDATE mail_outbox SET attempts = {attempts}, last_error = {error}, next_attempt_at = now() + make_interval(secs => {MailIds.RetryDelaySeconds(attempts)}) WHERE id = {row.Id}", cancellationToken);
            }
        }
        return delivered;
    }

    /// <summary>The reset mail: the token is unique per request, so two resets are two mails.</summary>
    public Task SendResetMailAsync(string email, string token, GwcDbContext? db, CancellationToken cancellationToken) =>
        EnqueueAsync(new(email, "auth.password-reset", token[..Math.Min(16, token.Length)], JsonDocument.Parse(JsonSerializer.Serialize(new Dictionary<string, string> { ["token"] = token })).RootElement.Clone()), db, cancellationToken);
}

public static class MailModule
{
    public static IServiceCollection AddGwcMail(this IServiceCollection services)
    {
        services.AddSingleton<IMailSender, SmtpMailSender>();
        services.AddSingleton<MailService>();
        return services;
    }
}
