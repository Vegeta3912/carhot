// The backend of the site's modules, installed by the api and the worker when they start (site/modules/index.ts).
import type { ServerModule } from "@aihot/backend/modules";

import modelRotation from "../../modules/model-rotation/server.ts";
import workerSelfheal from "../../modules/worker-selfheal/server.ts";
import cloudBridge from "../../modules/cloud-bridge/server.ts";

export const SERVER_MODULES: readonly ServerModule[] = [modelRotation, workerSelfheal, cloudBridge];
