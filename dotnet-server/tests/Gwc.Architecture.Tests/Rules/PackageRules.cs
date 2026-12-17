using System.Xml.Linq;
using Gwc.Architecture.Tests.Support;

namespace Gwc.Architecture.Tests.Rules;

internal static class PackageRules
{
    private static readonly string[] Elements = ["PackageReference", "PackageVersion", "PackageDownload", "GlobalPackageReference"];

    /// <summary>
    /// A package whose id is exactly <paramref name="forbidden"/> (case-insensitive) in one project or props document. Exact, because
    /// <c>DispatchR.Mediator</c> and <c>DispatchR.Mediator.Abstractions</c> are the packages the plan chose: the bare <c>DispatchR</c> id is a
    /// different package on the feed and is the one a copied README line would add.
    /// </summary>
    public static IEnumerable<string> PackageId(string path, string xml, string forbidden)
    {
        var document = XDocument.Parse(xml);
        foreach (var element in document.Descendants().Where(e => Elements.Contains(e.Name.LocalName)))
            foreach (var attribute in new[] { "Include", "Update" })
                if (string.Equals(element.Attribute(attribute)?.Value, forbidden, StringComparison.OrdinalIgnoreCase))
                    yield return $"{path}: <{element.Name.LocalName} {attribute}=\"{forbidden}\"> is the wrong package id";
    }

    /// <summary>Every project and props document of the repository (build output and node_modules left out), with a path relative to dotnet-server.</summary>
    public static IEnumerable<(string Path, string Xml)> Documents()
    {
        foreach (var full in Directory.EnumerateFiles(Repo.Root, "*", SearchOption.AllDirectories))
        {
            var extension = Path.GetExtension(full);
            if (extension is not (".csproj" or ".props" or ".targets")) continue;
            var relative = Path.GetRelativePath(Repo.Root, full).Replace('\\', '/');
            if (relative.Split('/').Any(s => s is "obj" or "bin" or "node_modules")) continue;
            yield return (relative, File.ReadAllText(full));
        }
    }
}
