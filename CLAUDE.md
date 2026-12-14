# CLAUDE.md

Vägledning för Claude Code när den arbetar i det här repot.

## Om projektet

`cloud-pricing` är ett verktyg som jämför molnkostnader mellan AWS, Azure och GCP i Nordeuropa. Det består av prisdata (`pricing.json`) och en statisk jämförelsesida. Sidan har inga beroenden, inget byggsteg och inga tester ännu.

## Filer

- `index.html`, `styles.css`, `app.js`: jämförelsesidan i ren HTML/CSS/JS. `app.js` hämtar `pricing.json` med `fetch` och räknar ut månadskostnaden per leverantör.
- `serve.ps1`: en liten statisk webbserver i PowerShell. Python och Node finns inte på maskinen.
- `.claude/launch.json`: konfigurationen `site` som Claude använder för att förhandsgranska sidan.

## Köra sidan lokalt

`fetch` fungerar inte via `file://`, så sidan måste servas över HTTP:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File serve.ps1 -Port 8080
```

Öppna sedan http://localhost:8080/. Claude startar samma server med `preview_start` och namnet `site`.

## Beräkningsmodell (`app.js`)

- **Servrar:** den billigaste instansen i vald kategori med minst angivet antal vCPU och RAM, multiplicerat med timmar och antal servrar. Om Windows är valt läggs `windows_license_uplift_percent` på. Om en leverantör saknar en passande instans visas en varning, och leverantören kan inte bli billigast.
- **Lagring:** GB multiplicerat med `price_per_gb_month`, via `STORAGE_MAP` (se nedan).
- **Nätverk:** trafik och CDN räknas per GB, lastbalanserare per timme.
- **Hanterade tjänster:** databaser och Kubernetes-kluster räknas per timme.
- Antal timmar per månad är 730 som standard.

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
| `network` | `egress_per_gb`, `load_balancer_hour`, `cdn_per_gb` | |
| `managed_services` | `managed_database_hour`, `kubernetes_cluster_hour` | per timme |
| `software.windows_license_uplift_percent` | Påslag i procent för Windows-licens | % |

Valuta anges inte i filen. Priserna ser ut att vara i USD, on-demand och Linux. Bekräfta med användaren innan något byggs som förutsätter det.

### Kända inkonsekvenser att hantera

- **Lagringsnycklarna skiljer sig mellan leverantörerna.** AWS har `block_gp`, `block_high_perf`, `object_standard` och `archive`. Azure har `block_standard`, `block_premium`, `object_hot` och `archive`. GCP har `block_standard`, `block_high_perf`, `object_standard` och `archive`. `STORAGE_MAP` i `app.js` mappar dem till gemensamma kategorier: standarddisk, snabb disk, objekt och arkiv. Om nycklar byts i JSON-filen måste mappningen uppdateras samtidigt. Fråga användaren innan nycklar byts.
- **GCP:s `compute` har bara en instans** (`c2-standard-4`), medan AWS och Azure har två. Jämförelser ska hantera att en storlek saknas.
- Priserna är ungefärliga och manuellt inlagda. Uppdatera dem inte från minnet. Hämta dem från leverantörernas prissidor eller pris-API:er när det behövs, och skriv i commit-meddelandet när de hämtades.

## Konventioner

- Håll `pricing.json` giltig JSON med 2 blankstegs indrag och samma struktur för alla leverantörer.
- När en ny leverantör, region eller tjänst läggs till ska alla tre leverantörerna få motsvarande fält, eller så dokumenteras luckan här.
- Uppdatera den här filen när applikationskod, beroenden eller bygg- och testkommandon tillkommer.

## Lokal miljö (Windows)

- Git finns i `C:\Program Files\Git\cmd\git.exe` men ligger inte alltid i PATH i Claudes skal. Använd hela sökvägen om `git` inte hittas.
- `winget` finns inte på maskinen.
- Arbeta på grenar och öppna PR mot `main`. Pusha inte direkt till `main`.
