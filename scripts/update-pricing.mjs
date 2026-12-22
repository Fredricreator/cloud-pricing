#!/usr/bin/env node
// Updates pricing.json from the cloud providers' public price lists.
//
//   node scripts/update-pricing.mjs            # update pricing.json in place
//   node scripts/update-pricing.mjs --dry-run  # print a summary, write nothing
//
// Optional environment variables:
//   GCP_API_KEY         Google Cloud API key with the Cloud Billing API enabled.
//                       Without it, the GCP section keeps its previous values.
//   HETZNER_API_TOKEN   Read-only Hetzner Cloud API token. Without it, Hetzner is skipped.
//
// Requires Node.js 20 or newer. No npm packages.
//
// What is automated and what is not is recorded per provider in "sources".
// Sections the script cannot fetch (network, managed services) are kept from the
// previous pricing.json, so manual values are never lost.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'pricing.json');
const DRY_RUN = process.argv.includes('--dry-run');
const HOURS_PER_YEAR = 8760;

// ── What to fetch ────────────────────────────────────────────────────────────
// Sizes from 2 to 32 vCPU in each family. The app picks the cheapest ones that
// cover the user's vCPU and RAM requirement. New series are added last in each
// family. All are x86: Arm servers cost less but need software built for Arm.

// Small machines that only run at full speed for short periods (compute.burstable).
// `baseline` is the share of each vCPU that is included round the clock, from the
// providers' documentation. The app must check it before it chooses one.
const BURSTABLE = {
  // https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/burstable-credits-baseline-concepts.html
  aws: { 't3.micro': 0.1, 't3.small': 0.2, 't3.medium': 0.2, 't3.large': 0.3, 't3.xlarge': 0.4 },
  // https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/general-purpose/basv2-series
  azure: [
    { sku: 'Standard_B2ats_v2', vcpu: 2, ram: 1, baseline: 0.2 },
    { sku: 'Standard_B2als_v2', vcpu: 2, ram: 4, baseline: 0.3 },
    { sku: 'Standard_B2as_v2', vcpu: 2, ram: 8, baseline: 0.4 },
    { sku: 'Standard_B4als_v2', vcpu: 4, ram: 8, baseline: 0.3 },
    { sku: 'Standard_B4as_v2', vcpu: 4, ram: 16, baseline: 0.4 },
  ],
  // Priced as the included share of the vCPUs plus the memory, at E2 prices.
  // https://docs.cloud.google.com/compute/docs/general-purpose-machines#e2-shared-core
  gcp: [
    { instance: 'e2-micro', vcpu: 2, ram: 1, baseline: 0.125 },
    { instance: 'e2-small', vcpu: 2, ram: 2, baseline: 0.25 },
    { instance: 'e2-medium', vcpu: 2, ram: 4, baseline: 0.5 },
  ],
};

const AWS = {
  region: 'eu-north-1',
  regionName: 'Stockholm',
  families: {
    general: ['m7i.large', 'm7i.xlarge', 'm7i.2xlarge', 'm7i.4xlarge', 'm7i.8xlarge',
      'm7i-flex.large', 'm7i-flex.xlarge', 'm7i-flex.2xlarge', 'm7i-flex.4xlarge', 'm7i-flex.8xlarge'],
    memory: ['r7i.large', 'r7i.xlarge', 'r7i.2xlarge', 'r7i.4xlarge', 'r7i.8xlarge',
      'r6i.large', 'r6i.xlarge', 'r6i.2xlarge', 'r6i.4xlarge', 'r6i.8xlarge'],
    compute: ['c7i.large', 'c7i.xlarge', 'c7i.2xlarge', 'c7i.4xlarge', 'c7i.8xlarge',
      'c7i-flex.large', 'c7i-flex.xlarge', 'c7i-flex.2xlarge', 'c7i-flex.4xlarge', 'c7i-flex.8xlarge'],
  },
};

const AZURE = {
  region: 'swedencentral',
  regionName: 'Sweden Central',
  families: {
    general: ['Standard_D2s_v5', 'Standard_D4s_v5', 'Standard_D8s_v5', 'Standard_D16s_v5', 'Standard_D32s_v5',
      'Standard_D2as_v6', 'Standard_D4as_v6', 'Standard_D8as_v6', 'Standard_D16as_v6', 'Standard_D32as_v6'],
    memory: ['Standard_E2s_v5', 'Standard_E4s_v5', 'Standard_E8s_v5', 'Standard_E16s_v5', 'Standard_E32s_v5',
      'Standard_E2as_v6', 'Standard_E4as_v6', 'Standard_E8as_v6', 'Standard_E16as_v6', 'Standard_E32as_v6'],
    compute: ['Standard_F2s_v2', 'Standard_F4s_v2', 'Standard_F8s_v2', 'Standard_F16s_v2', 'Standard_F32s_v2',
      'Standard_D2als_v6', 'Standard_D4als_v6', 'Standard_D8als_v6', 'Standard_D16als_v6', 'Standard_D32als_v6'],
  },
};

// GCP prices machine types as vCPU + RAM. Shapes are fixed by Google's naming.
const GCP = {
  region: 'europe-north1',
  regionName: 'Finland',
  families: {
    general: { shapes: [[2, 8], [4, 16], [8, 32], [16, 64], [32, 128]], type: 'standard' },
    memory: { shapes: [[2, 16], [4, 32], [8, 64], [16, 128], [32, 256]], type: 'highmem' },
    compute: { shapes: [[2, 2], [4, 4], [8, 8], [16, 16], [32, 32]], type: 'highcpu' },
  },
  // `sku` is the name Google uses in its price list. Optional series are skipped,
  // with a log line, if the region has no price for them.
  series: [
    { prefix: 'n2', sku: 'N2' },
    { prefix: 'n2d', sku: 'N2D AMD', optional: true },
    // Largest e2-highmem has 16 vCPU. N4 and N4D are left out: they need Hyperdisk, which we do not price.
    { prefix: 'e2', sku: 'E2', optional: true, maxVcpu: { memory: 16 } },
  ],
};

const SCALEWAY = {
  zone: 'nl-ams-1',
  regionName: 'Amsterdam',
  families: {
    general: ['POP2-2C-8G', 'POP2-4C-16G', 'POP2-8C-32G', 'POP2-16C-64G', 'POP2-32C-128G'],
    memory: ['POP2-HM-2C-16G', 'POP2-HM-4C-32G', 'POP2-HM-8C-64G', 'POP2-HM-16C-128G', 'POP2-HM-32C-256G'],
    compute: ['POP2-HC-2C-4G', 'POP2-HC-4C-8G', 'POP2-HC-8C-16G', 'POP2-HC-16C-32G', 'POP2-HC-32C-64G'],
  },
};

