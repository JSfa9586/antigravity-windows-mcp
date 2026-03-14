import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod/v4";

const INSTANCES_FILE = path.join(os.homedir(), ".antigravity-cli", "instances.json");
const DEFAULT_IDLE_MS = 4000;
const DEFAULT_MAX_WAIT_MS = 45000;
const DEFAULT_POLL_MS = 1500;

const MODELS = [
  {
    cliName: "claude-opus-4.6",
    internalId: "MODEL_PLACEHOLDER_M26",
    aliases: ["opus"]
  },
  {
    cliName: "claude-sonnet-4.6",
    internalId: "MODEL_PLACEHOLDER_M35",
    aliases: ["sonnet"]
  },
  {
    cliName: "gemini-3.1-pro-high",
    internalId: "MODEL_PLACEHOLDER_M37",
    aliases: ["pro-high"]
  },
  {
    cliName: "gemini-3.1-pro",
    internalId: "MODEL_PLACEHOLDER_M36",
    aliases: ["pro"]
  },
  {
    cliName: "gemini-3-flash",
    internalId: "MODEL_PLACEHOLDER_M18",
    aliases: ["flash"]
  }
];

const MODEL_LOOKUP = new Map();
for (const model of MODELS) {
  MODEL_LOOKUP.set(model.cliName.toLowerCase(), model.internalId);
  for (const alias of model.aliases) {
    MODEL_LOOKUP.set(alias.toLowerCase(), model.internalId);
  }
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function normalizePath(inputPath) {
  let normalized = inputPath;
  try {
    normalized = fs.realpathSync(inputPath);
  } catch {
    normalized = inputPath;
  }

  normalized = path.resolve(normalized).replace(/\\/g, "/");
  if (process.platform === "win32") {
    normalized = normalized.toLowerCase();
  }
  return normalized.replace(/\/+$/, "");
}

function readInstanceEntries() {
  if (!fs.existsSync(INSTANCES_FILE)) {
    return [];
  }

  const raw = fs.readFileSync(INSTANCES_FILE, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("instances.json is not an array.");
  }

  return parsed
    .filter((entry) => entry && typeof entry === "object")
    .map((entry) => ({
      port: Number(entry.port),
      workspace: String(entry.workspace ?? ""),
      pid: Number(entry.pid ?? 0)
    }))
    .filter((entry) => Number.isFinite(entry.port) && entry.workspace);
}

function discoverInstance({
  overridePort,
  workspaceOverride,
  cwd = process.cwd()
} = {}) {
  if (overridePort) {
    return {
      port: Number(overridePort),
      workspace: workspaceOverride ?? "(manual)"
    };
  }

  const entries = readInstanceEntries();
  if (entries.length === 0) {
    throw new Error(
      [
        "No active Antigravity Bridge instances were found.",
        "On Windows, open the project once in Antigravity IDE after installing the Bridge VSIX.",
        `Expected instance registry: ${INSTANCES_FILE}`
      ].join("\n")
    );
  }

  const activeWorkspace = normalizePath(workspaceOverride ?? cwd);
  const exact = entries.find((entry) => normalizePath(entry.workspace) === activeWorkspace);
  if (exact) {
    return exact;
  }

  const parentMatch = entries
    .filter((entry) => activeWorkspace.startsWith(`${normalizePath(entry.workspace)}/`))
    .sort((left, right) => normalizePath(right.workspace).length - normalizePath(left.workspace).length)[0];

  if (parentMatch) {
    return parentMatch;
  }

  const formatted = entries
    .map((entry) => `- ${entry.workspace} (port ${entry.port})`)
    .join("\n");

  throw new Error(
    [
      "No Antigravity Bridge instance matched the current workspace.",
      `Current path: ${workspaceOverride ?? cwd}`,
      "Open this workspace in Antigravity IDE or set ANTIGRAVITY_WORKSPACE / ANTIGRAVITY_PORT.",
      "Active instances:",
      formatted
    ].join("\n")
  );
}

function resolveModel(modelName) {
  if (!modelName) {
    return MODELS[0].internalId;
  }

  const candidate = String(modelName).trim();
  if (MODEL_LOOKUP.has(candidate.toLowerCase())) {
    return MODEL_LOOKUP.get(candidate.toLowerCase());
  }

  const knownCliName = MODELS.find((model) => model.internalId === candidate);
  if (knownCliName) {
    return candidate;
  }

  const availableModels = MODELS.map((model) => model.cliName).join(", ");
  throw new Error(`Unknown model "${candidate}". Available: ${availableModels}`);
}

function extractPlannerText(conversation) {
  const steps = conversation?.trajectory?.steps;
  if (!Array.isArray(steps)) {
    return "";
  }

  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const plannerResponse = steps[index]?.plannerResponse;
    if (!plannerResponse) {
      continue;
    }

    const text = plannerResponse.response ?? plannerResponse.modifiedResponse ?? "";
    if (text) {
      return text;
    }
  }

  return "";
}

