using System.Reflection;
using Mono.Cecil;
using Mono.Cecil.Cil;

namespace Gwc.Architecture.Tests.Support;

/// <summary>
/// A compiled assembly read as IL, so a rule can ask what each type REFERENCES (a base type, a field, a signature, a local, a call's target,
/// an attribute) and not only what its source says. A <c>using</c> proves nothing: the dependency that matters is the one the compiler emitted.
/// </summary>
internal sealed class Binary
{
    private Binary(ModuleDefinition module, string root) { Module = module; Root = root; }

    public ModuleDefinition Module { get; }

    /// <summary>The namespace the layout is rooted at: <c>Gwc.Server</c> for the server, a stand-in namespace for the violators.</summary>
    public string Root { get; }

    public static Binary Of(Assembly assembly, string root) => new(ModuleDefinition.ReadModule(assembly.Location), root);

    public IEnumerable<TypeDefinition> TopLevelTypes => Module.Types.Where(t => t.Name != "<Module>");

    public IEnumerable<TypeDefinition> InNamespace(string prefix) =>
        TopLevelTypes.Where(t => t.Namespace == prefix || t.Namespace.StartsWith(prefix + ".", StringComparison.Ordinal));

    /// <summary>Everything the type (and every type nested in it: lambdas, closures, state machines) refers to, flattened to its outermost named types.</summary>
    public static IReadOnlyCollection<TypeReference> Dependencies(TypeDefinition top)
    {
        var found = new HashSet<TypeReference>(TypeReferenceComparer.Instance);
        foreach (var type in WithNested(top)) foreach (var reference in Direct(type)) Add(found, reference);
        found.RemoveWhere(r => r.FullName == top.FullName || Outermost(r).FullName == top.FullName);
        return found;
    }

    public static TypeReference Outermost(TypeReference type)
    {
        while (type.DeclaringType is not null) type = type.DeclaringType;
        return type;
    }

    private static IEnumerable<TypeDefinition> WithNested(TypeDefinition type)
    {
        yield return type;
        foreach (var nested in type.NestedTypes) foreach (var inner in WithNested(nested)) yield return inner;
    }

    private static void Add(HashSet<TypeReference> into, TypeReference? reference)
    {
        switch (reference)
        {
            case null or GenericParameter: return;
            case GenericInstanceType generic:
                Add(into, generic.ElementType);
                foreach (var argument in generic.GenericArguments) Add(into, argument);
                return;
            case TypeSpecification specification: // arrays, by-ref, pointers, modifiers
                Add(into, specification.ElementType);
                return;
            default:
                into.Add(reference);
                return;
        }
    }

    private static IEnumerable<TypeReference?> Direct(TypeDefinition type)
    {
        yield return type.BaseType;
        foreach (var @interface in type.Interfaces) yield return @interface.InterfaceType;
        foreach (var attribute in type.CustomAttributes) yield return attribute.AttributeType;
        foreach (var parameter in type.GenericParameters) foreach (var constraint in parameter.Constraints) yield return constraint.ConstraintType;

        foreach (var field in type.Fields)
        {
            yield return field.FieldType;
            foreach (var attribute in field.CustomAttributes) yield return attribute.AttributeType;
        }
        foreach (var property in type.Properties)
        {
            yield return property.PropertyType;
            foreach (var attribute in property.CustomAttributes) yield return attribute.AttributeType;
        }
        foreach (var @event in type.Events) yield return @event.EventType;

        foreach (var method in type.Methods)
        {
            yield return method.ReturnType;
            foreach (var attribute in method.CustomAttributes) yield return attribute.AttributeType;
            foreach (var parameter in method.Parameters)
            {
                yield return parameter.ParameterType;
                foreach (var attribute in parameter.CustomAttributes) yield return attribute.AttributeType;
            }
            foreach (var parameter in method.GenericParameters) foreach (var constraint in parameter.Constraints) yield return constraint.ConstraintType;
            if (!method.HasBody) continue;

            foreach (var variable in method.Body.Variables) yield return variable.VariableType;
            foreach (var handler in method.Body.ExceptionHandlers) yield return handler.CatchType;
            foreach (var instruction in method.Body.Instructions)
            {
                switch (instruction.Operand)
                {
                    case TypeReference operand: yield return operand; break;
                    case FieldReference operand: yield return operand.DeclaringType; yield return operand.FieldType; break;
                    case MethodReference operand:
                        yield return operand.DeclaringType;
                        yield return operand.ReturnType;
                        foreach (var parameter in operand.Parameters) yield return parameter.ParameterType;
                        if (operand is GenericInstanceMethod generic) foreach (var argument in generic.GenericArguments) yield return argument;
                        break;
                }
            }
        }
    }

    private sealed class TypeReferenceComparer : IEqualityComparer<TypeReference>
    {
        public static readonly TypeReferenceComparer Instance = new();
        public bool Equals(TypeReference? x, TypeReference? y) => x?.FullName == y?.FullName;
        public int GetHashCode(TypeReference obj) => obj.FullName.GetHashCode(StringComparison.Ordinal);
    }
}