const OVH = {
  subsidiary: 'IE',
  regionName: 'EU (Gravelines, Frankfurt, Warsaw and more)',
  families: {
    general: ['b3-8', 'b3-16', 'b3-32', 'b3-64', 'b3-128'],
    memory: ['r3-16', 'r3-32', 'r3-64', 'r3-128', 'r3-256'],
    compute: ['c3-4', 'c3-8', 'c3-16', 'c3-32', 'c3-64'],
  },
};

const HETZNER = {
  location: 'hel1',
  regionName: 'Helsinki',
  families: {
    // Dedicated vCPU (CCX) is the closest match to hyperscaler VMs.
    general: ['ccx13', 'ccx23', 'ccx33', 'ccx43', 'ccx53'],
    memory: [],
    compute: [],
  },
};

// Managed databases: PostgreSQL and SQL Server Standard, one server without a standby.
// 4 GB per vCPU (general) and the provider's larger memory ratio. SQL Server prices
// include the licence.
const SQL_MIN_LICENSED_VCPU = 4; // Microsoft's minimum per server, applied by AWS and Google
const DATABASES = {
  aws: {
    sizes: { large: 2, xlarge: 4, '2xlarge': 8, '4xlarge': 16, '8xlarge': 32, '12xlarge': 48, '16xlarge': 64 },
    postgresql: ['m8g', 'r8g'], // Arm, but AWS runs the database so nothing has to be rebuilt
    sqlserver_standard: ['m7i', 'r7i'],
  },
  azure: {
    postgresql: {
      sizes: [2, 4, 8, 16, 32, 48, 64],
      series: [
        { name: 'D%ds v5', product: 'Azure Database for PostgreSQL Flexible Server General Purpose Ddsv5 Series Compute', ramPerVcpu: 4 },
        { name: 'E%ds v5', product: 'Azure Database for PostgreSQL Flexible Server Memory Optimized Edsv5 Series Compute', ramPerVcpu: 8 },
      ],
    },
    // Memory per vCore from Microsoft's documentation of resource limits
    sqlserver_standard: [
      { name: 'Azure SQL %-vCore', product: 'SQL Database Single/Elastic Pool General Purpose - Compute Gen5', ramPerVcpu: 5.1, sizes: [2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 80] },
      { name: 'Azure SQL MI %-vCore premium', product: 'SQL Managed Instance General Purpose - Premium Series Compute', ramPerVcpu: 7, sizes: [4, 8, 16, 24, 32, 40, 64] },
      { name: 'Azure SQL MI %-vCore memory optimized', product: 'SQL Managed Instance General Purpose - Premium Series Memory Optimized Compute', ramPerVcpu: 13.6, sizes: [4, 8, 16, 24, 32, 40, 64] },
    ],
  },
  gcp: {
    // Cloud SQL Enterprise edition: free choice of memory up to 6.5 GB per vCPU
    sizes: [2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80],
    ramPerVcpu: [4, 6.5],
    // Committed use discounts, the same in every region. They do not apply to licences.
    // https://docs.cloud.google.com/sql/docs/postgres/cud
    commitment: { oneYear: 0.25, threeYears: 0.52 },
    // Maintained by hand: the API lists no licence for Cloud SQL.
    // https://cloud.google.com/sql/pricing, SQL Server Standard per vCPU-hour, read 2026-12-22
    sqlServerLicence: 0.13,
  },
};

// ── Helpers ──────────────────────────────────────────────────────────────────

const log = (...a) => console.log(...a);
const round = (n, d = 6) => (n == null || Number.isNaN(n) ? null : Math.round(n * 10 ** d) / 10 ** d);

async function getJson(url, init) {
  let res = await fetch(url, init);
  // Azure's price API limits how fast it can be called
  for (let wait = 5; res.status === 429 && wait <= 40; wait *= 2) {
    log(`  HTTP 429, trying again in ${wait} s`);
    await new Promise((r) => setTimeout(r, wait * 1000));
    res = await fetch(url, init);
  }
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

/** Split one CSV line, honouring double quotes. */
function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** Stream an AWS bulk price-list CSV and call onRow(row) for each data row (row is keyed by column name). */
async function streamAwsCsv(url, onRow) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const rl = readline.createInterface({ input: Readable.fromWeb(res.body), crlfDelay: Infinity });
  let header = null;
  let n = 0;
  for await (const line of rl) {
    if (!header) {
      if (line.startsWith('"SKU"')) header = parseCsvLine(line);
      continue;
    }
    const cells = parseCsvLine(line);
    const row = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = cells[i];
    onRow(row);
    n++;
  }
  return n;
}

function emptyFamilies() {
  return { general: [], memory: [], compute: [] };
}

function windowsUpliftPercent({ general, memory, compute }) {
  const ratios = [general, memory, compute]
    .flat()
    .filter((i) => i.windows_price_per_hour && i.price_per_hour)
    .map((i) => i.windows_price_per_hour / i.price_per_hour - 1);
  if (!ratios.length) return null;
  return Math.round((ratios.reduce((a, b) => a + b, 0) / ratios.length) * 100);
}

/** A database size in pricing.json. Prices are per hour; the licence is the same with a commitment. */
function databaseInstance(instance, vcpu, ram, price, oneYear, threeYears, licence = 0) {
  const withLicence = (p) => (p == null ? null : round(p + licence));
  return {
    instance, vcpu, ram: round(ram, 1),
    price_per_hour: withLicence(price),
    reserved_1yr_per_hour: withLicence(oneYear),
    reserved_3yr_per_hour: withLicence(threeYears),
  };
}

/** Database prices must not stop the other prices from being updated. */
async function databasesOrPrevious(label, fn) {
  try {
    return await fn();
  } catch (e) {
    log(`  ${label} databases: FAILED (${e.message}). Keeping previous values.`);
    return null;
  }
}

/** Replaces an engine only when both its sizes and its storage price were found. */
export function mergeDatabases(prev, fresh) {
  const out = { ...(prev || {}) };
  for (const [engine, v] of Object.entries(fresh || {})) {
    if (v?.instances?.length && v.storage_per_gb_month != null) out[engine] = v;
    else log(`  No complete ${engine} prices found, keeping previous values.`);
  }
  return Object.keys(out).length ? out : undefined;
}

