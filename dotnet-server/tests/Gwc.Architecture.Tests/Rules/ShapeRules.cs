using System.Collections;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using DispatchR.Abstractions.Send;
using Gwc.Server.Platform.Cqrs;
using Gwc.Server.Platform.Http.Json;

namespace Gwc.Architecture.Tests.Rules;

/// <summary>
/// The rules about the SHAPE of what leaves the server, read by reflection over the compiled types. They take the types they are to judge, so the same
/// code runs over the real <see cref="GwcJsonContext"/> and over a set of deliberately bad ones.
/// </summary>
internal static class ShapeRules
{
    public static IReadOnlyList<Type> TypesOf(Assembly assembly)
    {
        try { return assembly.GetTypes(); }
        catch (ReflectionTypeLoadException e) { return [.. e.Types.OfType<Type>()]; }
    }

    /// <summary>The types a JSON context is allowed to write or read: the allow-list of the server's JSON, which REPLACES the framework's resolver (<see cref="GwcJson"/>).</summary>
    public static IReadOnlyList<Type> Registered(Type context) =>
        // The attribute keeps its type only as a constructor argument (it has no property for it), so it is read as data.
        [.. CustomAttributeData.GetCustomAttributes(context)
            .Where(d => d.AttributeType == typeof(JsonSerializableAttribute))
            .Select(d => (Type)d.ConstructorArguments[0].Value!)
            .Distinct()];

    private static bool IsFramework(Type type)
    {
        var name = type.Assembly.GetName().Name ?? "";
        return name is "mscorlib" or "netstandard" || name.StartsWith("System", StringComparison.Ordinal) || name.StartsWith("Microsoft", StringComparison.Ordinal);
    }

    private static IEnumerable<Type> Expand(Type type)
    {
        if (type.IsArray) { foreach (var inner in Expand(type.GetElementType()!)) yield return inner; yield break; }
        if (type.IsGenericType)
            foreach (var argument in type.GetGenericArguments()) foreach (var inner in Expand(argument)) yield return inner;
        if (!type.IsGenericParameter) yield return type;
    }

    /// <summary>Every own (non-framework) type reachable from <paramref name="roots"/> through property types, generic arguments, element types and declared derived types.</summary>
    public static IReadOnlyDictionary<Type, string> Reachable(IEnumerable<Type> roots)
    {
        var seen = new Dictionary<Type, string>();
        var queue = new Queue<(Type Type, string Path)>();
        foreach (var root in roots) queue.Enqueue((root, root.Name));
        while (queue.Count > 0)
        {
            var (type, path) = queue.Dequeue();
            foreach (var part in Expand(type))
            {
                var own = part.IsGenericType ? part.GetGenericTypeDefinition() : part;
                if (IsFramework(own) || !seen.TryAdd(own, path)) continue;
                foreach (var property in Properties(own)) queue.Enqueue((property.PropertyType, path + "." + property.Name));
                foreach (var derived in own.GetCustomAttributes<JsonDerivedTypeAttribute>()) queue.Enqueue((derived.DerivedType, path + "<" + derived.DerivedType.Name + ">"));
            }
        }
        return seen;
    }

    private static IEnumerable<PropertyInfo> Properties(Type type) => type.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
        .Where(p => p.GetIndexParameters().Length == 0);

    // ------------------------------------------------------------------------------------------------------------------------------
    // An entity is never a response

    public static bool IsEntity(Type type, string root) => (type.Namespace ?? "").StartsWith(root + ".Generated.Model", StringComparison.Ordinal);

    /// <summary>The result type of every command and query: what the handler hands back, and so what an endpoint can put on the wire.</summary>
    public static IEnumerable<(Type Request, Type Result)> Results(IEnumerable<Type> types)
    {
        foreach (var type in types.Where(t => t.IsClass && !t.ContainsGenericParameters))
            foreach (var @interface in type.GetInterfaces().Where(i => i.IsGenericType))
            {
                var definition = @interface.GetGenericTypeDefinition();
                if (definition == typeof(ICommand<,>) || definition == typeof(IQuery<,>)) yield return (type, @interface.GetGenericArguments()[1]);
            }
    }

    public static IEnumerable<string> EntitiesInResults(IEnumerable<Type> types, string root)
    {
        foreach (var (request, result) in Results(types))
            foreach (var (type, path) in Reachable([result]).Where(r => IsEntity(r.Key, root)).Select(r => (r.Key, r.Value)))
                yield return $"{request.FullName}: its result reaches the entity {type.FullName} (via {path}): answer with a projection into a record of its own";
    }

