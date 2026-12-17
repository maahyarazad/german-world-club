namespace Gwc.Server.Tests.Config;

/// <summary>A complete, valid production configuration: the baseline every refusal test removes ONE thing from, so a failure names that one thing.</summary>
internal static class ProductionConfig
{
    public static Dictionary<string, string?> Complete(string databaseUrl = "postgres://gwc_test:gwc_test@127.0.0.1:1/gwc_test") => new()
    {
        ["ASPNETCORE_ENVIRONMENT"] = "Production",
        ["DATABASE_URL"] = databaseUrl,
        ["CANONICAL_ORIGIN"] = "https://example.test",
        ["TRUST_PROXY"] = "1",
        ["KEEP_ALIVE_TIMEOUT_MS"] = "72000",
        ["REDIS_ENABLED"] = "true",
        ["REDIS_URL"] = "redis://127.0.0.1:6379",
        ["JWT_PRIVATE_KEY"] = "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEINTuctv5E1hK1bbY8fdp+K06/nwoy/HU++CXqI9EdVhC\n-----END PRIVATE KEY-----",
        ["JWT_PUBLIC_KEY"] = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAGb9ECWmEzf6FQbrBZ9w7lshQhqowtrbLDFw4rXAxZuE=\n-----END PUBLIC KEY-----",
        ["EXPO_ACCESS_TOKEN"] = "test-expo-token",
    };
}
