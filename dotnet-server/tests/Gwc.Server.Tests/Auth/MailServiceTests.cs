using System.Text.Json;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Integrations;
using Gwc.Server.Platform.Resilience;
using Gwc.Server.Tests.Fixtures;
using Gwc.Server.Tests.Repo;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using MimeKit;
using Xunit;

namespace Gwc.Server.Tests.Auth;

public sealed class MailComposeTests
{
    private static GwcOptions Options() => GwcOptions.Parse(name => name switch
    {
        "DATABASE_URL" => "postgres://gwc_test:x@127.0.0.1:1/gwc_test", "NODE_ENV" => "test", "SMTP_HOST" => "smtp.invalid", "MAIL_FROM" => "club@club.example", "CANONICAL_ORIGIN" => "https://club.example", _ => null,
    });

    private static JsonElement Vars(string json) => JsonDocument.Parse(json).RootElement.Clone();

    [Fact]
    public void A_message_is_multipart_text_and_html_with_the_logo_inline_and_the_machine_headers_Node_sets()
    {
        var sender = new SmtpMailSender(DependencyPipelines.Build(Dependencies.Mail), Options(), TimeProvider.System);
        var mime = sender.Compose(new("anna@example.org", "onboarding.email-code", "s", Vars("""{"code":"123456"}""")));

        Assert.Equal("club@club.example", mime.From.Mailboxes.Single().Address);
        Assert.Equal("anna@example.org", mime.To.Mailboxes.Single().Address);
        Assert.Equal($"{MailIds.MessageId("anna@example.org", "onboarding.email-code", "s")}@german-world-club", mime.MessageId);
        Assert.Equal("auto-generated", mime.Headers["Auto-Submitted"]);
        Assert.Equal("All", mime.Headers["X-Auto-Response-Suppress"]);
        Assert.StartsWith("123456 – ", mime.Subject, StringComparison.Ordinal);

        // MimeKit nests the inline logo with the HTML it belongs to: alternative(text, related(html, logo)).
        var alternative = Assert.IsType<MultipartAlternative>(mime.Body);
        Assert.Equal("text/plain", ((MimePart)alternative[0]).ContentType.MimeType);
        var related = Assert.IsType<MultipartRelated>(alternative[1]);
        Assert.Equal("text/html", ((MimePart)related[0]).ContentType.MimeType);
        var logo = related.OfType<MimePart>().Single(static p => p.ContentId == "gwc-logo");
        Assert.Equal("image/png", logo.ContentType.MimeType);
        Assert.Equal("inline", logo.ContentDisposition!.Disposition);
        Assert.Contains("cid:gwc-logo", ((TextPart)related[0]).Text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Without_an_smtp_host_a_send_throws_so_the_outbox_keeps_the_row_and_says_why()
    {
        var options = GwcOptions.Parse(name => name switch { "DATABASE_URL" => "postgres://gwc_test:x@127.0.0.1:1/gwc_test", "NODE_ENV" => "test", _ => null });
        var sender = new SmtpMailSender(DependencyPipelines.Build(Dependencies.Mail), options, TimeProvider.System);
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => sender.SendAsync(new("a@b.c", "onboarding.approved", "s", Vars("{}")), default));
        Assert.Equal("SMTP is not configured (set SMTP_HOST)", ex.Message);
    }

    [Fact]
    public async Task The_message_id_and_the_retry_schedule_are_Nodes()
    {
        Needs.Require(Need.NodeModules);
        var r = await Shell.RunAsync("node", ["-e", "const c=require('crypto');process.stdout.write(c.createHash('sha256').update(['anna@example.org','auth.password-reset','abc'].join(':')).digest('hex').slice(0,32))"], RepoPaths.DotnetServer);
        Assert.Equal(r.Output.Trim(), MailIds.MessageId("anna@example.org", "auth.password-reset", "abc"));
        Assert.Equal([30, 60, 120, 240, 480, 960, 1920, 3600, 3600], Enumerable.Range(1, 9).Select(MailIds.RetryDelaySeconds));
        Assert.Equal(30, MailIds.RetryDelaySeconds(0));
        Assert.Equal(3600, MailIds.RetryDelaySeconds(200));
    }
}

[Collection(DatabaseCollection.Name)]
public sealed class MailOutboxTests(DbFixture fixture)
{
    private sealed class FakeSender(bool configured = true) : IMailSender
    {
        public bool Configured => configured;
        public List<MailMessageSpec> Sent { get; } = [];
        public Func<MailMessageSpec, Exception?> Fail { get; set; } = static _ => null;
        public Task SendAsync(MailMessageSpec message, CancellationToken cancellationToken) =>
            Fail(message) is { } ex ? Task.FromException(ex) : Task.Run(() => Sent.Add(message), cancellationToken);
    }