// ── ECB exchange rates (EUR base) ───────────────────────────────────────────

async function fetchEcbRates() {
  const res = await fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml');
  if (!res.ok) throw new Error(`ECB -> HTTP ${res.status}`);
  const xml = await res.text();
  const date = xml.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];
  const eur = {};
  for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) eur[m[1]] = Number(m[2]);
  if (!eur.USD) throw new Error('ECB: no USD rate');
  // Convert to "1 USD = x <currency>", which is what the app uses.
  const perUsd = { USD: 1, EUR: round(1 / eur.USD, 6) };
  for (const [c, r] of Object.entries(eur)) if (c !== 'USD') perUsd[c] = round(r / eur.USD, 6);
  return { date, perUsd };
}

// ── AWS ─────────────────────────────────────────────────────────────────────

async function fetchAwsDatabases() {
  const base = 'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws';
  // Newer SQL Server types are listed without the licence, which has its own price list.
  const perVcpu = {};
  await streamAwsCsv(`${base}/AmazonRDSOCPULicenseFees/current/${AWS.region}/index.csv`, (r) => {
    if (r['Database Edition'] === 'Standard' && r.TermType === 'OnDemand' && r.Unit === 'vCPU-Hour') perVcpu[r['License Type']] = Number(r.PricePerUnit);
  });
  if (!perVcpu.SQLServer || !perVcpu.Windows) throw new Error('no SQL Server or Windows licence price');

  const found = { postgresql: {}, sqlserver_standard: {} };
  const storage = {};
  await streamAwsCsv(`${base}/AmazonRDS/current/${AWS.region}/index.csv`, (r) => {
    if (r['Deployment Option'] !== 'Single-AZ') return;
    const sql = r['Database Engine'] === 'SQL Server';
    const engine = sql ? 'sqlserver_standard' : 'postgresql';
    if (r['Product Family'] === 'Database Storage') {
      if (r['Volume Type'] !== 'General Purpose-GP3' || !/GB-?Mo/i.test(r.Unit)) return;
      if (r['Database Engine'] === 'PostgreSQL' || (sql && r['Database Edition'] === 'Standard')) storage[engine] = Number(r.PricePerUnit);
      return;
    }
    if (r['Product Family'] !== 'Database Instance' || r.Unit !== 'Hrs' || !/InstanceUsage/.test(r.usageType)) return;
    if (sql) {
      if (r['Database Edition'] !== 'Standard' || r['License Model'] !== 'License included' || r['Unbundled Licensing'] !== 'TRUE') return;
    } else if (r['Database Engine'] !== 'PostgreSQL') return;
    const type = r['Instance Type'];
    const e = (found[engine][type] ??= { ram: Number(String(r.Memory).replace(/[^\d.]/g, '')), licensed: Number(r.vCPU) });
    const price = Number(r.PricePerUnit);
    if (r.TermType === 'OnDemand') e.price = price;
    else if (r.PurchaseOption === 'No Upfront') e[r.LeaseContractLength] = price;
  });

  const list = (engine) => DATABASES.aws[engine].flatMap((series) => Object.entries(DATABASES.aws.sizes).flatMap(([size, vcpu]) => {
    const type = `db.${series}.${size}`;
    const e = found[engine][type];
    if (!e?.price) {
      log(`  AWS: no ${engine} price for ${type}, skipped`);
      return [];
    }
    // From 2xlarge, hyper-threading is off for SQL Server: half the vCPUs are licensed on the same hardware.
    const licence = engine === 'postgresql' ? 0 : Math.max(SQL_MIN_LICENSED_VCPU, e.licensed) * (perVcpu.SQLServer + perVcpu.Windows);
    return [databaseInstance(type, vcpu, e.ram, e.price, e['1yr'], e['3yr'], licence)];
  }));
  return {
    postgresql: { service: 'Amazon RDS for PostgreSQL', instances: list('postgresql'), storage_per_gb_month: storage.postgresql },
    sqlserver_standard: { service: 'Amazon RDS for SQL Server Standard', instances: list('sqlserver_standard'), storage_per_gb_month: storage.sqlserver_standard },
  };
}

