// Jämförelse av månadskostnad mellan AWS, Azure och GCP utifrån pricing.json.

const PROVIDERS = [
  { key: "aws", name: "AWS", color: "var(--aws)" },
  { key: "azure", name: "Azure", color: "var(--azure)" },
  { key: "gcp", name: "GCP", color: "var(--gcp)" },
];

// Leverantörerna namnger lagringsnivåerna olika. Mappa dem till gemensamma kategorier.
const STORAGE_MAP = {
  aws:   { blockStd: "block_gp",       blockFast: "block_high_perf", object: "object_standard", archive: "archive" },
  azure: { blockStd: "block_standard", blockFast: "block_premium",   object: "object_hot",      archive: "archive" },
  gcp:   { blockStd: "block_standard", blockFast: "block_high_perf", object: "object_standard", archive: "archive" },
};

const LINES = [
  { key: "compute", label: "Servrar" },
  { key: "storage", label: "Lagring" },
  { key: "network", label: "Nätverk" },
  { key: "services", label: "Hanterade tjänster" },
];

const money = new Intl.NumberFormat("sv-SE", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

const form = document.getElementById("form");
let pricing = null;

function readInputs() {
  const data = new FormData(form);
  const num = (k) => Math.max(0, Number(data.get(k)) || 0);
  return {
    category: data.get("category"),
    vcpu: num("vcpu"), ram: num("ram"), count: num("count"), hours: num("hours"),
    windows: data.get("windows") === "on",
    blockStd: num("blockStd"), blockFast: num("blockFast"), object: num("object"), archive: num("archive"),
    egress: num("egress"), cdn: num("cdn"), lb: num("lb"), db: num("db"), k8s: num("k8s"),
  };
}

// Billigaste instansen i kategorin som uppfyller kraven på vCPU och RAM.
function pickInstance(list, vcpu, ram) {
  return (list || [])
    .filter((i) => i.vcpu >= vcpu && i.ram >= ram)
    .sort((a, b) => a.price_per_hour - b.price_per_hour)[0] || null;
}

function costFor(p, input) {
  const instance = pickInstance(p.compute[input.category], input.vcpu, input.ram);
  const uplift = input.windows ? 1 + p.software.windows_license_uplift_percent / 100 : 1;
  const needsServers = input.count > 0 && input.hours > 0;

  const map = STORAGE_MAP[p.key];
  const gb = (cat) => input[cat] * p.storage[map[cat]].price_per_gb_month;

  const lines = {
    compute: instance ? instance.price_per_hour * uplift * input.hours * input.count : 0,
    storage: gb("blockStd") + gb("blockFast") + gb("object") + gb("archive"),
    network: input.egress * p.network.egress_per_gb
      + input.cdn * p.network.cdn_per_gb
      + input.lb * p.network.load_balancer_hour * input.hours,
    services: (input.db * p.managed_services.managed_database_hour
      + input.k8s * p.managed_services.kubernetes_cluster_hour) * input.hours,
  };
  const total = Object.values(lines).reduce((a, b) => a + b, 0);
  return { instance, missing: needsServers && !instance, lines, total };
}

function render() {
  const input = readInputs();
  const results = PROVIDERS.map((prov) => {
    const p = { ...pricing[prov.key], key: prov.key };
    return { ...prov, region: p.region, ...costFor(p, input) };
  });

  const valid = results.filter((r) => !r.missing);
  const best = valid.length ? Math.min(...valid.map((r) => r.total)) : null;
  const max = Math.max(...results.map((r) => r.total), 1);

  document.getElementById("cards").innerHTML = results.map((r) => {
    const isBest = !r.missing && r.total === best && valid.length > 1;
    const diff = r.missing
      ? `<span class="warn">Ingen ${input.category === "general" ? "allmän" : input.category === "memory" ? "minnesoptimerad" : "beräkningsoptimerad"} instans med ${input.vcpu} vCPU / ${input.ram} GB</span>`
      : isBest ? "Billigast" : `+${money.format(r.total - best)} (+${((r.total / best - 1) * 100).toFixed(0)} %)`;
    const inst = r.instance
      ? `${r.instance.instance} · ${r.instance.vcpu} vCPU · ${r.instance.ram} GB`
      : "–";
    return `
      <article class="card${isBest ? " best" : ""}" style="--c:${r.color}">
        <div class="name">${r.name}${isBest ? '<span class="badge">Billigast</span>' : ""}</div>
        <div class="region">${r.region}</div>
        <div class="total">${money.format(r.total)}<small style="font-size:.8rem;font-weight:400"> /mån</small></div>
        <div class="diff">${diff}</div>
        <div class="instance">${inst}</div>
        <div class="bar"><span style="width:${(r.total / max) * 100}%"></span></div>
      </article>`;
  }).join("");

  const minOf = (vals) => Math.min(...vals);
  const rows = LINES.map((l) => {
    const vals = results.map((r) => r.lines[l.key]);
    const m = minOf(vals);
    return `<tr><td>${l.label}</td>${vals.map((v) =>
      `<td class="${v === m && v > 0 && new Set(vals).size > 1 ? "min" : ""}">${money.format(v)}</td>`).join("")}</tr>`;
  }).join("");

  document.getElementById("breakdown").innerHTML = `
    <thead><tr><th></th>${results.map((r) => `<th>${r.name}</th>`).join("")}</tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td>Totalt per månad</td>${results.map((r) => `<td>${money.format(r.total)}</td>`).join("")}</tr></tfoot>`;

  document.getElementById("note").textContent = results.some((r) => r.missing)
    ? "En leverantör saknar en passande instans i prislistan. Dess serverkostnad räknas som 0 och den räknas inte som billigast."
    : "Servrar väljs som den billigaste instansen i vald kategori som uppfyller kraven på vCPU och RAM.";
}

fetch("pricing.json")
  .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then((data) => {
    pricing = data;
    form.addEventListener("input", render);
    render();
  })
  .catch((err) => {
    document.getElementById("cards").innerHTML =
      `<p class="warn">Kunde inte läsa pricing.json (${err.message}). Starta sidan via en lokal webbserver, se CLAUDE.md.</p>`;
  });
