// Renames dealers that were imported as "System.Xml.XmlElement" (the client's KML
// wraps names with an apostrophe, like "Chester's Harley-Davidson", in CDATA, and
// the first conversion printed the XML type instead of the text). Real names come
// from data/client-dealers.json, matched by externalId (the client's BIZID).
// Touches nothing else: address, Open/Active switches and check-ins stay as they are.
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
  const source: { externalId?: string; name: string }[] = JSON.parse(fs.readFileSync(file, "utf8"));
  const names = new Map(source.filter((d) => d.externalId && d.name !== BROKEN).map((d) => [d.externalId!, d.name]));

  const broken = await prisma.dealer.findMany({ where: { name: BROKEN }, select: { id: true, externalId: true } });
  const fixable = broken.filter((d) => d.externalId && names.has(d.externalId));
  const unknown = broken.filter((d) => !d.externalId || !names.has(d.externalId));
  console.log(`${broken.length} dealers named "${BROKEN}": ${fixable.length} fixable, ${unknown.length} without a known name${apply ? "" : " (dry run)"}`);
  for (const d of fixable.slice(0, 10)) console.log(`  #${d.id} (BIZID ${d.externalId}) -> ${names.get(d.externalId!)}`);
  if (fixable.length > 10) console.log(`  … and ${fixable.length - 10} more`);
  if (unknown.length) console.log(`  no name for dealer ids: ${unknown.map((d) => d.id).join(", ")}`);
  if (!apply) return;

  for (const d of fixable) {
    await prisma.dealer.update({ where: { id: d.id }, data: { name: names.get(d.externalId!)! } });
  }
  console.log(`Renamed ${fixable.length}.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
