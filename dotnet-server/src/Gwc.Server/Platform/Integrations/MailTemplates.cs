using System.Globalization;
using System.Text.Json;
using Gwc.Server.Generated;

namespace Gwc.Server.Platform.Integrations;

public sealed record RenderedMail(string Subject, string Text, string Html);

/// <summary>
/// The content of every mail the server sends, by template key (<c>integrations/mail-templates.ts</c>). German first, then English, because a member has no stored language preference to choose by.
/// Each mail is text AND HTML from the same blocks. A template with no text is a bug, not a mail to send half-empty: it throws, and the outbox keeps the row with that as its last error.
/// </summary>
public static class MailTemplates
{
    public const string LogoCid = "gwc-logo";
    private static readonly int CodeMinutes = (int)Math.Round(MailAssets.EmailCodeTtlSeconds / 60.0, MidpointRounding.AwayFromZero);
    private static readonly int ResetMinutes = (int)Math.Round(AuthConstants.PasswordResetTtlSeconds / 60.0, MidpointRounding.AwayFromZero);

    private sealed record Content(string Subject, string Heading, MailBlock[] De, MailBlock[] En);

    /// <summary>JavaScript's <c>String(value)</c> for what a JSON variable can be; absent and null are the empty string.</summary>
    private static string Str(JsonElement vars, string name) =>
        vars.ValueKind == JsonValueKind.Object && vars.TryGetProperty(name, out var v) ? Str(v) : "";

    private static string Str(JsonElement v) => v.ValueKind switch
    {
        JsonValueKind.Null or JsonValueKind.Undefined => "",
        JsonValueKind.String => v.GetString() ?? "",
        JsonValueKind.True => "true",
        JsonValueKind.False => "false",
        _ => v.GetRawText(),
    };

    private static string Greeting(string name, bool de) => name.Length > 0 ? (de ? $"Hallo {name}," : $"Hello {name},") : (de ? "Hallo," : "Hello,");
    private static MailBlock P(string text) => new MailBlock.P(text);

    /// <summary>JavaScript's <c>encodeURIComponent</c>: everything but <c>A-Z a-z 0-9 - _ . ! ~ * ' ( )</c> percent-encoded as UTF-8.</summary>
    internal static string EncodeUriComponent(string value)
    {
        var sb = new System.Text.StringBuilder();
        foreach (var b in System.Text.Encoding.UTF8.GetBytes(value))
        {
            var c = (char)b;
            if (b < 128 && (char.IsAsciiLetterOrDigit(c) || "-_.!~*'()".Contains(c, StringComparison.Ordinal))) sb.Append(c);
            else sb.Append('%').Append(b.ToString("X2", CultureInfo.InvariantCulture));
        }
        return sb.ToString();
    }

    private static RenderedMail Finish(Content c, string origin, string logoSrc, int year)
    {
        var text = $"{MailLayout.BlocksToText(c.De)}\n\nGerman World Club\n\n———\n\n{MailLayout.BlocksToText(c.En)}\n\nGerman World Club\n";
        var html = MailLayout.Render(new EmailHtmlInput(origin, logoSrc, c.Subject, c.Heading, [new("de", c.De), new("en", c.En)]), year);
        return new(c.Subject, text, html);
    }

