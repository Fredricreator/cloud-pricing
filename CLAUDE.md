# CLAUDE.md

Vägledning för Claude Code när den arbetar i det här repot.

## Om projektet

`cloud-pricing` är grunden för ett verktyg som jämför molnkostnader mellan AWS, Azure och GCP i Nordeuropa. Repot innehåller än så länge bara prisdata (`pricing.json`). Det finns ingen applikationskod, inga beroenden och inget bygg- eller testflöde ännu.

- GitHub: https://github.com/Fredricreator/cloud-pricing (standardgren: `main`)
- Svara och skriv dokumentation på svenska om inget annat sägs.

## Datamodell: `pricing.json`

En toppnivånyckel per leverantör (`aws`, `azure`, `gcp`) plus `regions.primary` (`northern-europe`).

Varje leverantör har samma sektioner:

| Sektion | Innehåll | Enhet |
|---|---|---|
| `region` | Leverantörens regionkod (`eu-north-1`, `swedencentral`, `europe-north1`) | – |
| `compute.general` / `.memory` / `.compute` | Lista med `{ instance, vcpu, ram, price_per_hour }` | ram i GB, pris per timme |
| `storage.<nyckel>` | `{ type, price_per_gb_month }` | per GB och månad |
| `databases.postgresql` / `.sqlserver_standard` | `{ service, instances, storage_per_gb_month }`, licensen ingår för SQL Server. Se README. | per timme, per GB och månad |
| `network` | `egress_per_gb`, `load_balancer_hour`, `cdn_per_gb` | |
| `managed_services` | `managed_database_hour`, `kubernetes_cluster_hour` | per timme |
| `compute.burstable` | Som `compute.general`, plus `baseline_vcpu`: vCPU som ingår dygnet runt | pris per timme |
| `software.windows_license_uplift_percent` | Påslag i procent för Windows-licens | % |

Valuta anges inte i filen. Priserna ser ut att vara i USD, on-demand och Linux. Bekräfta med användaren innan något byggs som förutsätter det.

### Kända inkonsekvenser att hantera

- **Lagringsnycklarna skiljer sig mellan leverantörerna.** AWS har `block_gp`, `block_high_perf`, `object_standard` och `archive`. Azure har `block_standard`, `block_premium`, `object_hot` och `archive`. GCP har `block_standard`, `block_high_perf`, `object_standard` och `archive`. Kod som jämför leverantörer behöver en mappning till gemensamma kategorier (standardblock, högpresterande block, objekt, arkiv), eller så normaliseras nycklarna i JSON-filen. Fråga användaren innan nycklar byts.
- **GCP:** serierna N2, N2D och E2. N4 och N4D kräver Hyperdisk, som inte prissätts, och är därför inte med.
- Priserna är ungefärliga och manuellt inlagda. Uppdatera dem inte från minnet. Hämta dem från leverantörernas prissidor eller pris-API:er när det behövs, och skriv i commit-meddelandet när de hämtades.

## Konventioner

- Håll `pricing.json` giltig JSON med 2 blankstegs indrag och samma struktur för alla leverantörer.
- När en ny leverantör, region eller tjänst läggs till ska alla tre leverantörerna få motsvarande fält, eller så dokumenteras luckan här.
- Uppdatera den här filen när applikationskod, beroenden eller bygg- och testkommandon tillkommer.

## Lokal miljö (Windows)

- Git finns i `C:\Program Files\Git\cmd\git.exe` men ligger inte alltid i PATH i Claudes skal. Använd hela sökvägen om `git` inte hittas.
- `winget` finns inte på maskinen.
- Arbeta på grenar och öppna PR mot `main`. Pusha inte direkt till `main`.
