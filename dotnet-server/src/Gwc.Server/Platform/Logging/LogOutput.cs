using System.Globalization;
using Serilog.Core;
using Serilog.Events;
using Serilog.Formatting;

namespace Gwc.Server.Platform.Logging;

/// <summary>
/// Where the log lines go when it is not the process's stdout. Production registers nothing and the server writes to <see cref="Console.Out"/>
/// (the supervisor owns the file and its rotation); a test registers one over a <see cref="StringWriter"/> so it can read, line by line, what
/// a real request caused to be written.
/// </summary>
public sealed class LogOutput(TextWriter writer)
{
    public TextWriter Writer { get; } = writer;
}

/// <summary>
/// Renders each event to a string first and writes it with ONE call under a lock, so two requests logging at once cannot interleave their
/// lines. <see cref="Console.Out"/> is looked up per event, not captured at start-up, so a redirect made after the logger was built still works.
/// </summary>
internal sealed class WriterSink(ITextFormatter formatter, Func<TextWriter> output) : ILogEventSink
{
    private readonly Lock _gate = new();

    public void Emit(LogEvent logEvent)
    {
        using var buffer = new StringWriter(CultureInfo.InvariantCulture);
        formatter.Format(logEvent, buffer);
        var line = buffer.ToString();
        var writer = output();
        lock (_gate)
        {
            writer.Write(line);
            writer.Flush();
        }
    }
}

/// <summary>
/// The last line of defence: the finished JSON line is scrubbed of emails, JWTs and long token runs (<see cref="Errors.FaultScrubber.ScrubSecrets"/>)
/// before it is written. The property-name list cannot see inside a string, and a string is where an exception message puts a value ("no
/// member with email a@b.c"). Scrubbing the rendered line, not the property, is what covers the exception text, which is not a property.
/// </summary>
internal sealed class ScrubbingFormatter(ITextFormatter inner) : ITextFormatter
{
    public void Format(LogEvent logEvent, TextWriter output)
    {
        using var buffer = new StringWriter(CultureInfo.InvariantCulture);
        inner.Format(logEvent, buffer);
        output.Write(Errors.FaultScrubber.ScrubSecrets(buffer.ToString()));
    }
}