    /// <param name="logoDataUri">Embed the logo as a <c>data:</c> URI so a file opens in a browser on its own (the preview). Never for a sent mail: Gmail and Outlook strip those.</param>
    public static RenderedMail Render(string template, JsonElement vars, string origin, int year, bool logoDataUri = false)
    {
        var logoSrc = logoDataUri ? $"data:image/png;base64,{MailAssets.LogoBase64}" : $"cid:{LogoCid}";
        switch (template)
        {
            case "onboarding.email-code":
            {
                var code = Str(vars, "code");
                var name = Str(vars, "name");
                return Finish(new($"{code} – Ihr Bestätigungscode / your confirmation code", "Ihr Bestätigungscode / Your confirmation code",
                [
                    P(Greeting(name, true)), P("Ihr Code zur Bestätigung Ihrer E-Mail-Adresse lautet:"), new MailBlock.Code(code, "Code"),
                    P($"Er ist {CodeMinutes} Minuten gültig. Falls Sie keinen Code angefordert haben, können Sie diese Nachricht ignorieren."),
                ],
                [
                    P(Greeting(name, false)), P("Your code to confirm your email address is:"), new MailBlock.Code(code, "Code"),
                    P($"It is valid for {CodeMinutes} minutes. If you did not ask for a code, you can ignore this message."),
                ]), origin, logoSrc, year);
            }
            case "auth.password-reset":
            {
                var link = $"{origin}/konsole/passwort?token={EncodeUriComponent(Str(vars, "token"))}";
                return Finish(new("Passwort zurücksetzen / Reset your password", "Passwort zurücksetzen / Reset your password",
                [
                    P("Hallo,"), P("über den folgenden Link legen Sie ein neues Passwort fest:"), new MailBlock.Button("Neues Passwort festlegen", link), new MailBlock.Link(link),
                    P($"Der Link ist {ResetMinutes} Minuten gültig und nur einmal verwendbar. Alle angemeldeten Sitzungen werden dabei beendet. Falls Sie das nicht angefordert haben, ignorieren Sie diese Nachricht – Ihr Passwort bleibt unverändert."),
                ],
                [
                    P("Hello,"), P("Use the following link to set a new password:"), new MailBlock.Button("Set a new password", link), new MailBlock.Link(link),
                    P($"The link is valid for {ResetMinutes} minutes and works once. Every signed-in session is ended when you use it. If you did not ask for this, ignore this message – your password stays as it is."),
                ]), origin, logoSrc, year);
            }
            case "onboarding.address-in-use":
                return Finish(new("Registrierung mit Ihrer E-Mail-Adresse / Registration with your email address", "Registrierung mit Ihrer E-Mail-Adresse / Registration with your email address",
                [
                    P("Hallo,"), P("soeben wurde versucht, mit dieser E-Mail-Adresse eine Mitgliedschaft zu beantragen. Für diese Adresse besteht bereits ein Konto."),
                    P("Waren Sie das, melden Sie sich einfach an – bei vergessenem Passwort über „Passwort vergessen?“. Waren Sie es nicht, müssen Sie nichts tun."),
                    new MailBlock.Button("Zur Anmeldung", $"{origin}/konsole/anmelden"),
                ],
                [
                    P("Hello,"), P("Someone just tried to apply for membership with this email address. An account already exists for it."),
                    P("If that was you, simply sign in – use \"Forgot password?\" if you need to. If it was not you, there is nothing to do."),
                    new MailBlock.Button("Sign in", $"{origin}/konsole/anmelden"),
                ]), origin, logoSrc, year);
            case "onboarding.approved":
            {
                var name = Str(vars, "name");
                return Finish(new("Willkommen im German World Club / Welcome to the German World Club", "Willkommen im German World Club / Welcome to the German World Club",
                [
                    P(Greeting(name, true)), P("Ihre Mitgliedschaft wurde bestätigt. Sie können sich jetzt in der App und in der Web-App anmelden."), new MailBlock.Button("Jetzt anmelden", $"{origin}/konsole"),
                ],
                [
                    P(Greeting(name, false)), P("Your membership has been approved. You can now sign in in the app and in the web application."), new MailBlock.Button("Sign in now", $"{origin}/konsole"),
                ]), origin, logoSrc, year);
            }
            case "onboarding.thank-you":
            {
                var name = Str(vars, "name");
                return Finish(new("Vielen Dank für Ihren Antrag / Thank you for your application", "Vielen Dank für Ihren Antrag / Thank you for your application",
                [
                    P(Greeting(name, true)),
                    P("vielen Dank für Ihren Mitgliedsantrag beim German World Club. Die Prüfung kann bis zu 48 Stunden dauern. Sobald eine Entscheidung vorliegt, informieren wir Sie per E-Mail."),
                    new MailBlock.Rows([("Status", "In Prüfung"), ("Dauer", "bis zu 48 Stunden")]),
                ],
                [
                    P(Greeting(name, false)),
                    P("Thank you for applying to the German World Club. The approval process may take up to 48 hours. We will email you as soon as a decision has been made."),
                    new MailBlock.Rows([("Status", "Under review"), ("Duration", "Up to 48 hours")]),
                ]), origin, logoSrc, year);
            }
            case "onboarding.denied":
            {
                // Staff-written free text: it reaches the HTML only through the layout's escaping.
                var name = Str(vars, "name");
                var reason = Str(vars, "reason");
                return Finish(new("Ihr Mitgliedsantrag / Your membership application", "Ihr Mitgliedsantrag / Your membership application",
                [
                    P(Greeting(name, true)), P("Ihr Mitgliedsantrag wurde leider nicht angenommen."),
                    .. reason.Length > 0 ? new MailBlock[] { new MailBlock.Quote([("Begründung", reason)]) } : [],
                ],
                [
                    P(Greeting(name, false)), P("Unfortunately, your membership application was not accepted."),
                    .. reason.Length > 0 ? new MailBlock[] { new MailBlock.Quote([("Reason", reason)]) } : [],
                ]), origin, logoSrc, year);
            }
            case "messaging.new-message":
                return NewMessage(vars, origin, logoSrc, year);
            default:
                throw new InvalidOperationException($"no mail text for template \"{template}\"");
        }
    }

