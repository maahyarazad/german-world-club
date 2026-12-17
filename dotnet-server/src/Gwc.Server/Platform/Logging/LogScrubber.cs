using Serilog.Core;
using Serilog.Events;

namespace Gwc.Server.Platform.Logging;

/// <summary>
/// Central redaction (FR-048), configured once on the logger so it applies to code not yet written: doing it per call site fails on the
/// first forgotten one. It is the port of Node's <c>REDACT_PATHS</c>, and a SUPERSET of it: Node's paths are <c>req.body.x</c> and one-level
/// wildcards (<c>*.email</c>), and this removes a sensitive name at any depth, because a log call nests a body under its own key and an
/// exception's data under another. A value under such a name is replaced whole, structure included.
/// <para>
/// The names are compared without case, <c>_</c> and <c>-</c>, so <c>password_hash</c>, <c>PasswordHash</c> and <c>x-csrf-token</c> are one
/// each. The list is the maintained contract: <c>ScrubberTests</c> asserts every one of Node's names is covered.
/// </para>
/// </summary>
public sealed class LogScrubber : ILogEventEnricher
{
    public const string Redacted = "[redacted]";
    private const int MaxDepth = 8;

    /// <summary>Normalised (lower case, no <c>_</c> or <c>-</c>). Node's list, plus the server's own secrets by their configuration names.</summary>
    private static readonly HashSet<string> Names = new(StringComparer.Ordinal)
    {
        "authorization", "cookie", "setcookie", "xcsrftoken",
        "password", "newpassword", "code", "otp", "token", "refreshtoken", "accesstoken", "email", "mobile", "phone", "billing",
        "codehash", "tokenhash", "passwordhash",
        // The server's own secrets, so a configuration value can never be logged by name.
        "databaseurl", "ragdatabaseurl", "jwtprivatekey", "smtppass", "smsglobalapisecret", "smsglobalapikey", "fcmprivatekey",
        "expoaccesstoken", "anthropicapikey", "mediasecretaccesskey", "mediaaccesskeyid",
    };

    public static IReadOnlySet<string> SensitiveNames => Names;

    public static bool IsSensitive(string name)
    {
        Span<char> buffer = name.Length <= 128 ? stackalloc char[name.Length] : new char[name.Length];
        var n = 0;
        foreach (var c in name)
        {
            if (c is '_' or '-') continue;
            buffer[n++] = char.ToLowerInvariant(c);
        }
        return Names.GetAlternateLookup<ReadOnlySpan<char>>().Contains(buffer[..n]);
    }

    public void Enrich(LogEvent logEvent, ILogEventPropertyFactory propertyFactory)
    {
        ArgumentNullException.ThrowIfNull(logEvent);
        foreach (var property in logEvent.Properties.ToArray())
        {
            var clean = IsSensitive(property.Key) ? new ScalarValue(Redacted) : Walk(property.Value, 0);
            if (!ReferenceEquals(clean, property.Value)) logEvent.AddOrUpdateProperty(new LogEventProperty(property.Key, clean));
        }
    }

    /// <summary>Returns the same instance when nothing under it is sensitive, so an ordinary event allocates nothing.</summary>
    private static LogEventPropertyValue Walk(LogEventPropertyValue value, int depth)
    {
        if (depth >= MaxDepth) return value;
        switch (value)
        {
            case StructureValue structure:
            {
                // The first change copies the unchanged prefix; from then on every property is copied, cleaned or not.
                List<LogEventProperty>? rewritten = null;
                for (var i = 0; i < structure.Properties.Count; i++)
                {
                    var p = structure.Properties[i];
                    var clean = IsSensitive(p.Name) ? new ScalarValue(Redacted) : Walk(p.Value, depth + 1);
                    if (rewritten is null && ReferenceEquals(clean, p.Value)) continue;
                    rewritten ??= [.. structure.Properties.Take(i)];
                    rewritten.Add(new LogEventProperty(p.Name, clean));
                }
                return rewritten is null ? value : new StructureValue(rewritten, structure.TypeTag);
            }
            case DictionaryValue dictionary:
            {
                var changed = false;
                var items = new List<KeyValuePair<ScalarValue, LogEventPropertyValue>>(dictionary.Elements.Count);
                foreach (var (key, element) in dictionary.Elements)
                {
                    var clean = key.Value is string name && IsSensitive(name) ? new ScalarValue(Redacted) : Walk(element, depth + 1);
                    changed |= !ReferenceEquals(clean, element);
                    items.Add(new(key, clean));
                }
                return changed ? new DictionaryValue(items) : value;
            }
            case SequenceValue sequence:
            {
                var changed = false;
                var items = new List<LogEventPropertyValue>(sequence.Elements.Count);
                foreach (var element in sequence.Elements)
                {
                    var clean = Walk(element, depth + 1);
                    changed |= !ReferenceEquals(clean, element);
                    items.Add(clean);
                }
                return changed ? new SequenceValue(items) : value;
            }
            default:
                return value;
        }
    }
}
