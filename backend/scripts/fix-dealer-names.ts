// Repairs dealers imported with "System.Xml.XmlElement" in the name or the address (the
// client's KML wraps text with an apostrophe or "&", like "Chester's Harley-Davidson" or
// "Route 5 & 20", in CDATA, and the first conversion printed the XML type instead of the
// text). The real values come from data/client-dealers.json, matched by externalId (the
// client's BIZID). Touches nothing else: Open/Active switches and check-ins stay as they are.
//
// Dry run (lists only):  npx tsx scripts/fix-dealer-names.ts
// Apply:                 npx tsx scripts/fix-dealer-names.ts --apply
import fs from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const BROKEN = "System.Xml.XmlElement";

async function main() {
  const apply = process.argv.includes("--apply");
  const file = path.join(__dirname, "..", "data", "client-dealers.json");
  const source: { externalId?: string; name: string; address: string }[] = JSON.parse(fs.readFileSync(file, "utf8"));
  const byId = new Map(source.filter((d) => d.externalId).map((d) => [d.externalId!, d]));

  const broken = await prisma.dealer.findMany({
    where: { OR: [{ name: BROKEN }, { address: { contains: BROKEN } }] },
    select: { id: true, externalId: true, name: true, address: true },
  });
  const changes: { id: number; label: string; data: { name?: string; address?: string } }[] = [];
  const unknown: number[] = [];
  for (const d of broken) {
    const good = d.externalId ? byId.get(d.externalId) : undefined;
    const data: { name?: string; address?: string } = {};
    if (d.name === BROKEN && good && good.name !== BROKEN) data.name = good.name;
    if (d.address.includes(BROKEN) && good && !good.address.includes(BROKEN)) data.address = good.address;
    if (Object.keys(data).length === 0) unknown.push(d.id);
    else changes.push({ id: d.id, label: `#${d.id} (BIZID ${d.externalId})`, data });
  }

  const names = changes.filter((c) => c.data.name).length;
  const addresses = changes.filter((c) => c.data.address).length;
  console.log(`${broken.length} dealers with "${BROKEN}": ${names} names and ${addresses} addresses to fix${apply ? "" : " (dry run)"}`);
  for (const c of changes.slice(0, 12)) console.log(`  ${c.label} -> ${[c.data.name, c.data.address].filter(Boolean).join(" | ")}`);
  if (changes.length > 12) console.log(`  … and ${changes.length - 12} more`);
  if (unknown.length) console.log(`  no fix known for dealer ids: ${unknown.join(", ")}`);
  if (!apply) return;

  for (const c of changes) await prisma.dealer.update({ where: { id: c.id }, data: c.data });
  console.log(`Fixed ${changes.length} dealers.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