    private sealed class Contexts(DbFixture f) : IDbContextFactory<Gwc.Server.Platform.Persistence.GwcDbContext>
    {
        public Gwc.Server.Platform.Persistence.GwcDbContext CreateDbContext() => f.NewContext();
    }

    private static GwcOptions Options(string env = "test") => GwcOptions.Parse(name => name switch { "DATABASE_URL" => "postgres://gwc_test:x@127.0.0.1:1/gwc_test", "NODE_ENV" => env, "SMS_DEV_LOG" => "false", _ => null });
    private static JsonElement Vars(string json) => JsonDocument.Parse(json).RootElement.Clone();
    private MailService Service(FakeSender sender, string env = "test") => new(sender, new Contexts(fixture), Options(env), NullLogger<MailService>.Instance);

    private async Task<(string? Variables, DateTime? SentAt, int Attempts, string? LastError)> RowAsync(string to)
    {
        await using var db = fixture.NewContext();
        var r = await db.Database.SqlQuery<Row>($"""SELECT variables::text AS "Variables", sent_at AS "SentAt", attempts AS "Attempts", last_error AS "LastError" FROM mail_outbox WHERE to_address = {to}::citext""").SingleAsync();
        return (r.Variables, r.SentAt, r.Attempts, r.LastError);
    }
    private sealed record Row(string? Variables, DateTime? SentAt, int Attempts, string? LastError);

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_queued_mail_is_sent_once_its_variables_are_cleared_and_a_repeat_enqueue_adds_nothing()
    {
        var to = TestRows.Email("mail");
        var sender = new FakeSender(); var svc = Service(sender);
        var message = new MailMessageSpec(to, "auth.password-reset", "tok123", Vars("""{"token":"tok123"}"""));
        await svc.EnqueueAsync(message, null, default);
        await svc.EnqueueAsync(message, null, default); // same message id: ON CONFLICT DO NOTHING

        await svc.DeliverDueAsync(500, default); // other rows may be due too: assert on THIS one
        Assert.Single(sender.Sent, m => m.To == to);
        var row = await RowAsync(to);
        Assert.NotNull(row.SentAt);
        Assert.Equal("{}", row.Variables); // a reset token has no business outliving its delivery
        await svc.DeliverDueAsync(500, default);
        Assert.Single(sender.Sent, m => m.To == to); // counter-assertion: a sent row is not sent again
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_failed_send_stays_in_the_outbox_with_the_reason_and_waits_before_the_next_attempt()
    {
        var to = TestRows.Email("mailfail");
        var sender = new FakeSender { Fail = m => m.To.StartsWith("mailfail", StringComparison.Ordinal) ? new InvalidOperationException("SMTP is down") : null };
        var svc = Service(sender);
        await svc.EnqueueAsync(new(to, "onboarding.approved", "k", Vars("""{"name":"Anna"}""")), null, default);
        await svc.DeliverDueAsync(500, default);
        var row = await RowAsync(to);
        Assert.Null(row.SentAt);
        Assert.Equal(1, row.Attempts);
        Assert.Equal("SMTP is down", row.LastError);
        Assert.Contains("Anna", row.Variables, StringComparison.Ordinal); // kept for the retry
        sender.Fail = _ => null;
        await svc.DeliverDueAsync(500, default);
        Assert.DoesNotContain(sender.Sent, m => m.To == to); // not due again for 30 s
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task A_mail_enqueued_in_a_transaction_that_rolls_back_never_exists()
    {
        var to = TestRows.Email("mailtx");
        var svc = Service(new FakeSender());
        await using (var db = fixture.NewContext())
        {
            await using var tx = await db.Database.BeginTransactionAsync();
            await svc.EnqueueAsync(new(to, "onboarding.approved", "k", Vars("{}")), db, default);
            await tx.RollbackAsync();
        }
        await using var read = fixture.NewContext();
        Assert.Equal(0, await read.Database.SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM mail_outbox WHERE to_address = {to}::citext").SingleAsync());
    }

    [RepoFact(Need.ScratchDatabase)]
    public async Task An_instant_mail_that_fails_reports_false_and_writes_nothing_anywhere()
    {
        var to = TestRows.Email("instant");
        var sender = new FakeSender { Fail = _ => new TimeoutException() };
        Assert.False(await Service(sender).SendInstantlyAsync(new(to, "onboarding.email-code", "s", Vars("""{"code":"123456"}""")), default));
        var ok = new FakeSender();
        Assert.True(await Service(ok).SendInstantlyAsync(new(to, "onboarding.email-code", "s", Vars("""{"code":"123456"}""")), default));
        Assert.Single(ok.Sent);
        await using var db = fixture.NewContext();
        Assert.Equal(0, await db.Database.SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM mail_outbox WHERE to_address = {to}::citext").SingleAsync());
    }
}