async function fetchAws() {
  const wanted = new Map();
  for (const [fam, list] of Object.entries(AWS.families)) for (const t of list) wanted.set(t, fam);
  for (const t of Object.keys(BURSTABLE.aws)) wanted.set(t, 'burstable');
  const inst = {};
  const storage = {};
  const base = `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws`;

  const rows = await streamAwsCsv(`${base}/AmazonEC2/current/${AWS.region}/index.csv`, (r) => {
    if (r['Product Family'] === 'Compute Instance') {
      const type = r['Instance Type'];
      if (!wanted.has(type)) return;
      if (r.Tenancy !== 'Shared' || r.CapacityStatus !== 'Used' || r['Pre Installed S/W'] !== 'NA') return;
      const os = r['Operating System'];
      if (os !== 'Linux' && os !== 'Windows') return;
      if (os === 'Linux' && r['License Model'] !== 'No License required') return;
      if (os === 'Windows' && r['License Model'] !== 'No License required' && r['License Model'] !== 'License Included') return;
      if (r.Unit !== 'Hrs') return;
      const price = Number(r.PricePerUnit);
      const e = (inst[type] ??= {
        instance: type,
        vcpu: Number(r.vCPU),
        ram: Number(String(r.Memory).replace(/[^\d.]/g, '')),
      });
      if (r.TermType === 'OnDemand') {
        if (os === 'Linux') e.price_per_hour = price;
        else e.windows_price_per_hour = price;
      } else if (
        r.TermType === 'Reserved' &&
        os === 'Linux' &&
        r.PurchaseOption === 'No Upfront' &&
        r.OfferingClass === 'standard'
      ) {
        if (r.LeaseContractLength === '1yr') e.reserved_1yr_per_hour = price;
        if (r.LeaseContractLength === '3yr') e.reserved_3yr_per_hour = price;
      }
    } else if (r['Product Family'] === 'Storage' && r.TermType === 'OnDemand') {
      const api = r['Volume API Name'];
      const desc = r.PriceDescription || '';
      if ((api === 'gp3' || api === 'io2') && !/multi-az/i.test(desc) && /GB-?Mo/i.test(r.Unit)) {
        storage[api] = Number(r.PricePerUnit);
      }
    } else if (r['Product Family'] === 'Storage Snapshot' && r.TermType === 'OnDemand' && /GB-?Mo/i.test(r.Unit)) {
      // EBS snapshots are what AWS Backup stores for EC2 and EBS.
      const usage = r.usageType || r['usageType'] || '';
      const desc = r.PriceDescription || '';
      if (/SnapshotArchiveStorage/i.test(usage) || /archive/i.test(desc)) storage.snapshotArchive ??= Number(r.PricePerUnit);
      else if (/SnapshotUsage$/i.test(usage) || /^\$?[\d.]+ per GB-month of snapshot data stored/i.test(desc)) storage.snapshot ??= Number(r.PricePerUnit);
    }
  });
  log(`  AWS EC2: ${rows} rows read`);

  let s3Standard = null;
  let glacier = null;
  await streamAwsCsv(`${base}/AmazonS3/current/${AWS.region}/index.csv`, (r) => {
    if (r.TermType !== 'OnDemand' || !/GB-?Mo/i.test(r.Unit) || /prorated/i.test(r.PriceDescription)) return;
    if (r['Volume Type'] === 'Standard' && Number(r.StartingRange) === 0) s3Standard = Number(r.PricePerUnit);
    if (r['Volume Type'] === 'Amazon Glacier') glacier = Number(r.PricePerUnit);
  });

  // EFS: Standard for data in use, Infrequent Access for the rest (lifecycle management).
  let efsStandard = null;
  let efsIa = null;
  await streamAwsCsv(`${base}/AmazonEFS/current/${AWS.region}/index.csv`, (r) => {
    if (r.TermType !== 'OnDemand' || !/GB-?Mo/i.test(r.Unit)) return;
    const d = r.PriceDescription || '';
    if (/small file|prorated|one zone|elastic throughput/i.test(d)) return;
    if (/for Standard storage/i.test(d)) efsStandard = Number(r.PricePerUnit);
    if (/for Standard-Infrequent Access storage/i.test(d)) efsIa = Number(r.PricePerUnit);
  });

  let kubernetes = null;
  await streamAwsCsv(`${base}/AmazonEKS/current/${AWS.region}/index.csv`, (r) => {
    if (r.TermType === 'OnDemand' && /AmazonEKS-Hours:perCluster$/.test(r.usageType)) kubernetes = Number(r.PricePerUnit);
  });

  const families = { ...emptyFamilies(), burstable: [] };
  for (const [type, fam] of wanted) {
    const e = inst[type];
    if (e?.price_per_hour) families[fam].push({ ...e, ...(fam === 'burstable' && { baseline_vcpu: round(e.vcpu * BURSTABLE.aws[type]) }), spot_per_hour: null });
    else log(`  AWS: no on-demand Linux price for ${type}, skipped`);
  }
  return {
    families,
    databases: await databasesOrPrevious('AWS', fetchAwsDatabases),
    kubernetes,
    storage: {
      block_gp: storage.gp3 && { type: 'gp3', price_per_gb_month: storage.gp3 },
      block_high_perf: storage.io2 && { type: 'io2', price_per_gb_month: storage.io2 },
      object_standard: s3Standard && { type: 's3_standard', price_per_gb_month: s3Standard },
      archive: glacier && { type: 's3_glacier_flexible_retrieval', price_per_gb_month: glacier },
      file_standard: efsStandard && { type: 'efs_standard', price_per_gb_month: efsStandard },
      file_infrequent: efsIa && { type: 'efs_infrequent_access', price_per_gb_month: efsIa },
      backup: storage.snapshot && { type: 'ebs_snapshot', price_per_gb_month: storage.snapshot },
      backup_archive: storage.snapshotArchive && { type: 'ebs_snapshot_archive', price_per_gb_month: storage.snapshotArchive },
    },
  };
}

// ── Azure ───────────────────────────────────────────────────────────────────

async function azureQuery(filter) {
  let url = `https://prices.azure.com/api/retail/prices?$filter=${encodeURIComponent(filter)}`;
  const items = [];
  while (url) {
    const page = await getJson(url);
    items.push(...page.Items);
    url = page.NextPageLink;
  }
  return items;
}

/** vCPU and RAM for the Azure sizes we use, from Microsoft's published specs. */
function azureShape(sku) {
  // "a" = AMD, "l" = low memory (2 GB per vCPU)
  const m = sku.match(/^Standard_([DEF])(\d+)a?(l?)s_v(\d)$/);
  if (!m) return null;
  const vcpu = Number(m[2]);
  const ramPerVcpu = m[3] ? 2 : { D: 4, E: 8, F: 2 }[m[1]];
  return { vcpu, ram: vcpu * ramPerVcpu };
}

async function fetchAzureDatabases() {
  const perVcore = async (product, region = AZURE.region) => {
    const items = (await azureQuery(`productName eq '${product}' and armRegionName eq '${region}' and skuName eq 'vCore'`)).filter((i) => i.meterName === 'vCore');
    const years = (term, n) => {
      const r = items.find((i) => i.type === 'Reservation' && i.reservationTerm === term);
      return r ? r.retailPrice / (HOURS_PER_YEAR * n) : null;
    };
    const price = items.find((i) => i.type === 'Consumption')?.retailPrice;
    if (!price) throw new Error(`no price for ${product}`);
    return { price, oneYear: years('1 Year', 1), threeYears: years('3 Years', 3) };
  };
  const times = (p, n) => (p == null ? null : p * n);
  const sizes = async ({ name, product, ramPerVcpu, sizes: list }, licence = 0) => {
    const p = await perVcore(product);
    return list.map((n) => databaseInstance(name.replace('%', n), n, n * ramPerVcpu, n * p.price, times(p.oneYear, n), times(p.threeYears, n), n * licence));
  };
  const storage = async (filter, meter) =>
    (await azureQuery(`${filter} and armRegionName eq '${AZURE.region}'`)).find((i) => i.type === 'Consumption' && i.meterName === meter)?.retailPrice;

  const { postgresql, sqlserver_standard } = DATABASES.azure;
  const licence = (await perVcore('SQL Database Single/Elastic Pool General Purpose - SQL License', 'Global')).price;
  const pg = [];
  for (const s of postgresql.series) pg.push(...(await sizes({ ...s, sizes: postgresql.sizes })));
  const sql = [];
  for (const s of sqlserver_standard) sql.push(...(await sizes(s, licence)));
  return {
    postgresql: {
      service: 'Azure Database for PostgreSQL',
      instances: pg,
      storage_per_gb_month: await storage("productName eq 'Azure Database for PostgreSQL Flex Server Storage'", 'Storage Data Stored'),
    },
    sqlserver_standard: {
      service: 'Azure SQL, General Purpose',
      instances: sql,
      storage_per_gb_month: await storage("productName eq 'SQL Database Single/Elastic Pool General Purpose - Storage'", 'General Purpose Data Stored'),
    },
  };
}

