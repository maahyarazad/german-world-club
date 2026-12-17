// DELIBERATE VIOLATORS for the shape rules (see Layout.cs). V = the rule must catch it, C = it must not.
#pragma warning disable CA1812, CA1822, CA1050, CA2227, CA1002, CA1819, CS8618
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using DispatchR.Abstractions.Send;
using Gwc.Server.Platform.Cqrs;

namespace Gwc.Architecture.Tests.Violators.Generated.Model
{
    /// <summary>Stands for a scaffolded table class: every column, the password hash included.</summary>
    public class FakeEntity
    {
        public Guid Id { get; set; }
        public string? PasswordHash { get; set; }
    }
}

namespace Gwc.Architecture.Tests.Violators.Shapes
{
    using Gwc.Architecture.Tests.Violators.Generated.Model;

    public sealed record Projection(Guid Id, string Name); // C
    public sealed record HoldsEntity(FakeEntity Owner); // V when reached
    public sealed record Page<T>(IReadOnlyList<T> Items, string? Next);

    public sealed record ReturnsEntity : IQuery<ReturnsEntity, FakeEntity>; // V
    public sealed record ReturnsList : IQuery<ReturnsList, List<FakeEntity>>; // V
    public sealed record ReturnsHolder : IQuery<ReturnsHolder, HoldsEntity>; // V: a member of the result is an entity
    public sealed record ReturnsPagedEntities : IQuery<ReturnsPagedEntities, Page<FakeEntity>>; // V
    public sealed record CommandReturnsEntity : ICommand<CommandReturnsEntity, FakeEntity>; // V
    public sealed record ReturnsProjection : IQuery<ReturnsProjection, Projection>; // C
    public sealed record ReturnsPagedProjections : IQuery<ReturnsPagedProjections, Page<Projection>>; // C
    public sealed record ReturnsNothing : ICommand<ReturnsNothing, Unit>; // C

    public sealed class OpenResponse // V: seven open members
    {
        public object? Anything { get; set; }
        public JsonElement Raw { get; set; }
        public JsonNode? Node { get; set; }
        public Dictionary<string, object?> Bag { get; set; } = [];
        public List<object> Items { get; set; } = [];
        public IDictionary<string, object>? Mapped { get; set; }
        [JsonExtensionData] public Dictionary<string, JsonElement>? Extra { get; set; }
    }

    public sealed class ClosedResponse // C
    {
        public string A { get; set; } = "";
        public List<int> B { get; set; } = [];
        public Dictionary<string, string> C { get; set; } = [];
        public Projection[] D { get; set; } = [];
        public int? E { get; set; }
        public DateTime F { get; set; }
    }

    public sealed class NestedOpen { public OpenResponse Inner { get; set; } = new(); } // V: reached through a member
    public sealed class AllowedOpen { public object? Open { get; set; } }

    // Pipeline behaviours: DispatchR builds every behaviour over every request type.
    public sealed class FineBehavior<TRequest, TResponse> : IPipelineBehavior<TRequest, ValueTask<TResponse>> // C
        where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>
    {
        public required IRequestHandler<TRequest, ValueTask<TResponse>> NextPipeline { get; set; }
        public ValueTask<TResponse> Handle(TRequest request, CancellationToken cancellationToken) => NextPipeline.Handle(request, cancellationToken);
    }

    public sealed class MarkerConstrainedBehavior<TRequest, TResponse> : IPipelineBehavior<TRequest, ValueTask<TResponse>> // V: the failure of spike S2
        where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>, ICommandMarker
    {
        public required IRequestHandler<TRequest, ValueTask<TResponse>> NextPipeline { get; set; }
        public ValueTask<TResponse> Handle(TRequest request, CancellationToken cancellationToken) => NextPipeline.Handle(request, cancellationToken);
    }

    public sealed class NewConstrainedBehavior<TRequest, TResponse> : IPipelineBehavior<TRequest, ValueTask<TResponse>> // V
        where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>, new()
    {
        public required IRequestHandler<TRequest, ValueTask<TResponse>> NextPipeline { get; set; }
        public ValueTask<TResponse> Handle(TRequest request, CancellationToken cancellationToken) => NextPipeline.Handle(request, cancellationToken);
    }

    public sealed class ResponseConstrainedBehavior<TRequest, TResponse> : IPipelineBehavior<TRequest, ValueTask<TResponse>> // V
        where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>
        where TResponse : class
    {
        public required IRequestHandler<TRequest, ValueTask<TResponse>> NextPipeline { get; set; }
        public ValueTask<TResponse> Handle(TRequest request, CancellationToken cancellationToken) => NextPipeline.Handle(request, cancellationToken);
    }

    public sealed class CommandInterfaceConstrainedBehavior<TRequest, TResponse> : IPipelineBehavior<TRequest, ValueTask<TResponse>> // V
        where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>, ICommand<TRequest, TResponse>
    {
        public required IRequestHandler<TRequest, ValueTask<TResponse>> NextPipeline { get; set; }
        public ValueTask<TResponse> Handle(TRequest request, CancellationToken cancellationToken) => NextPipeline.Handle(request, cancellationToken);
    }
}
