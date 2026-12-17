using DispatchR.Abstractions.Send;

namespace Gwc.Server.Platform.Cqrs;

/// <summary>
/// A non-generic marker so a behaviour can ask <c>request is ICommandMarker</c>. A behaviour constrained to <c>ICommand&lt;,&gt;</c>
/// would be the natural way and DispatchR cannot register it: it builds every behaviour over every request type and
/// <c>MakeGenericType</c> throws at boot (spike S2, <c>spike-results.md</c>).
/// </summary>
public interface ICommandMarker;

/// <summary>A request that changes state: it runs in one transaction (<c>TransactionBehavior</c>), may take row locks, and may queue notifications that are published after the commit.</summary>
public interface ICommand<TSelf, TResult> : IRequest<TSelf, ValueTask<Result<TResult>>>, ICommandMarker
    where TSelf : class, ICommand<TSelf, TResult>;

/// <summary>A request that reads. It opens no transaction unless the Node code did (the slice says so).</summary>
public interface IQuery<TSelf, TResult> : IRequest<TSelf, ValueTask<Result<TResult>>>
    where TSelf : class, IQuery<TSelf, TResult>;
