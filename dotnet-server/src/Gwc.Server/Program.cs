using Gwc.Server;
using Gwc.Server.Platform.Config;
using Gwc.Server.Platform.Gates;

// The entry point stays short on purpose: the composition is ServerHost.Build (configuration is parsed and refused first, services are
// registered by one call each, the middleware order is Pipeline.cs, the gates run last). Behaviour does not accumulate in this file.
try
{
    ServerHost.Build(args).Run();
    return 0;
}
catch (ConfigurationRefusedException e)
{
    // Names the variable and the rule, never the value.
    await Console.Error.WriteLineAsync(e.Message);
    return 1;
}
catch (BootRefusedException e)
{
    await Console.Error.WriteLineAsync(e.Message);
    return 1;
}

/// <summary>Lets the test host (<c>WebApplicationFactory&lt;Program&gt;</c>) reach the entry point; top-level statements make it internal otherwise.</summary>
public partial class Program;