function summarizeSession(session) {
  return {
    id: session?.id ?? session?.googleAgentId ?? "",
    title: session?.title ?? session?.summary ?? "(untitled)",
    updatedAt: session?.lastModifiedTime ?? session?.updatedAt ?? null,
    stepCount: session?.lastStepIndex ?? session?.stepCount ?? null
  };
}

function formatToolText(title, payload) {
  return `${title}\n${JSON.stringify(payload, null, 2)}`;
}

function toErrorResult(error, title = "Antigravity request failed") {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: `${title}\n${error instanceof Error ? error.message : String(error)}`
      }
    ]
  };
}

class BridgeClient {
  constructor(port) {
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  get(route) {
    return this.request("GET", route);
  }

  post(route, body = {}) {
    return this.request("POST", route, body);
  }

  request(method, route, body) {
    return new Promise((resolve, reject) => {
      const url = new URL(`/api/${route}`, this.baseUrl);
      const payload = body === undefined ? undefined : JSON.stringify(body);

      const request = http.request(
        url,
        {
          method,
          headers: payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload).toString()
              }
            : undefined
        },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            try {
              const parsed = JSON.parse(raw);
              if (!parsed.success) {
                reject(new Error(parsed.error ?? `Bridge error on ${route}`));
                return;
              }
              resolve(parsed.data);
            } catch (error) {
              reject(
                new Error(
                  `Failed to parse response from ${route}: ${error instanceof Error ? error.message : String(error)}`
                )
              );
            }
          });
        }
      );

      request.on("error", (error) => {
        reject(
          new Error(
            [
              `Could not reach Antigravity Bridge on ${this.baseUrl}.`,
              error.message,
              "Make sure Antigravity IDE is open with the workspace loaded."
            ].join("\n")
          )
        );
      });

      if (payload) {
        request.write(payload);
      }
      request.end();
    });
  }
}

function createBridgeContext() {
  const overridePort = process.env.ANTIGRAVITY_PORT ? Number(process.env.ANTIGRAVITY_PORT) : undefined;
  const workspaceOverride = process.env.ANTIGRAVITY_WORKSPACE;
  const instance = discoverInstance({
    overridePort,
    workspaceOverride
  });

  return {
    instance,
    client: new BridgeClient(instance.port)
  };
}

