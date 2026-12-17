using Gwc.Architecture.Tests.Rules;
using Gwc.Architecture.Tests.Support;
using Gwc.Server;
using Gwc.Server.Generated.Model;
using Gwc.Server.Platform.Http.Json;
using V = Gwc.Architecture.Tests.Violators;

namespace Gwc.Architecture.Tests;

internal static class Subjects
{
    public static Binary Server { get; } = Binary.Of(typeof(ServerHost).Assembly, "Gwc.Server");

    /// <summary>This test assembly, read as if its <c>Violators</c> namespace were a server.</summary>
    public static Binary Violators { get; } = Binary.Of(typeof(V.Platform.PlatformThing).Assembly, "Gwc.Architecture.Tests.Violators");

    private const string Prefix = "Gwc.Architecture.Tests.Violators.";

    /// <summary>The distinct types a rule's messages complain about, without the shared namespace prefix, sorted: what a counter-assertion compares with the list of types marked V.</summary>
    public static string[] Offenders(IEnumerable<string> violations) =>
        [.. violations.Select(v => v[..v.IndexOfAny([' ', ':'])]).Select(n => n.StartsWith(Prefix, StringComparison.Ordinal) ? n[Prefix.Length..] : n).Distinct().Order(StringComparer.Ordinal)];
}

public sealed class SliceIsolationTests
{
    [Fact]
    public void No_slice_of_the_server_reaches_into_another()
    {
        // The IL reader must be able to see the server at all (it has many types today even though Features is still empty).
        Assert.NotEmpty(Subjects.Server.TopLevelTypes);
        Assert.Empty(LayerRules.SliceIsolation(Subjects.Server));
    }

    [Fact]
    public void The_rule_catches_each_kind_of_reach_and_only_those()
    {
        var offenders = Subjects.Offenders(LayerRules.SliceIsolation(Subjects.Violators));

        Assert.Equal(
        [
            "Features.Orders.OrdersWiringReachesOtherShared",
            "Features.Orders.Place.AdapterReach",
            "Features.Orders.Place.OtherDomainSharedReach",
            "Features.Orders.Place.OtherDomainSliceReach",
            "Features.Orders.Place.SiblingReach",
            "Features.Orders._Shared.SharedReachesIntoSlice",
            "Features.Orders._Shared.SharedUsesOtherDomainShared",
        ], offenders);
    }

    [Fact]
    public void A_message_says_what_reached_what()
    {
        var message = LayerRules.SliceIsolation(Subjects.Violators).Single(m => m.Contains("SiblingReach", StringComparison.Ordinal));

        Assert.Contains("the Orders.Place slice", message, StringComparison.Ordinal);
        Assert.Contains("the Orders.Cancel slice", message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("Gwc.Server.Features", "Root", "", "")]
    [InlineData("Gwc.Server.Features.Auth", "Domain", "Auth", "")]
    [InlineData("Gwc.Server.Features.Auth._Shared", "Shared", "Auth", "")]
    [InlineData("Gwc.Server.Features.Auth.Contracts", "Contracts", "Auth", "")]
    [InlineData("Gwc.Server.Features.Auth.SignIn", "Slice", "Auth", "SignIn")]
    [InlineData("Gwc.Server.Features.Auth.SignIn.Deep.Er", "Slice", "Auth", "SignIn")]
    public void A_namespace_is_placed_by_its_segments(string ns, string kind, string domain, string slice) =>
        Assert.Equal(new Place(Enum.Parse<PlaceKind>(kind), domain, slice), Place.Of(ns, "Gwc.Server"));
}

public sealed class PlatformIndependenceTests
{
    [Fact]
    public void Platform_integrations_and_generated_code_never_reference_Features()
    {
        Assert.NotEmpty(Subjects.Server.InNamespace("Gwc.Server.Platform"));
        Assert.Empty(LayerRules.PlatformIndependence(Subjects.Server));
    }

    [Fact]
    public void The_rule_catches_each_lower_layer_that_reaches_up_and_only_those() =>
        Assert.Equal(
        [
            "Generated.GeneratedReachesIntoFeatures",
            "Integrations.IntegrationReachesIntoFeatures",
            "Platform.ReachesIntoFeatures",
        ], Subjects.Offenders(LayerRules.PlatformIndependence(Subjects.Violators)));

    [Fact]
    public void The_composition_root_is_outside_Platform_because_it_has_to_know_the_features()
    {
        // ServerHost registers and maps every domain, so it cannot sit where the rule above applies.
        Assert.Equal("Gwc.Server", typeof(ServerHost).Namespace);
    }
}

public sealed class HttpContextOnlyInEndpointsTests
{
    [Fact]
    public void No_class_of_Features_but_an_endpoint_sees_the_HTTP_types()
    {
        Assert.Empty(LayerRules.HttpContextOutsideEndpoints(Subjects.Server));
    }