async function fetchAzure() {
  const families = { ...emptyFamilies(), burstable: [] };
  const small = new Map(BURSTABLE.azure.map((b) => [b.sku, b]));
  for (const [fam, skus] of Object.entries({ ...AZURE.families, burstable: [...small.keys()] })) {
    for (const sku of skus) {
      const items = await azureQuery(
        `serviceName eq 'Virtual Machines' and armRegionName eq '${AZURE.region}' and armSkuName eq '${sku}'`,
      );
      // "Cloud Services" is another product with the same sizes, at the Windows price
      const plain = items.filter((i) => !/Spot|Low Priority/.test(i.skuName) && !/Cloud Services/.test(i.productName) && i.unitOfMeasure === '1 Hour');
      const linux = plain.find((i) => i.type === 'Consumption' && !/Windows/.test(i.productName));
      const windows = plain.find((i) => i.type === 'Consumption' && /Windows/.test(i.productName));
      const spot = items.find((i) => i.type === 'Consumption' && /Spot/.test(i.skuName) && !/Windows|Cloud Services/.test(i.productName));
      const reservation = (term, years) => {
        const r = items.find((i) => i.type === 'Reservation' && i.reservationTerm === term);
        return r ? r.retailPrice / (HOURS_PER_YEAR * years) : null;
      };
      const shape = small.get(sku) ?? azureShape(sku);
      if (!linux || !shape) {
        log(`  Azure: no Linux price for ${sku}, skipped`);
        continue;
      }
      families[fam].push({
        instance: sku.replace('Standard_', '').replace(/(\d+)(a?[lt]?s)_v(\d)/, '$1$2 v$3'),
        vcpu: shape.vcpu,
        ram: shape.ram,
        ...(shape.baseline && { baseline_vcpu: round(shape.vcpu * shape.baseline) }),
        price_per_hour: linux.retailPrice,
        windows_price_per_hour: windows?.retailPrice ?? null,
        reserved_1yr_per_hour: round(reservation('1 Year', 1)),
        reserved_3yr_per_hour: round(reservation('3 Years', 3)),
        spot_per_hour: spot?.retailPrice ?? null,
      });
    }
  }

  const storageItem = async (filter, pick) => {
    const items = (await azureQuery(`serviceName eq 'Storage' and armRegionName eq '${AZURE.region}' and ${filter}`)).filter(
      (i) => i.type === 'Consumption',
    );
    return pick(items);
  };
  // Managed disks are sold in fixed sizes; E30/P30 are 1 TiB, so price / 1024 = per GB.
  const e30 = await storageItem(`skuName eq 'E30 LRS'`, (it) => it.find((i) => i.meterName === 'E30 LRS Disk'));
  const p30 = await storageItem(`skuName eq 'P30 LRS'`, (it) => it.find((i) => i.meterName === 'P30 LRS Disk'));
  const hot = await storageItem(`skuName eq 'Hot LRS' and meterName eq 'Hot LRS Data Stored'`, (it) =>
    it.find((i) => i.productName === 'Blob Storage' && i.tierMinimumUnits === 0),
  );
  const archive = await storageItem(`skuName eq 'Archive LRS' and meterName eq 'Archive LRS Data Stored'`, (it) =>
    it.find((i) => i.productName === 'Blob Storage' && i.tierMinimumUnits === 0),
  );

  const filesItem = (sku) =>
    storageItem(`skuName eq '${sku}' and meterName eq '${sku} Data Stored'`, (it) => it.find((i) => i.productName === 'Files v2'));
  const filesHot = await filesItem('Hot LRS');
  const filesCool = await filesItem('Cool LRS');
  const backupItems = (await azureQuery(`serviceName eq 'Backup' and armRegionName eq '${AZURE.region}'`)).filter(
    (i) => i.type === 'Consumption',
  );
  const backupLrs = backupItems.find((i) => i.meterName === 'Standard LRS Data Stored');
  const backupArchive = backupItems.find((i) => i.meterName === 'Archive LRS Data Stored');
  const vmInstance = backupItems.find((i) => i.meterName === 'Azure VM Protected Instance');

  // Standard tier, with an uptime guarantee. The free tier has none.
  const aks = (await azureQuery(`serviceName eq 'Azure Kubernetes Service' and armRegionName eq '${AZURE.region}'`)).find(
    (i) => i.type === 'Consumption' && i.meterName === 'Standard Uptime SLA',
  );

  return {
    families,
    kubernetes: aks?.retailPrice,
    databases: await databasesOrPrevious('Azure', fetchAzureDatabases),
    storage: {
      file_standard: filesHot && { type: 'files_hot_lrs', price_per_gb_month: filesHot.retailPrice },
      file_infrequent: filesCool && { type: 'files_cool_lrs', price_per_gb_month: filesCool.retailPrice },
      backup: backupLrs && {
        type: 'azure_backup_lrs',
        price_per_gb_month: backupLrs.retailPrice,
        // Azure Backup also charges per protected VM: one unit per started 500 GB, half a unit up to 50 GB.
        per_instance_month: vmInstance?.retailPrice ?? null,
      },
      backup_archive: backupArchive && { type: 'azure_backup_archive_lrs', price_per_gb_month: backupArchive.retailPrice },
      block_standard: e30 && { type: 'standard_ssd', price_per_gb_month: round(e30.retailPrice / 1024) },
      block_premium: p30 && { type: 'premium_ssd', price_per_gb_month: round(p30.retailPrice / 1024) },
      object_hot: hot && { type: 'blob_hot', price_per_gb_month: hot.retailPrice },
      archive: archive && { type: 'blob_archive', price_per_gb_month: archive.retailPrice },
    },
  };
}

// ── Google Cloud (needs GCP_API_KEY) ────────────────────────────────────────