async function waitForConversationToSettle(client, sessionId, options = {}) {
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;

  let lastSignature = "";
  let lastConversation = null;
  let stableSince = Date.now();
  const startedAt = Date.now();

  while (Date.now() - startedAt < maxWaitMs) {
    const conversation = await client.get(`ls/conversation/${sessionId}`);
    lastConversation = conversation;

    const plannerText = extractPlannerText(conversation);
    const stepCount = Array.isArray(conversation?.trajectory?.steps) ? conversation.trajectory.steps.length : 0;
    const signature = JSON.stringify({ plannerText, stepCount });

    if (signature !== lastSignature) {
      lastSignature = signature;
      stableSince = Date.now();
    } else if (plannerText && Date.now() - stableSince >= idleMs) {
      return {
        conversation,
        timedOut: false,
        waitedMs: Date.now() - startedAt
      };
    }

    await sleep(pollMs);
  }

  if (!lastConversation) {
    lastConversation = await client.get(`ls/conversation/${sessionId}`);
  }

  return {
    conversation: lastConversation,
    timedOut: true,
    waitedMs: Date.now() - startedAt
  };
}

function buildStatusPayload(instance, userStatus) {
  const planStatus = userStatus?.planStatus;
  const availableModels = Array.isArray(userStatus?.cascadeModelConfigData?.clientModelConfigs)
    ? userStatus.cascadeModelConfigData.clientModelConfigs.map((entry) => entry.label).filter(Boolean)
    : [];

  return {
    workspace: instance.workspace,
    port: instance.port,
    user: {
      name: userStatus?.name ?? null,
      email: userStatus?.email ?? null,
      tier: userStatus?.userTier?.name ?? userStatus?.userTier?.id ?? null
    },
    plan: {
      name: planStatus?.planInfo?.planName ?? null,
      promptCredits: planStatus?.availablePromptCredits ?? null,
      flowCredits: planStatus?.availableFlowCredits ?? null
    },
    models: availableModels,
    supportedCliModels: MODELS.map((model) => model.cliName)
  };
}

