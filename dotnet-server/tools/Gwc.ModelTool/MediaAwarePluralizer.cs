using Microsoft.EntityFrameworkCore.Design;

namespace Gwc.ModelTool;

/// <summary>
/// The scaffolder's own pluralizer, except that it leaves <c>media</c> alone. Left to itself it singularises the
/// table <c>thread_post_media</c> to the class <c>ThreadPostMedium</c> (four tables are affected), and a class that
/// is named after a word nobody uses is a name nobody can search for. Every other word goes to the original.
/// </summary>
internal sealed class MediaAwarePluralizer(IPluralizer inner) : IPluralizer
{
    private static bool IsMedia(string name) => name.EndsWith("Media", StringComparison.Ordinal) || name.EndsWith("media", StringComparison.Ordinal);

    public string Pluralize(string identifier) => IsMedia(identifier) ? identifier : inner.Pluralize(identifier);

    public string Singularize(string identifier) => IsMedia(identifier) ? identifier : inner.Singularize(identifier);
}
