
## Argon2 and the empty password (T088)
Node's `argon2` package hashes and verifies an empty password. Konscious refuses to construct with one, so .NET answers "no match". No route can send one (the password schemas have a minimum length), so nothing observable differs; recorded so a future library change is not a surprise.
