import Ajv from "ajv";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { errorResult } from "../core/protocol.js";
import { buildServerInstructions } from "../core/context-discovery.js";
import { createAgentTools } from "./agents.js";
import { createDesktopCuaTools } from "./desktop-cua.js";
import { createDiagnosticsTools } from "./diagnostics.js";
import { createFilesystemTools } from "./filesystem.js";
import { createWindowsGuiTools } from "./gui-windows.js";
import { createSystemTools } from "./system.js";

export function createToolRegistry({ config, auth, audit, agentHub }) {
  const systemTools = createSystemTools({ config, auth });
  const diagTools = createDiagnosticsTools({ config, auth });
  const fsTools = createFilesystemTools({ config, auth });
  const guiTools = createWindowsGuiTools({ config, auth });
  const cuaTools = createDesktopCuaTools({ config, auth });
  const agentTools = createAgentTools({ config, auth, agentHub });

  const byName = new Map();
  for (const tool of [...systemTools, ...diagTools, ...fsTools, ...guiTools, ...cuaTools, ...agentTools]) {
    byName.set(tool.name, tool);
  }

  // Deterministic ordering keeps LLM prompt caches stable across stateless requests.
  const orderedNames = [
    "computer_status",
    "self_update",
    "code_diagnostics",
    "list_directory",
    "read_file",
    "write_file",
    "edit_file",
    "apply_patch",
    "transfer_file",
    "search_files",
    "run_shell",
    "run_command",
    "take_screenshot",
    "open_target",
    "run_applescript",
    "run_powershell",
    "get_cursor_position",
    "move_mouse",
    "mouse_click",
    "press_keys",
    "type_text",
    "desktop_inspect",
    "desktop_act",
    "agent_list",
    "agent_register",
    "agent_dispatch",
    "agent_result",
    "agent_notify",
  ];

  const orderedTools = orderedNames.map((name) => {
    const tool = byName.get(name);
    if (!tool) throw new Error(`Missing required tool registration: ${name}`);
    return tool;
  });

  const descriptors = orderedTools.map(({ handler: _handler, ...descriptor }) => descriptor);

  function descriptorsFor(authContext) {
    if (authContext?.kind === "oauth" && config.getCapabilities().oauth) {
      return descriptors;
    }
    return descriptors.map((descriptor) => {
      if (!descriptor._meta?.securitySchemes) return descriptor;
      const { securitySchemes: _omit, ...restMeta } = descriptor._meta;
      return { ...descriptor, _meta: restMeta };
    });
  }

  function getInstructions() {
    return buildServerInstructions({ config });
  }

  function createStatelessMcpServer(authContext) {
    const server = new Server(
      { name: config.state.serverName, version: config.state.version },
      { capabilities: { tools: {} }, instructions: getInstructions() }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: descriptorsFor(authContext) }));

    server.setRequestHandler(CallToolRequestSchema, request => callTool(request, authContext));

    return server;
  }

  const ajv = new Ajv({ strict: false });
  const validators = new Map(orderedTools.map(tool => [tool.name, ajv.compile(tool.inputSchema)]));

  async function callTool(request, authContext) {
    const toolName = String(request.params?.name || "");
    const args = request.params?.arguments === undefined ? {} : request.params.arguments;
    const tool = byName.get(toolName);
    if (!tool) {
      return errorResult(new Error(`Unknown tool: ${toolName}`));
    }

    const validate = validators.get(toolName);
    if (!validate(args)) return errorResult(new Error("Invalid tool arguments."));
    const started = Date.now();
    try {
      const result = await tool.handler(args, { authContext });
      await audit.record({
        tool: toolName,
        ok: !result?.isError,
        authKind: authContext.kind,
        durationMs: Date.now() - started,
      });
      return result;
    } catch (error) {
      await audit.record({
        tool: toolName,
        ok: false,
        authKind: authContext.kind,
        durationMs: Date.now() - started,
      });
      return errorResult(error);
    }
  }

  return {
    callTool,
    descriptors,
    descriptorsFor,
    getInstructions,
    createStatelessMcpServer,
  };
}
