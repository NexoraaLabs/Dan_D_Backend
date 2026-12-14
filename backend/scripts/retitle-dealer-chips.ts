// Renames every chip that has a dealership to that dealership's name (client, Dec 2026:
// "the chip's title is the dealer name"). New chips get it on save; this does the old ones.
//
// Dry run (lists only):  npx tsx scripts/retitle-dealer-chips.ts
// Apply:                 npx tsx scripts/retitle-dealer-chips.ts --apply
import { prisma } from "../src/config/prisma";

async function main() {
  const apply = process.argv.includes("--apply");
  const items = await prisma.item.findMany({
    where: { dealerId: { not: null } },
    select: { id: true, title: true, dealer: { select: { name: true } } },
  });
  const changes = items.filter((i) => i.dealer && i.title !== i.dealer.name);
  console.log(`${items.length} chips with a dealership, ${changes.length} to rename${apply ? "" : " (dry run)"}`);
  for (const i of changes.slice(0, 15)) console.log(`  #${i.id}: "${i.title}" -> "${i.dealer!.name}"`);
  if (changes.length > 15) console.log(`  … and ${changes.length - 15} more`);
  if (!apply) return;
  for (const i of changes) await prisma.item.update({ where: { id: i.id }, data: { title: i.dealer!.name } });
  console.log(`Renamed ${changes.length}.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