    public static IEnumerable<string> EntitiesInWireTypes(IEnumerable<Type> registered, string root)
    {
        foreach (var (type, path) in Reachable(registered).Where(r => IsEntity(r.Key, root)).Select(r => (r.Key, r.Value)))
            yield return $"{type.FullName} is on the wire (via {path}): an entity carries every column, password and token hashes included";
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // No open response shapes

    public static bool IsOpen(Type type)
    {
        if (type == typeof(object) || type == typeof(JsonElement) || type == typeof(JsonDocument) || typeof(JsonNode).IsAssignableFrom(type)) return true;
        if (type == typeof(IEnumerable) || type == typeof(IList) || type == typeof(ICollection) || type == typeof(IDictionary) || type == typeof(ArrayList) || type == typeof(Hashtable)) return true;
        if (type.IsArray) return IsOpen(type.GetElementType()!);
        return type.IsGenericType && type.GetGenericArguments().Any(IsOpen);
    }

    public static IEnumerable<(Type Declaring, MemberInfo Member, string Why)> OpenMembers(IEnumerable<Type> registered)
    {
        foreach (var type in Reachable(registered).Keys)
        {
            var bags = new HashSet<string>(StringComparer.Ordinal);
            foreach (var member in type.GetMembers(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.DeclaredOnly))
                if ((member is PropertyInfo || member is FieldInfo) && member.GetCustomAttribute<JsonExtensionDataAttribute>() is not null)
                {
                    bags.Add(member.Name);
                    yield return (type, member, "is a [JsonExtensionData] bag: any key at all reaches the client");
                }
            // A bag is usually also an open type (a dictionary of JsonElement); it is one finding, with the sharper reason above.
            foreach (var property in Properties(type).Where(p => IsOpen(p.PropertyType) && !bags.Contains(p.Name)))
                yield return (type, property, $"has the open type {property.PropertyType.Name}: its content is not declared");
        }
    }

    public static IEnumerable<string> OpenShapes(IEnumerable<Type> registered, IReadOnlyList<OpenShapeAllowance> allowed) =>
        OpenMembers(registered)
            .Where(open => !allowed.Any(a => a.Type == open.Declaring && a.Member == open.Member.Name))
            .Select(open => $"{open.Declaring.FullName}.{open.Member.Name} {open.Why}; declare its shape, or add it to ResponseShapeAllowList with the reason it is open");

    /// <summary>An allowance must name a member that exists, is still open, and says why; one that does not is a leftover that would hide a future change.</summary>
    public static IEnumerable<string> StaleAllowances(IEnumerable<Type> registered, IReadOnlyList<OpenShapeAllowance> allowed)
    {
        var open = OpenMembers(registered).Select(o => (o.Declaring, o.Member.Name)).ToHashSet();
        foreach (var entry in allowed)
        {
            if (string.IsNullOrWhiteSpace(entry.Reason)) yield return $"{entry.Type.FullName}.{entry.Member} is allowed with no reason";
            if (!open.Contains((entry.Type, entry.Member))) yield return $"{entry.Type.FullName}.{entry.Member} is allowed but is not an open member of a registered type (remove the entry)";
        }
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // Pipeline behaviours stay unconstrained (spike S2)

    /// <summary>
    /// <c>AddDispatchR</c> builds EVERY behaviour over EVERY request type with <c>MakeGenericType</c>, so a behaviour that is constrained to a
    /// subset of requests (commands only, say) throws <c>ArgumentException</c> at boot. A behaviour asks <c>request is ICommandMarker</c> at run time instead.
    /// </summary>
    public static IEnumerable<string> ConstrainedBehaviours(IEnumerable<Type> types)
    {
        foreach (var type in types.Where(t => t.IsClass && t.IsGenericTypeDefinition && t.GetInterfaces().Any(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IPipelineBehavior<,>))))
        {
            var parameters = type.GetGenericArguments();
            if (parameters.Length != 2) { yield return $"{type.FullName} must have exactly the parameters TRequest and TResponse"; continue; }
            var (request, response) = (parameters[0], parameters[1]);
            const GenericParameterAttributes Special = GenericParameterAttributes.SpecialConstraintMask;

            if ((request.GenericParameterAttributes & Special) != GenericParameterAttributes.ReferenceTypeConstraint)
                yield return $"{type.FullName}: TRequest must be constrained to `class` and to nothing else special (no struct, no new())";

            var constraints = request.GetGenericParameterConstraints();
            if (constraints.Length != 1 || !IsRequestOver(constraints[0], request, response))
                yield return $"{type.FullName}: TRequest may be constrained only to IRequest<TRequest, ValueTask<TResponse>>, but is constrained to [{string.Join(", ", constraints.Select(c => c.Name))}]";

            if ((response.GenericParameterAttributes & Special) != 0 || response.GetGenericParameterConstraints().Length != 0)
                yield return $"{type.FullName}: TResponse must be unconstrained";
        }
    }

    private static bool IsRequestOver(Type constraint, Type request, Type response)
    {
        if (!constraint.IsGenericType || constraint.GetGenericTypeDefinition() != typeof(IRequest<,>)) return false;
        var arguments = constraint.GetGenericArguments();
        return arguments[0] == request && arguments[1].IsGenericType && arguments[1].GetGenericTypeDefinition() == typeof(ValueTask<>) && arguments[1].GetGenericArguments()[0] == response;
    }
}