/** Database sizes from Cloud SQL's prices per vCPU-hour and GiB-hour */
export function gcpDatabases({ vcpu, ram, storagePerMonth }) {
  const { sizes, ramPerVcpu, commitment, sqlServerLicence } = DATABASES.gcp;
  const list = (withLicence) => ramPerVcpu.flatMap((ratio) => sizes.map((n) => {
    const price = n * vcpu + n * ratio * ram;
    return databaseInstance(`db-custom-${n}-${n * ratio * 1024}`, n, n * ratio, price, price * (1 - commitment.oneYear), price * (1 - commitment.threeYears),
      withLicence ? Math.max(SQL_MIN_LICENSED_VCPU, n) * sqlServerLicence : 0);
  }));
  return {
    postgresql: { service: 'Cloud SQL for PostgreSQL', instances: list(false), storage_per_gb_month: storagePerMonth },
    sqlserver_standard: { service: 'Cloud SQL for SQL Server Standard', instances: list(true), storage_per_gb_month: storagePerMonth },
  };
}

async function fetchGcpDatabases(apiKey, unitPrice) {
  const api = 'https://cloudbilling.googleapis.com/v1';
  const { services = [] } = await getJson(`${api}/services?key=${apiKey}&pageSize=5000`);
  const service = services.find((s) => /^Cloud SQL$/i.test(s.displayName));
  if (!service) throw new Error('no Cloud SQL service');
  const skus = [];
  let token = '';
  do {
    const page = await getJson(`${api}/${service.name}/skus?key=${apiKey}&currencyCode=USD&pageSize=5000${token ? `&pageToken=${token}` : ''}`);
    skus.push(...(page.skus || []));
    token = page.nextPageToken;
  } while (token);
  const find = (re) => skus.find((s) => s.serviceRegions?.includes(GCP.region) && re.test(s.description));
  const cpu = find(/^Cloud SQL for PostgreSQL: Zonal - vCPU in/i);
  const ram = find(/^Cloud SQL for PostgreSQL: Zonal - RAM in/i);
  const disk = find(/^Cloud SQL for PostgreSQL: Zonal - Standard storage in/i);
  if (!cpu || !ram || !disk) throw new Error('no price for vCPU, RAM or storage');
  const diskPrice = unitPrice(disk);
  return gcpDatabases({
    vcpu: unitPrice(cpu),
    ram: unitPrice(ram),
    storagePerMonth: /h$/i.test(disk.pricingInfo[0].pricingExpression.usageUnit) ? round(diskPrice * 730) : diskPrice,
  });
}

const GCP_COMPUTE_SERVICE = '6F81-5844-456A';

async function fetchGcp(apiKey) {
  const skus = [];
  let pageToken = '';
  do {
    const page = await getJson(
      `https://cloudbilling.googleapis.com/v1/services/${GCP_COMPUTE_SERVICE}/skus?key=${apiKey}&currencyCode=USD&pageSize=5000${
        pageToken ? `&pageToken=${pageToken}` : ''
      }`,
    );
    skus.push(...(page.skus || []));
    pageToken = page.nextPageToken;
  } while (pageToken);

  const inRegion = skus.filter((s) => s.serviceRegions?.includes(GCP.region));
  const unitPrice = (sku) => {
    const tiers = sku.pricingInfo?.[0]?.pricingExpression?.tieredRates || [];
    const t = tiers[tiers.length - 1];
    return t ? Number(t.unitPrice.units || 0) + (t.unitPrice.nanos || 0) / 1e9 : null;
  };
  const find = (re) => {
    const s = inRegion.find((x) => re.test(x.description));
    return s ? unitPrice(s) : null;
  };

  const families = { ...emptyFamilies(), burstable: [] };
  for (const { prefix, sku: s, optional, maxVcpu = {} } of GCP.series) {
    const core = find(new RegExp(`^${s} Instance Core running in`, 'i'));
    const ram = find(new RegExp(`^${s} Instance Ram running in`, 'i'));
    const c1 = find(new RegExp(`^Commitment v1: ${s} Cpu in .* for 1 Year`, 'i'));
    const r1 = find(new RegExp(`^Commitment v1: ${s} Ram in .* for 1 Year`, 'i'));
    const c3 = find(new RegExp(`^Commitment v1: ${s} Cpu in .* for 3 Year`, 'i'));
    const r3 = find(new RegExp(`^Commitment v1: ${s} Ram in .* for 3 Year`, 'i'));
    const sc = find(new RegExp(`^Spot Preemptible ${s} Instance Core running in`, 'i'));
    const sr = find(new RegExp(`^Spot Preemptible ${s} Instance Ram running in`, 'i'));
    if (core == null || ram == null) {
      if (!optional) throw new Error(`GCP: no ${s} core/RAM price in ${GCP.region}`);
      log(`  GCP: no ${s} core/RAM price in ${GCP.region}, skipped`);
      continue;
    }
    const sizes = Object.entries(GCP.families).flatMap(([fam, cfg]) =>
      cfg.shapes
        .filter(([vcpu]) => vcpu <= (maxVcpu[fam] ?? Infinity))
        .map(([vcpu, ram]) => ({ fam, instance: `${prefix}-${cfg.type}-${vcpu}`, vcpu, ram, paidVcpu: vcpu })));
    if (prefix === 'e2') {
      for (const { baseline, ...size } of BURSTABLE.gcp) {
        const paidVcpu = size.vcpu * baseline;
        sizes.push({ fam: 'burstable', ...size, paidVcpu, baseline_vcpu: paidVcpu });
      }
    }
    for (const { fam, paidVcpu, ...size } of sizes) {
      const price = (c, r) => (c == null || r == null ? null : round(paidVcpu * c + size.ram * r));
      families[fam].push({
        ...size,
        price_per_hour: price(core, ram),
        windows_price_per_hour: null, // Windows is licensed per core on GCP, see software
        reserved_1yr_per_hour: price(c1, r1),
        reserved_3yr_per_hour: price(c3, r3),
        spot_per_hour: price(sc, sr),
      });
    }
  }
  if (!families.burstable.length) delete families.burstable; // keep the previous ones

  // Windows Server licence per visible vCPU and hour (global SKU).
  const winSku = skus.find((x) => /Licensing Fee for Windows Server 20\d\d Datacenter Edition \(CPU cost\)/i.test(x.description));
  const winPerCore = winSku ? unitPrice(winSku) : null;
  if (winPerCore) {
    for (const list of Object.values(families))
      for (const i of list) i.windows_price_per_hour = round(i.price_per_hour + winPerCore * i.vcpu);
  }

  const pd = (re) => find(re);
  // Filestore has its own billing service; look it up by name. Prices are per GiB-hour.
  const perGiBMonth = (hourly) => (hourly == null ? null : round(hourly * 730));
  let filestore = null;
  let kubernetes = null;
  try {
    const services = await getJson(`https://cloudbilling.googleapis.com/v1/services?key=${apiKey}&pageSize=5000`);
    const gke = services.services?.find((s) => /^Kubernetes Engine$/i.test(s.displayName));
    if (gke) {
      const gkeSkus = (await getJson(`https://cloudbilling.googleapis.com/v1/${gke.name}/skus?key=${apiKey}&currencyCode=USD&pageSize=5000`)).skus || [];
      const cluster = gkeSkus.find((x) => /^Regional Kubernetes Clusters$/i.test(x.description));
      if (cluster) kubernetes = unitPrice(cluster);
    }
    log(kubernetes ? `  GCP: Kubernetes cluster fee ${kubernetes} per hour` : "  GCP: no Kubernetes cluster fee found, keeping previous value");
    const fs = services.services?.find((s) => /^Cloud Filestore$/i.test(s.displayName));
    if (fs) {
      const fsSkus = (await getJson(`https://cloudbilling.googleapis.com/v1/${fs.name}/skus?key=${apiKey}&currencyCode=USD&pageSize=5000`)).skus || [];
      const s = fsSkus.find((x) => x.serviceRegions?.includes(GCP.region) && /Basic HDD/i.test(x.description) && /capacity|storage/i.test(x.description) && !/backup|instance fee/i.test(x.description));
      if (s) {
        const unit = s.pricingInfo?.[0]?.pricingExpression?.usageUnit || '';
        const price = unitPrice(s);
        filestore = /h$/i.test(unit) ? perGiBMonth(price) : price;
      }
    }
    if (filestore == null) log('  GCP: no Filestore Basic HDD price found, keeping previous value');
  } catch (e) {
    log(`  GCP: Filestore or Kubernetes lookup failed (${e.message}), keeping previous value`);
  }
  const snap = find(/^Storage PD Snapshot in /i) ?? find(/^Regional Storage PD Snapshot in /i);
  const snapArchive = find(/^Storage PD Archive Snapshot in /i) ?? find(/Archive Snapshot/i);
  return {
    families,
    kubernetes,
    databases: await databasesOrPrevious('GCP', () => fetchGcpDatabases(apiKey, unitPrice)),
    storage: {
      block_standard: { type: 'balanced_pd', price_per_gb_month: pd(/^Balanced PD Capacity in/i) },
      block_high_perf: { type: 'ssd_pd', price_per_gb_month: pd(/^SSD backed PD Capacity in/i) },
      file_standard: { type: 'filestore_basic_hdd', price_per_gb_month: filestore },
      backup: { type: 'pd_snapshot', price_per_gb_month: snap },
      backup_archive: { type: 'pd_archive_snapshot', price_per_gb_month: snapArchive },
    },
  };
}

