# Supabase PostgreSQL trust anchor

`supabase-root-2021.crt` is a **public CA certificate**, not a private key.
It was downloaded over verified HTTPS from:

https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt

SHA-256 fingerprint:
`80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`

The certificate expires on 26 April 2031. `lib/databaseTls.ts` checks validity,
requires CA status and enables certificate/hostname verification. The bundle is
used automatically for Supabase pooler and direct database hostnames. Other
PostgreSQL providers use the system roots unless `ARTIQ_DATABASE_CA_FILE` names
an explicitly trusted CA file. Never replace it with an unverified peer's root.

Node `pg` receives an explicit verified `ssl` object after URL SSL parameters
are removed, preventing the URL parser from overriding verification. Prisma's
native engine receives `sslmode=require`, `sslaccept=strict` and `sslcert` pointing
to the CA. These are different driver interfaces; `sslcert` is not passed to pg.

Read-only checks verified Node connections to both Supabase endpoints. Prisma's
native engine still reported P1011 on the audit Mac despite strict CA settings;
it must be retested on the target Linux environment/current provider certificate
chain before a future migration. This is never worked around by turning off
certificate verification. See `docs/SECURITY-REMEDIATION.md`.

The owner's official dashboard download on 16 December 2026 was verified
byte-identical to this bundled certificate. After the owner enabled Supabase
SSL enforcement, both poolers' client and backend hops verified as TLS 1.3.
Native Prisma on the audit Mac remains blocked: Apple's native verifier reports
excessive server-leaf lifetime (1,825 days) and missing Server Authentication EKU.
Replacing this correct root CA cannot repair the provider-managed leaf. No trust
exception or verification bypass was installed. See the TLS follow-up report.
