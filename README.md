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
| AWS | Price List Bulk API (EC2, S3) | eu-north-1, Stockholm | Ingen |
| Azure | Retail Prices API | swedencentral, Sweden Central | Ingen |
| Google Cloud | Cloud Billing Catalog API | europe-north1, Finland | `GCP_API_KEY` |
| Scaleway | Public product catalog | nl-ams-1, Amsterdam | Ingen |
| OVHcloud | Public order catalog | EU | Ingen |
| Hetzner | Cloud API | hel1, Helsinki | `HETZNER_API_TOKEN` |
| Valutakurser | ECB:s referenskurser | | Ingen |

Utan nyckel behåller Google Cloud sina tidigare, handinlagda värden och Hetzner hoppas över.
Nycklarna läggs in under *Settings → Secrets and variables → Actions* i det här repot.

Det som inte hämtas automatiskt behålls från förra versionen av filen och underhålls
för hand: `network` (trafik, lastbalanserare, CDN) och `managed_services`.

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
- `network`, `managed_services`, `software.windows_license_uplift_percent`.

Överst finns `generated_at`, `exchange_rates` (1 USD i andra valutor, från ECB) och
`sources` (vad som hämtades automatiskt och när).

Formatet är bakåtkompatibelt med version 1: appen kan läsa filen även om den inte
känner till de nya fälten.
