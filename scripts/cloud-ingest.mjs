// 本机命令行入口：把云端采集的稿件收回本地库。worker 每 15 分钟跑一次同一函数；
// 每日 push-seed.sh 在导出前也跑一次，保证种子带上最新的云端稿件。
import { ingestCloudArticles } from "../modules/cloud-bridge/server.ts";

const result = await ingestCloudArticles();
console.log("CLOUD_INGEST", JSON.stringify(result));
process.exit(result.skipped === "no-cloud-url" ? 1 : 0);
