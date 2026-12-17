using DispatchR;
using DispatchR.Abstractions.Notification;

namespace Gwc.Server.Platform.Cqrs;

/// <summary>One queued notification: what to call it in a log and how to publish it, typed at the point it was queued.</summary>
internal readonly record struct QueuedNotification(string Name, Func<IMediator, CancellationToken, ValueTask> Publish);

/// <summary>
/// The notifications a command wants published once it has COMMITTED. A handler adds to it; <c>TransactionBehavior</c> publishes after
/// the commit and never before, so a message is persisted before anyone is told about it, and a notification that fails cannot roll the
/// message back (<c>persist-before-notify.test.ts</c>). Scoped, so one request never sees another's.
/// </summary>
public sealed class PendingNotifications
{
    private readonly List<QueuedNotification> _items = [];

    /// <summary>Queued with its own type, so publishing needs no reflection and no <c>dynamic</c>.</summary>
    public void Add<TNotification>(TNotification notification) where TNotification : INotification
    {
        ArgumentNullException.ThrowIfNull(notification);
        _items.Add(new QueuedNotification(typeof(TNotification).Name, (mediator, ct) => mediator.Publish(notification, ct)));
    }

    public int Count => _items.Count;

    /// <summary>Takes everything queued so far and empties the queue, so a notification is published at most once.</summary>
    internal IReadOnlyList<QueuedNotification> Drain()
    {
        var taken = _items.ToArray();
        _items.Clear();
        return taken;
    }

    /// <summary>A rolled-back command publishes nothing.</summary>
    internal void Discard() => _items.Clear();
}
