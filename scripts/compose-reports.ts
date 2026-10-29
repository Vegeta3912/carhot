// 立刻跑一次日报/周报编排（不等调度）。排查「为什么今天没出刊」时用。
// node --env-file=.env scripts/compose-reports.ts
import { closeDb } from "@aihot/backend/db";
import { composeDueReports } from "@aihot/backend/reports/compose";

const result = await composeDueReports();
console.log(JSON.stringify(result, null, 2));
await closeDb();