    // Feature 020: a message about a listing. The mail links to the conversation; replies to the mail itself are not read, which the text says in both languages.
    private static RenderedMail NewMessage(JsonElement vars, string origin, string logoSrc, int year)
    {
        var title = Str(vars, "listingTitle");
        var count = (int)Math.Max(1, Count(vars));
        var lines = new List<(string Who, string Text)>();
        if (vars.ValueKind == JsonValueKind.Object && vars.TryGetProperty("messages", out var messages) && messages.ValueKind == JsonValueKind.Array)
            foreach (var m in messages.EnumerateArray()) lines.Add((Str(m, "senderName"), Str(m, "body")));
        var link = $"{origin}/konsole/mitglied/nachrichten/{EncodeUriComponent(Str(vars, "conversationId"))}";
        MailBlock[] More(bool de) => count > lines.Count && lines.Count > 0 ? [P(de ? $"… und {count - lines.Count} weitere." : $"… and {count - lines.Count} more.")] : [];
        MailBlock[] Quoted() => lines.Count > 0 ? [new MailBlock.Quote(lines)] : [];
        var recipient = Str(vars, "recipientName");

        return Finish(new(
            count > 1 ? $"{count} neue Nachrichten zu „{title}“ / {count} new messages about \"{title}\"" : $"Neue Nachricht zu „{title}“ / New message about \"{title}\"",
            count > 1 ? "Neue Nachrichten / New messages" : "Neue Nachricht / New message",
            [
                P(Greeting(recipient, true)),
                P($"{(count > 1 ? $"Sie haben {count} neue Nachrichten" : "Sie haben eine neue Nachricht")} zu Ihrer Unterhaltung über „{title}“."),
                .. Quoted(), .. More(true), new MailBlock.Button("Zur Unterhaltung", link), new MailBlock.Link(link),
                P("Antworten auf diese E-Mail werden nicht gelesen – bitte antworten Sie über den Link."),
            ],
            [
                P(Greeting(recipient, false)),
                P($"{(count > 1 ? $"You have {count} new messages" : "You have a new message")} in your conversation about \"{title}\"."),
                .. Quoted(), .. More(false), new MailBlock.Button("Open the conversation", link), new MailBlock.Link(link),
                P("Replies to this email are not read – please answer through the link."),
            ]), origin, logoSrc, year);
    }

    /// <summary>JavaScript's <c>Number(x) || 1</c> for a JSON value: a number, or a string that reads as one; anything else (NaN, 0, absent) is 1.</summary>
    private static double Count(JsonElement vars)
    {
        if (vars.ValueKind != JsonValueKind.Object || !vars.TryGetProperty("count", out var c)) return 1;
        var n = c.ValueKind switch
        {
            JsonValueKind.Number => c.GetDouble(),
            JsonValueKind.String when double.TryParse(c.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) => parsed,
            JsonValueKind.True => 1,
            _ => double.NaN,
        };
        return double.IsNaN(n) || n == 0 ? 1 : n;
    }
}