// ── Scaleway ────────────────────────────────────────────────────────────────

async function fetchScaleway(eurToUsd) {
  const j = await getJson(
    'https://api.scaleway.com/product-catalog/v2alpha1/public-catalog/products?product_types=instance&page_size=1000',
  );
  const families = emptyFamilies();
  for (const [fam, names] of Object.entries(SCALEWAY.families)) {
    for (const name of names) {
      const p = j.products.find((x) => x.product === name && x.locality?.zone === SCALEWAY.zone);
      if (!p) {
        log(`  Scaleway: ${name} not found in ${SCALEWAY.zone}`);
        continue;
      }
      const rp = p.price.retail_price;
      const eur = Number(rp.units || 0) + (rp.nanos || 0) / 1e9;
      families[fam].push({
        instance: name,
        vcpu: p.properties.hardware.cpu.virtual.count,
        ram: Math.round(p.properties.hardware.ram.size / 2 ** 30),
        price_per_hour: round(eur * eurToUsd),
        price_per_hour_eur: eur,
        windows_price_per_hour: null,
        reserved_1yr_per_hour: null,
        reserved_3yr_per_hour: null,
        spot_per_hour: null,
      });
    }
  }
  return { families };
}

// ── OVHcloud ────────────────────────────────────────────────────────────────

async function fetchOvh(eurToUsd) {
  const j = await getJson(`https://eu.api.ovh.com/v1/order/catalog/public/cloud?ovhSubsidiary=${OVH.subsidiary}`);
  if (j.locale?.currencyCode !== 'EUR') throw new Error(`OVH: unexpected currency ${j.locale?.currencyCode}`);
  const families = emptyFamilies();
  for (const [fam, names] of Object.entries(OVH.families)) {
    for (const name of names) {
      const a = j.addons.find((x) => x.planCode === `${name}.consumption`);
      const hourly = a?.pricings?.find((x) => x.intervalUnit === 'hour');
      if (!a || !hourly) {
        log(`  OVH: ${name} not found`);
        continue;
      }
      // Prices are in 1/100 000 000 of a euro, excluding VAT (VAT is listed separately as "tax").
      const eur = round(hourly.price / 1e8);
      families[fam].push({
        instance: name,
        vcpu: a.blobs.technical.cpu.cores,
        ram: a.blobs.technical.memory.size,
        price_per_hour: round(eur * eurToUsd),
        price_per_hour_eur: eur,
        windows_price_per_hour: null,
        reserved_1yr_per_hour: null,
        reserved_3yr_per_hour: null,
        spot_per_hour: null,
      });
    }
  }
  return { families };
}

// ── Hetzner (needs HETZNER_API_TOKEN) ───────────────────────────────────────

