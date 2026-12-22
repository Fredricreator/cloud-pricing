# cloud-pricing

Prisdata för molnkostnadsjämförelsen på ShouldWeMoveToTheCloud
([cloud-shift-cost-compass](https://github.com/Fredricreator/cloud-shift-cost-compass)).
Appen läser `pricing.json` direkt från grenen `main`, så en ändring här slår
igenom på sidan utan ny publicering.

## Hur priserna uppdateras

`scripts/update-pricing.mjs` hämtar priser från leverantörernas öppna prislistor
och skriver om `pricing.json`. GitHub Action **Uppdatera priser** kör skriptet
varje måndag och committar bara om något pris har ändrats. Den kan också köras
för hand under fliken *Actions*.

| Leverantör | Källa | Region | Nyckel |
|---|---|---|---|
| AWS | Price List Bulk API (EC2, S3, EFS, RDS och licenser för SQL Server) | eu-north-1, Stockholm | Ingen |
| Azure | Retail Prices API | swedencentral, Sweden Central | Ingen |
| Google Cloud | Cloud Billing Catalog API | europe-north1, Finland | `GCP_API_KEY` |
| Scaleway | Public product catalog | nl-ams-1, Amsterdam | Ingen |
| OVHcloud | Public order catalog | EU | Ingen |
| Hetzner | Cloud API | hel1, Helsinki | `HETZNER_API_TOKEN` |
| Valutakurser | ECB:s referenskurser | | Ingen |

Utan nyckel behåller Google Cloud sina tidigare, handinlagda värden och Hetzner hoppas över.
Nycklarna läggs in under *Settings → Secrets and variables → Actions* i det här repot.

Det som inte hämtas automatiskt behålls från förra versionen av filen och underhålls
för hand: `network` (trafik, lastbalanserare, CDN) och `managed_services.managed_database_hour`.

## Köra lokalt

Kräver Node.js 20 eller nyare.

```powershell
node scripts/update-pricing.mjs --dry-run   # visa vad som skulle bli, skriv inget
node scripts/update-pricing.mjs             # skriv om pricing.json
```

## Format (schema_version 2)

Alla priser är i USD utan moms. Varje leverantör (`aws`, `azure`, `gcp`, och under
`european` även `scaleway`, `ovhcloud` och `hetzner`) har:

- `compute.general`, `compute.memory`, `compute.compute`: listor med
  `instance`, `vcpu`, `ram` (GB), `price_per_hour` (Linux, on-demand),
  `windows_price_per_hour`, `reserved_1yr_per_hour`, `reserved_3yr_per_hour` och
  `spot_per_hour`. Fält som saknas är `null`.
- `storage.<nyckel>`: `{ type, price_per_gb_month }`. Nycklarna skiljer sig mellan
  leverantörerna, se appens `getStoragePricePerGB()`.
- `compute.burstable`: små maskiner som bara går på full fart korta stunder (AWS T3, Azure Basv2, Google E2 med delad
  processor). `baseline_vcpu` är hur många vCPU de klarar dygnet runt. Välj dem bara när lasten ryms där. Andelarna är
  inlagda för hand i `BURSTABLE` i skriptet, från leverantörernas dokumentation 2026-12-22.
- `managed_services.kubernetes_cluster_hour`: avgiften per kluster och timme (EKS, AKS Standard, GKE). Hämtas automatiskt.
- `databases.postgresql` och `databases.sqlserver_standard`: `{ service, instances, storage_per_gb_month }`.
  `instances` har samma fält som `compute`, men utan Windows- och spotpris. Se nedan.
- `network`, `managed_services`, `software.windows_license_uplift_percent`.

### Databaser

Priserna gäller en databasserver utan reservserver. `null` betyder att leverantören inte
har något avtalspris i listan. I SQL Server-priset ingår licensen, som aldrig får rabatt med avtal.

- **AWS:** PostgreSQL på Graviton (m8g, r8g). SQL Server på m7i och r7i, där licensen för SQL Server
  och Windows ligger i en egen prislista (`AmazonRDSOCPULicenseFees`). Från 2xlarge är hypertrådning
  avstängd, så bara hälften av storlekens vCPU:er behöver licens. `vcpu` är storleken, inte antalet licenser.
- **Azure:** PostgreSQL Flexible Server (Ddsv5, Edsv5), Azure SQL Database och SQL Managed Instance.
  Minne per vCore (5,1, 7 och 13,6 GB) kommer från Microsofts dokumentation.
- **Google Cloud:** Cloud SQL Enterprise edition, 4 eller 6,5 GB minne per vCPU. Rabatten med avtal är 25 %
  (1 år) och 52 % (3 år). Licensen för SQL Server (0,13 USD per vCPU och timme) finns inte
  i API:et. Den är inlagd för hand i skriptet från prissidan, läst 2026-12-22. Kontrollera den två gånger per år.
- Minst 4 vCPU licensieras för SQL Server hos AWS och Google.

Överst finns `generated_at`, `exchange_rates` (1 USD i andra valutor, från ECB) och
`sources` (vad som hämtades automatiskt och när).

Formatet är bakåtkompatibelt med version 1: appen kan läsa filen även om den inte
känner till de nya fälten.
