namespace Gwc.Server.Platform.Http.Json;

/// <summary>
/// One member of a registered wire type that is open ON PURPOSE: an <c>object</c>, a <c>JsonElement</c>/<c>JsonNode</c>, a <c>[JsonExtensionData]</c>
/// bag or a dictionary of <c>object</c>. With Zod gone, the typed DTO is what stops an undeclared key reaching a client, and an open member is
/// a hole in it; <c>NoOpenResponseShapesTests</c> refuses every one that is not listed here.
/// </summary>
/// <param name="Type">The declaring type, as registered in <see cref="GwcJsonContext"/>.</param>
/// <param name="Member">The property's name.</param>
/// <param name="Reason">Why the shape is genuinely open (it is open in Node's response too), and what bounds it.</param>
public sealed record OpenShapeAllowance(Type Type, string Member, string Reason);

/// <summary>
/// The allow-list. It is empty today and each entry is a decision with a reason, made in the slice that needs it: for example a marketplace
/// listing's category-specific <c>fields</c>, which Node sends as a bag whose keys come from <c>CATEGORY_DEFS</c>. A stale entry (the
/// member is gone, or no longer open) fails its own test, so the list cannot only grow.
/// </summary>
public static class ResponseShapeAllowList
{
    public static IReadOnlyList<OpenShapeAllowance> Entries { get; } = [];
}
