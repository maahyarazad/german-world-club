// DELIBERATE VIOLATORS. Nothing here is used by the server. The architecture tests run each rule over this assembly as well as over the
// real one, and require it to catch exactly the types marked V below and none marked C: a rule that finds nothing in the server may be
// clean or may be blind, and only a rule that catches these is known to see.
//
// The layout mirrors the server's (Features/<Domain>/<UseCase>, Features/<Domain>/_Shared, Features/<Domain>/Contracts, Platform,
// Integrations, Generated) under the root namespace Gwc.Architecture.Tests.Violators.
#pragma warning disable CA1812, CA1822, CA1050 // never instantiated, could be static, in a namespace: all irrelevant for a fixture
using Microsoft.AspNetCore.Http;

namespace Gwc.Architecture.Tests.Violators.Platform
{
    public sealed class PlatformThing; // C

    public sealed class ReachesIntoFeatures // V: Platform references Features
    {
        public object Reach() => new Features.Orders.Place.PlaceCommand();
    }
}

namespace Gwc.Architecture.Tests.Violators.Generated
{
    public sealed class GeneratedReachesIntoFeatures // V
    {
        public object Reach() => new Features.Orders._Shared.OrderRules();
    }
}

namespace Gwc.Architecture.Tests.Violators.Integrations
{
    public interface ISmsSender { void Send(string to); }

    public sealed class TwilioSmsSender : ISmsSender // C: an adapter may exist; a feature may not name it
    {
        public void Send(string to) { }
    }

    public sealed class IntegrationReachesIntoFeatures // V
    {
        public object Reach() => new Features.Members.Lookup.LookupHandler();
    }
}

namespace Gwc.Architecture.Tests.Violators.Features.Orders._Shared
{
    public sealed class OrderRules; // C

    public sealed class SharedReachesIntoSlice // V: shared code is what slices depend on, never the reverse
    {
        public object Reach() => new Place.PlaceCommand();
    }

    public sealed class AccessorUser(IHttpContextAccessor accessor) // V: the back door to HttpContext
    {
        public IHttpContextAccessor Accessor { get; } = accessor;
    }

    public sealed class SharedUsesOtherDomainShared // V
    {
        public object Reach() => new Members._Shared.MemberRules();
    }
}

namespace Gwc.Architecture.Tests.Violators.Features.Orders.Contracts
{
    public sealed class OrderRef // C: Contracts may expose its own domain's _Shared
    {
        public object Rules() => new _Shared.OrderRules();
    }
}

namespace Gwc.Architecture.Tests.Violators.Features.Orders.Place
{
    public sealed class PlaceCommand; // C

    public sealed class PlaceHandler // C: own slice, own _Shared, another domain's Contracts, an integration INTERFACE, the platform
    {
        public object Use(Integrations.ISmsSender sms, Platform.PlatformThing platform) =>
            (object)(new PlaceCommand(), new _Shared.OrderRules(), new Members.Contracts.MemberRef(), sms, platform);
    }

    public sealed class SiblingReach // V: another slice of the same domain
    {
        public object Reach() => new Cancel.CancelHandler();
    }

    public sealed class OtherDomainSharedReach // V: another domain's _Shared directly
    {
        public object Reach() => new Members._Shared.MemberRules();
    }

    public sealed class OtherDomainSliceReach // V: another domain's slice
    {
        public object Reach() => new Members.Lookup.LookupHandler();
    }

    public sealed class AdapterReach // V: a concrete integration adapter
    {
        public object Reach() => new Integrations.TwilioSmsSender();
    }

    public static class PlaceEndpoint // C: an endpoint is where HttpContext lives
    {
        public static string Path(HttpContext context) => context.Request.Path;
        public static Func<HttpContext, int> Closure { get; } = static context => context.Response.StatusCode;
    }

    public sealed class HandlerWithHttpContext // V
    {
        public string Path(HttpContext context) => context.Request.Path;
    }

    public sealed class HandlerCastingToHttp // V: in a method body only, nowhere in a signature
    {
        public int Status(object http) => ((HttpContext)http).Response.StatusCode;
    }

    public sealed class HandlerWithClosure // V: a lambda is part of the class that holds it
    {
        public Func<HttpRequest, string> Reader { get; } = static request => request.Method;
    }
}

namespace Gwc.Architecture.Tests.Violators.Features.Orders.Cancel
{
    public sealed class CancelHandler; // C
}

namespace Gwc.Architecture.Tests.Violators.Features.Orders
{
    public static class OrdersEndpoints // C: domain wiring reaches its own slices, its own _Shared and any Contracts
    {
        public static object Map() => (object)(new Place.PlaceCommand(), new Cancel.CancelHandler(), new _Shared.OrderRules(), new Members.Contracts.MemberRef());
        public static string Path(HttpContext context) => context.Request.Path;
    }

    public sealed class OrdersWiringReachesOtherShared // V: wiring may not reach another domain's _Shared
    {
        public object Reach() => new Members._Shared.MemberRules();
    }
}

namespace Gwc.Architecture.Tests.Violators.Features.Members._Shared
{
    public sealed class MemberRules; // C
}

namespace Gwc.Architecture.Tests.Violators.Features.Members.Contracts
{
    public sealed class MemberRef // C
    {
        public object Rules() => new _Shared.MemberRules();
    }
}

namespace Gwc.Architecture.Tests.Violators.Features.Members.Lookup
{
    public sealed class LookupHandler; // C
}
