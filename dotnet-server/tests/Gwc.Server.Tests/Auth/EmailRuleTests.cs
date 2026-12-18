using System.Text.Json;
using Gwc.Server.Platform.Auth;
using Gwc.Server.Tests.Repo;
using Xunit;

namespace Gwc.Server.Tests.Auth;

public sealed class EmailRuleTests
{
    private static readonly string[] Samples =
    [
        "a@b.co", "a@b", "a..b@c.de", ".a@b.de", "a b@c.de", "ü@b.de", "a@b.c", "a+b@sub.example.org", "a@-b.de", "a@b-.de", "a@b.d1", "\"a\"@b.de", "a@[1.2.3.4]",
        "a@b..de", "x@y.museum", "a.@b.de", "A.B_C'D+E-F@Example.COM", "", " a@b.de", "a@b.de ", "a@b.de\n", "a@b.de\r\n", "a@@b.de", "@b.de", "a@.de", "a@b.de.", "o'brien@x.ie", "a-@b.de",
        "a@b.c-d.de", "a@1.de", "very.long.local.part.with.dots@sub.domain.example.org", "a@xn--e1afmkfd.xn--p1ai", "a@b.中国",
    ];

    [RepoFact(Need.NodeModules)]
    public async Task The_email_rule_agrees_with_Zod_on_every_sample()
    {
        var script = "import {z} from 'zod'; const s=JSON.parse(process.argv[1]); process.stdout.write(JSON.stringify(s.map(x=>z.string().email().safeParse(x).success)))";
        var r = await Shell.RunAsync("node", ["--input-type=module", "-e", script, JsonSerializer.Serialize(Samples)], Path.Combine(RepoPaths.DotnetServer, "parity"));
        var zod = JsonSerializer.Deserialize<bool[]>(r.Output)!;
        for (var i = 0; i < Samples.Length; i++) Assert.True(zod[i] == Emails.IsValid(Samples[i]), $"{JsonSerializer.Serialize(Samples[i])}: zod says {zod[i]}, Emails.IsValid says {Emails.IsValid(Samples[i])}");
    }
}