function createServer() {
  const server = new McpServer({
    name: "antigravity_windows",
    version: "0.1.0"
  });

  server.registerTool(
    "workspace_status",
    {
      title: "Antigravity Workspace Status",
      description: "Check whether the Windows Antigravity bridge is reachable for the current workspace."
    },
    async () => {
      try {
        const { instance, client } = createBridgeContext();
        const userStatus = await client.get("ls/user-status");
        const payload = buildStatusPayload(instance, userStatus);

        return {
          content: [
            {
              type: "text",
              text: formatToolText("Antigravity workspace status", payload)
            }
          ],
          structuredContent: payload
        };
      } catch (error) {
        return toErrorResult(error, "Antigravity workspace status failed");
      }
    }
  );

  server.registerTool(
    "list_sessions",
    {
      title: "List Antigravity Sessions",
      description: "List Antigravity sessions for the current workspace.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe("How many sessions to return. Defaults to 20.")
      }
    },
    async ({ limit }) => {
      try {
        const { client } = createBridgeContext();
        const cascades = await client.get("ls/list");
        const sessions = Array.isArray(cascades) ? cascades.map(summarizeSession) : [];
        const payload = {
          count: sessions.length,
          sessions: sessions.slice(0, limit ?? 20)
        };

        return {
          content: [
            {
              type: "text",
              text: formatToolText("Antigravity sessions", payload)
            }
          ],
          structuredContent: payload
        };
      } catch (error) {
        return toErrorResult(error, "Antigravity list_sessions failed");
      }
    }
  );

  server.registerTool(
    "delegate_task",
    {
      title: "Delegate Task To Antigravity",
      description:
        "Create or resume an Antigravity session. Use waitForResponse=false for background parallelism, then call get_session_response later.",
      inputSchema: {
        prompt: z.string().min(1).describe("The task you want Antigravity to handle."),
        sessionId: z.string().optional().describe("Resume this existing Antigravity session instead of creating a new one."),
        model: z
          .string()
          .optional()
          .describe(`Optional model name. Examples: ${MODELS.map((model) => model.cliName).join(", ")}`),
        waitForResponse: z
          .boolean()
          .optional()
          .describe("Wait for Antigravity to finish and return the latest answer. Defaults to true."),
        focusInAntigravity: z
          .boolean()
          .optional()
          .describe("Focus the session in Antigravity IDE after delegation. Defaults to false."),
        maxWaitMs: z
          .number()
          .int()
          .min(5000)
          .max(600000)
          .optional()
          .describe("Maximum time to wait when waitForResponse is true. Defaults to 45000.")
      }
    },
    async ({ prompt, sessionId, model, waitForResponse, focusInAntigravity, maxWaitMs }) => {
      try {
        const { client } = createBridgeContext();
        const internalModel = resolveModel(model);
        let activeSessionId = sessionId;

        if (activeSessionId) {
          await client.post(`ls/send/${activeSessionId}`, {
            text: prompt,
            model: internalModel
          });
        } else {
          activeSessionId = await client.post("ls/create", {
            text: prompt,
            model: internalModel
          });
        }

        await client.post(`ls/track/${activeSessionId}`, {});

        if (focusInAntigravity) {
          await client.post(`ls/focus/${activeSessionId}`, {});
        }

        if (waitForResponse === false) {
          const payload = {
            sessionId: activeSessionId,
            status: "delegated",
            waited: false,
            nextStep: "Call get_session_response later to retrieve the latest answer."
          };

          return {
            content: [
              {
                type: "text",
                text: formatToolText("Delegated task to Antigravity", payload)
              }
            ],
            structuredContent: payload
          };
        }

        const settled = await waitForConversationToSettle(client, activeSessionId, {
          maxWaitMs
        });
        const responseText = extractPlannerText(settled.conversation);
        const payload = {
          sessionId: activeSessionId,
          waited: true,
          timedOut: settled.timedOut,
          waitedMs: settled.waitedMs,
          responseText: responseText || null
        };

        return {
          content: [
            {
              type: "text",
              text: formatToolText("Antigravity task result", payload)
            }
          ],
          structuredContent: payload
        };
      } catch (error) {
        return toErrorResult(error, "Antigravity delegate_task failed");
      }
    }
  );

  server.registerTool(
    "get_session_response",
    {
      title: "Get Antigravity Session Response",
      description: "Fetch the latest response for an Antigravity session.",
      inputSchema: {
        sessionId: z.string().min(1).describe("The Antigravity session ID."),
        includeConversation: z
          .boolean()
          .optional()
          .describe("Include the raw conversation object in structuredContent. Defaults to false.")
      }
    },
    async ({ sessionId, includeConversation }) => {
      try {
        const { client } = createBridgeContext();
        const conversation = await client.get(`ls/conversation/${sessionId}`);
        const payload = {
          sessionId,
          responseText: extractPlannerText(conversation) || null,
          conversation: includeConversation ? conversation : undefined
        };

        return {
          content: [
            {
              type: "text",
              text: formatToolText("Antigravity session response", payload)
            }
          ],
          structuredContent: payload
        };
      } catch (error) {
        return toErrorResult(error, "Antigravity get_session_response failed");
      }
    }
  );

  server.registerTool(
    "focus_session",
    {
      title: "Focus Antigravity Session",
      description: "Bring an existing Antigravity session into focus inside Antigravity IDE.",
      inputSchema: {
        sessionId: z.string().min(1).describe("The Antigravity session ID to focus.")
      }
    },
    async ({ sessionId }) => {
      try {
        const { client } = createBridgeContext();
        await client.post(`ls/focus/${sessionId}`, {});
        const payload = {
          sessionId,
          focused: true
        };

        return {
          content: [
            {
              type: "text",
              text: formatToolText("Focused Antigravity session", payload)
            }
          ],
          structuredContent: payload
        };
      } catch (error) {
        return toErrorResult(error, "Antigravity focus_session failed");
      }
    }
  );

  return server;
}

async function startServer() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("antigravity_windows MCP server is running on stdio");
}

if (process.env.ANTIGRAVITY_SKIP_START !== "1") {
  startServer().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}

export {
  BridgeClient,
  createBridgeContext,
  createServer,
  discoverInstance,
  extractPlannerText,
  resolveModel,
  waitForConversationToSettle
};
