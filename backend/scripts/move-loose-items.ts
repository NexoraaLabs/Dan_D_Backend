// Puts items that are in no folder into their owner's Dealer Chips folder.
// Before Dec 2026 the app's + button saved chips without a folder, so they showed in none.
//
// Dry run (lists only):  npx tsx scripts/move-loose-items.ts
// Apply:                 npx tsx scripts/move-loose-items.ts --apply
import { prisma } from "../src/config/prisma";
import { defaultCollectionId } from "../src/modules/collections/default-collections";

async function main() {
  const apply = process.argv.includes("--apply");
  const loose = await prisma.item.findMany({
    where: { collectionId: null },
    select: { id: true, ownerId: true, title: true },
    orderBy: { ownerId: "asc" },
  });
  const owners = [...new Set(loose.map((i) => i.ownerId))];
  console.log(`${loose.length} items in no folder, ${owners.length} owners${apply ? "" : " (dry run)"}`);
  for (const ownerId of owners) {
    const ids = loose.filter((i) => i.ownerId === ownerId).map((i) => i.id);
    console.log(`  owner ${ownerId}: items ${ids.join(", ")}`);
    if (!apply) continue;
    const folder = await defaultCollectionId(ownerId);
    if (!folder) throw new Error(`No Dealer Chips folder for owner ${ownerId}`);
    await prisma.item.updateMany({ where: { id: { in: ids }, collectionId: null }, data: { collectionId: folder } });
  }
  if (apply) console.log("Moved.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