async function fetchHetzner(token, eurToUsd) {
  const j = await getJson('https://api.hetzner.cloud/v1/server_types?per_page=50', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const families = emptyFamilies();
  for (const [fam, names] of Object.entries(HETZNER.families)) {
    for (const name of names) {
      const t = j.server_types.find((x) => x.name === name);
      const loc = t?.prices.find((p) => p.location === HETZNER.location);
      if (!t || !loc) {
        log(`  Hetzner: ${name} not available in ${HETZNER.location}`);
        continue;
      }
      const eur = Number(loc.price_hourly.net);
      families[fam].push({
        instance: name,
        vcpu: t.cores,
        ram: t.memory,
        price_per_hour: round(eur * eurToUsd),
        price_per_hour_eur: eur,
        windows_price_per_hour: null,
        reserved_1yr_per_hour: null,
        reserved_3yr_per_hour: null,
        spot_per_hour: null,
      });
    }
  }
  return { families };
}

// ── Assemble ────────────────────────────────────────────────────────────────

function mergeStorage(prev = {}, fresh = {}) {
  const out = { ...prev };
  for (const [k, v] of Object.entries(fresh)) if (v && v.price_per_gb_month != null) out[k] = v;
  return out;
}

async function main() {
  const prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const now = new Date().toISOString();
  const sources = {};
  const next = {
    schema_version: 2,
    generated_at: now,
    currency: 'USD',
    notes:
      'Prices in USD per hour (compute) or per GB-month (storage), excluding VAT. databases: managed databases on one server without a standby, SQL Server with the licence included; vcpu is the size of the server, not the number of licences. Reserved prices are the effective hourly cost of a 1- or 3-year commitment with no upfront payment (AWS: standard RI; Azure: reservation; GCP: committed use). compute.burstable: small machines that only run at full speed for short periods; baseline_vcpu is what they can use round the clock. network, managed_database_hour and fields marked manual are maintained by hand.',
    regions: prev.regions ?? { primary: 'northern-europe' },
  };

  log('Fetching ECB exchange rates…');
  const fx = await fetchEcbRates();
  next.exchange_rates = { source: 'ECB euro foreign exchange reference rates', date: fx.date, per_usd: fx.perUsd };
  const eurToUsd = 1 / fx.perUsd.EUR;

  const run = async (key, label, fn, extra) => {
    log(`Fetching ${label}…`);
    try {
      const data = await fn();
      const p = prev[key] || {};
      next[key] = {
        name: label,
        region: extra.region,
        region_name: extra.regionName,
        compute: { ...data.families, burstable: data.families.burstable?.length ? data.families.burstable : p.compute?.burstable },
        storage: mergeStorage(p.storage, data.storage),
        databases: mergeDatabases(p.databases, data.databases),
        network: p.network ?? null,
        managed_services: { ...p.managed_services, ...(data.kubernetes && { kubernetes_cluster_hour: data.kubernetes }) },
        software: {
          ...(p.software || {}),
          ...(windowsUpliftPercent(data.families) != null
            ? { windows_license_uplift_percent: windowsUpliftPercent(data.families) }
            : {}),
        },
      };
      sources[key] = { compute: 'automated', storage: data.storage ? 'automated' : 'n/a', updated_at: now, url: extra.url };
      const count = Object.values(data.families).flat().length;
      log(`  ${label}: ${count} instance types`);
    } catch (e) {
      log(`  ${label}: FAILED (${e.message}). Keeping previous values.`);
      if (prev[key]) next[key] = prev[key];
      sources[key] = { ...(prev.sources?.[key] || {}), compute: prev[key] ? 'previous' : 'missing', error: e.message };
    }
  };

  await run('aws', 'AWS', fetchAws, {
    region: AWS.region,
    regionName: AWS.regionName,
    url: 'https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api.html',
  });
  await run('azure', 'Azure', fetchAzure, {
    region: AZURE.region,
    regionName: AZURE.regionName,
    url: 'https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices',
  });
  if (process.env.GCP_API_KEY) {
    await run('gcp', 'Google Cloud', () => fetchGcp(process.env.GCP_API_KEY), {
      region: GCP.region,
      regionName: GCP.regionName,
      url: 'https://cloud.google.com/billing/docs/reference/rest/v1/services.skus/list',
    });
  } else {
    log('Google Cloud: GCP_API_KEY not set, keeping previous values.');
    next.gcp = { name: 'Google Cloud', region: GCP.region, region_name: GCP.regionName, ...prev.gcp };
    sources.gcp = { ...(prev.sources?.gcp || {}), compute: prev.sources?.gcp?.compute === 'automated' ? 'previous' : 'manual' };
  }

  // European providers: compute only, converted from EUR.
  next.european = { ...(prev.european || {}) };
  const runEu = async (key, label, fn, extra) => {
    log(`Fetching ${label}…`);
    try {
      const { families } = await fn();
      next.european[key] = { name: label, region: extra.region, region_name: extra.regionName, compute: families };
      sources[key] = { compute: 'automated', updated_at: now, url: extra.url, original_currency: 'EUR' };
      log(`  ${label}: ${Object.values(families).flat().length} instance types`);
    } catch (e) {
      log(`  ${label}: FAILED (${e.message}). Keeping previous values.`);
      sources[key] = { ...(prev.sources?.[key] || {}), compute: next.european[key] ? 'previous' : 'missing', error: e.message };
    }
  };
  await runEu('scaleway', 'Scaleway', () => fetchScaleway(eurToUsd), {
    region: SCALEWAY.zone,
    regionName: SCALEWAY.regionName,
    url: 'https://www.scaleway.com/en/pricing/',
  });
  await runEu('ovhcloud', 'OVHcloud', () => fetchOvh(eurToUsd), {
    region: 'eu',
    regionName: OVH.regionName,
    url: 'https://www.ovhcloud.com/en-ie/public-cloud/prices/',
  });
  if (process.env.HETZNER_API_TOKEN) {
    await runEu('hetzner', 'Hetzner', () => fetchHetzner(process.env.HETZNER_API_TOKEN, eurToUsd), {
      region: HETZNER.location,
      regionName: HETZNER.regionName,
      url: 'https://www.hetzner.com/cloud/',
    });
  } else {
    log('Hetzner: HETZNER_API_TOKEN not set, skipped.');
  }

  next.sources = sources;

  // Fail loudly if a hyperscaler lost its compute data: the app depends on it.
  for (const k of ['aws', 'azure', 'gcp']) {
    if (!next[k]?.compute?.general?.length) throw new Error(`${k} has no general-purpose instances; not writing pricing.json`);
  }

  const json = JSON.stringify(next, null, 2) + '\n';
  if (DRY_RUN) {
    log('\n--dry-run: not writing. Summary:');
    for (const k of ['aws', 'azure', 'gcp']) {
      const g = next[k].compute.general.map((i) => `${i.instance}=${i.price_per_hour}`).join(', ');
      log(`  ${k}: ${g}`);
    }
    return;
  }
  fs.writeFileSync(OUT, json);
  log(`\nWrote ${path.relative(process.cwd(), OUT)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => {
  console.error(e);
  process.exit(1);
});