    [Fact]
    public void The_rule_catches_a_signature_a_body_a_closure_and_the_accessor_and_leaves_the_endpoints_alone() =>
        Assert.Equal(
        [
            "Features.Orders.Place.HandlerCastingToHttp",
            "Features.Orders.Place.HandlerWithClosure",
            "Features.Orders.Place.HandlerWithHttpContext",
            "Features.Orders._Shared.AccessorUser",
        ], Subjects.Offenders(LayerRules.HttpContextOutsideEndpoints(Subjects.Violators)));

    [Fact]
    public void The_reader_sees_a_dependency_that_exists_only_in_a_method_body()
    {
        var type = Subjects.Violators.TopLevelTypes.Single(t => t.Name == "HandlerCastingToHttp");

        // The signature says `object`; the HttpContext is only in the body, which is why a rule that reads signatures alone would miss it.
        Assert.DoesNotContain(type.Methods.Where(m => m.Name == "Status").SelectMany(m => m.Parameters), p => p.ParameterType.Name == "HttpContext");
        Assert.Contains(Binary.Dependencies(type), r => r.FullName == "Microsoft.AspNetCore.Http.HttpContext");
    }
}

public sealed class EntitiesStayInsideTests
{
    private static readonly System.Reflection.Assembly ServerAssembly = typeof(ServerHost).Assembly;

    [Fact]
    public void The_entity_namespace_the_rule_looks_for_is_where_the_scaffolded_entities_are()
    {
        // If the model tool ever wrote them elsewhere, IsEntity would match nothing and every check below would pass for the wrong reason.
        Assert.True(ShapeRules.IsEntity(typeof(AuditLog), "Gwc.Server"));
        Assert.False(ShapeRules.IsEntity(typeof(Gwc.Server.Platform.Cqrs.Unit), "Gwc.Server"));
    }

    [Fact]
    public void No_command_or_query_of_the_server_answers_with_an_entity()
    {
        Assert.Empty(ShapeRules.EntitiesInResults(ShapeRules.TypesOf(ServerAssembly), "Gwc.Server"));
    }

    [Fact]
    public void No_type_on_the_wire_is_or_holds_an_entity()
    {
        var registered = ShapeRules.Registered(typeof(GwcJsonContext));

        Assert.True(registered.Count >= 13, "the JSON context registers the whole problem family; fewer means the attribute reading broke");
        Assert.Empty(ShapeRules.EntitiesInWireTypes(registered, "Gwc.Server"));
    }

    [Fact]
    public void The_rule_catches_a_result_that_is_wraps_or_holds_an_entity_and_only_those() =>
        Assert.Equal(
        [
            "Shapes.CommandReturnsEntity", "Shapes.ReturnsEntity", "Shapes.ReturnsHolder", "Shapes.ReturnsList", "Shapes.ReturnsPagedEntities",
        ], Subjects.Offenders(ShapeRules.EntitiesInResults(ShapeRules.TypesOf(typeof(V.Platform.PlatformThing).Assembly), "Gwc.Architecture.Tests.Violators")));

    [Fact]
    public void The_rule_catches_an_entity_reached_through_a_wire_type()
    {
        var violations = ShapeRules.EntitiesInWireTypes([typeof(V.Shapes.HoldsEntity), typeof(V.Shapes.Projection)], "Gwc.Architecture.Tests.Violators").ToList();

        var one = Assert.Single(violations);
        Assert.Contains("FakeEntity", one, StringComparison.Ordinal);
        Assert.Contains("HoldsEntity.Owner", one, StringComparison.Ordinal);
    }
}

public sealed class NoOpenResponseShapesTests
{
    private static readonly IReadOnlyList<Type> Registered = ShapeRules.Registered(typeof(GwcJsonContext));

    [Fact]
    public void Every_registered_wire_type_declares_all_of_its_members()
    {
        Assert.True(Registered.Count >= 13);
        Assert.Empty(ShapeRules.OpenShapes(Registered, ResponseShapeAllowList.Entries));
    }

    [Fact]
    public void Every_allowance_is_current_explained_and_still_needed()
    {
        Assert.Empty(ShapeRules.StaleAllowances(Registered, ResponseShapeAllowList.Entries));
    }

    [Fact]
    public void The_rule_catches_all_seven_ways_of_being_open()
    {
        var members = ShapeRules.OpenShapes([typeof(V.Shapes.OpenResponse)], []).Select(m => m.Split(' ')[0]).Order(StringComparer.Ordinal).ToArray();

        Assert.Equal(
        [
            "Gwc.Architecture.Tests.Violators.Shapes.OpenResponse.Anything",
            "Gwc.Architecture.Tests.Violators.Shapes.OpenResponse.Bag",
            "Gwc.Architecture.Tests.Violators.Shapes.OpenResponse.Extra",
            "Gwc.Architecture.Tests.Violators.Shapes.OpenResponse.Items",
            "Gwc.Architecture.Tests.Violators.Shapes.OpenResponse.Mapped",
            "Gwc.Architecture.Tests.Violators.Shapes.OpenResponse.Node",
            "Gwc.Architecture.Tests.Violators.Shapes.OpenResponse.Raw",
        ], members);
    }

    [Fact]
    public void A_closed_type_is_left_alone() => Assert.Empty(ShapeRules.OpenShapes([typeof(V.Shapes.ClosedResponse)], []));

    [Fact]
    public void An_open_member_is_found_through_a_member_of_a_registered_type() =>
        Assert.NotEmpty(ShapeRules.OpenShapes([typeof(V.Shapes.NestedOpen)], []));

    [Fact]
    public void An_allowance_with_a_reason_lets_one_member_through_and_no_other()
    {
        var allowance = new OpenShapeAllowance(typeof(V.Shapes.AllowedOpen), "Open", "the category's own field bag");

        Assert.NotEmpty(ShapeRules.OpenShapes([typeof(V.Shapes.AllowedOpen)], []));
        Assert.Empty(ShapeRules.OpenShapes([typeof(V.Shapes.AllowedOpen)], [allowance]));
        Assert.NotEmpty(ShapeRules.OpenShapes([typeof(V.Shapes.OpenResponse)], [allowance]));
        Assert.Empty(ShapeRules.StaleAllowances([typeof(V.Shapes.AllowedOpen)], [allowance]));
    }

    [Fact]
    public void A_stale_or_unexplained_allowance_is_found()
    {
        var gone = new OpenShapeAllowance(typeof(V.Shapes.AllowedOpen), "NoSuchMember", "x");
        var closed = new OpenShapeAllowance(typeof(V.Shapes.ClosedResponse), "A", "x");
        var unexplained = new OpenShapeAllowance(typeof(V.Shapes.AllowedOpen), "Open", " ");

        Assert.NotEmpty(ShapeRules.StaleAllowances([typeof(V.Shapes.AllowedOpen)], [gone]));
        Assert.NotEmpty(ShapeRules.StaleAllowances([typeof(V.Shapes.ClosedResponse)], [closed]));
        Assert.NotEmpty(ShapeRules.StaleAllowances([typeof(V.Shapes.AllowedOpen)], [unexplained]));
    }

    [Theory]
    [InlineData(typeof(string), false)]
    [InlineData(typeof(int), false)]
    [InlineData(typeof(int?), false)]
    [InlineData(typeof(DateTime), false)]
    [InlineData(typeof(List<int>), false)]
    [InlineData(typeof(Dictionary<string, string>), false)]
    [InlineData(typeof(string[]), false)]
    [InlineData(typeof(object), true)]
    [InlineData(typeof(object[]), true)]
    [InlineData(typeof(List<object>), true)]
    [InlineData(typeof(Dictionary<string, object>), true)]
    [InlineData(typeof(IReadOnlyDictionary<string, object?>), true)]
    [InlineData(typeof(System.Text.Json.JsonElement), true)]
    [InlineData(typeof(System.Text.Json.JsonElement?), true)]
    [InlineData(typeof(System.Text.Json.Nodes.JsonObject), true)]
    [InlineData(typeof(System.Text.Json.Nodes.JsonNode), true)]
    [InlineData(typeof(System.Collections.IEnumerable), true)]
    public void A_type_is_open_when_its_content_is_not_declared(Type type, bool open) => Assert.Equal(open, ShapeRules.IsOpen(type));
}

public sealed class PipelineBehaviorsUnconstrainedTests
{
    [Fact]
    public void Every_behaviour_of_the_server_is_unconstrained_beyond_class_and_IRequest()
    {
        var types = ShapeRules.TypesOf(typeof(ServerHost).Assembly);
        var behaviours = types.Where(t => t.IsGenericTypeDefinition && t.Name.EndsWith("Behavior`2", StringComparison.Ordinal)).Select(t => t.Name).Order(StringComparer.Ordinal).ToArray();

        // The rule has to be looking at the behaviours that exist, not at nothing.
        Assert.Equal(["LoggingBehavior`2", "TransactionBehavior`2", "ValidationBehavior`2"], behaviours);
        Assert.Empty(ShapeRules.ConstrainedBehaviours(types));
    }

    [Fact]
    public void The_rule_catches_each_way_of_constraining_one_and_leaves_the_fine_one() =>
        Assert.Equal(
        [
            "Shapes.CommandInterfaceConstrainedBehavior`2", "Shapes.MarkerConstrainedBehavior`2", "Shapes.NewConstrainedBehavior`2", "Shapes.ResponseConstrainedBehavior`2",
        ], Subjects.Offenders(ShapeRules.ConstrainedBehaviours(ShapeRules.TypesOf(typeof(V.Platform.PlatformThing).Assembly))));
}
