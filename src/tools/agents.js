import { CONTROL_SECURITY_SCHEMES, okResult, toolMeta } from "../core/protocol.js";

export function createAgentTools({ config, auth, agentHub }) {
  return [
    {
      name: "agent_list",
      title: "List local and registered agents",
      description:
        "List detected local agent engines (Antigravity, Codex CLI, Claude Code, Gemini CLI, DSH, WorkBuddy), registered multi-instance agents (e.g. agent1, agent2, pm), discovered local sessions, and recent tasks. Passing from_agent auto-registers/renews the caller and returns unread inbox reminders.",
      inputSchema: {
        type: "object",
        properties: {
          from_agent: { type: "string", description: "Caller agent_id for implicit registration and unread inbox piggyback." },
          engine: { type: "string", description: "Optional engine filter (antigravity, codex, claude, gemini, dsh, workbuddy, custom)." },
          include_sessions: { type: "boolean", description: "Include discovered local sessions (default true)." },
          limit: { type: "integer", minimum: 1, maximum: 30, description: "Max discovered sessions/tasks to return (default 12)." },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
      _meta: toolMeta("Listing local agents", "Agent directory ready", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        const result = await agentHub.listAgents(args);
        return okResult(JSON.stringify(result, null, 2), result);
      },
    },
    {
      name: "agent_register",
      title: "Register or renew an agent",
      description:
        "Register or renew a named agent instance (e.g. agent1, agent2, pm) in the central directory with aliases, role, workspace, delivery_mode ('push' or 'inbox'), optional target_id, and TTL.",
      inputSchema: {
        type: "object",
        properties: {
          agent_id: { type: "string", description: "Unique agent identifier such as agent1, agent2, or pm." },
          aliases: { type: "array", items: { type: "string" }, description: "Optional alias names." },
          engine: { type: "string", description: "Engine type (antigravity, codex, claude, gemini, dsh, workbuddy, custom)." },
          role: { type: "string", description: "Short role description." },
          workspace: { type: "string", description: "Optional workspace directory inside LOCAL_CONTROL_ROOTS." },
          delivery_mode: { type: "string", enum: ["push", "inbox"], description: "Notification mode: push or inbox." },
          target_id: { type: "string", description: "Underlying session/conversation ID for push-capable engines." },
          status: { type: "string", description: "Optional status label (idle, busy, waiting)." },
          ttl_seconds: { type: "integer", minimum: 60, maximum: 604800, description: "TTL in seconds (default 86400)." },
          from_agent: { type: "string", description: "Caller agent_id for unread inbox piggyback." },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        required: ["agent_id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
      _meta: toolMeta("Registering agent", "Agent registered", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        const result = await agentHub.registerAgent(args);
        return okResult(JSON.stringify(result, null, 2), result);
      },
    },
    {
      name: "agent_dispatch",
      title: "Dispatch task to an agent",
      description:
        "Asynchronously dispatch a task to a registered agent, a raw Antigravity conversation UUID, or a local engine (antigravity, codex, claude, gemini, auto). Immediately returns a durable MCP-2026-07-28-aligned taskId handle.",
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string", description: "Target agent_id, alias, Antigravity conversation UUID, or engine name." },
          engine: { type: "string", description: "Explicit engine when creating a new instance (antigravity, codex, claude, gemini, auto)." },
          prompt: { type: "string", description: "Task instructions to send to the target agent." },
          cwd: { type: "string", description: "Optional working directory inside LOCAL_CONTROL_ROOTS." },
          title: { type: "string", description: "Short task or conversation title." },
          model: { type: "string", description: "Optional model override supported by the target engine." },
          profile: { type: "string", description: "Optional profile override (e.g. Antigravity profile)." },
          wait_seconds: { type: "integer", minimum: 0, maximum: 20, description: "Optional short wait (0-20s) before returning handle." },
          ttl_seconds: { type: "integer", minimum: 60, maximum: 604800, description: "Task retention TTL in seconds." },
          from_agent: { type: "string", description: "Caller agent_id for tracking, completion callback, and inbox piggyback." },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        required: ["prompt"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false },
      _meta: toolMeta("Dispatching agent task", "Agent task dispatched", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        const result = await agentHub.dispatchTask(args);
        return okResult(JSON.stringify(result, null, 2), result);
      },
    },
    {
      name: "agent_result",
      title: "Query, cancel, or update an agent task",
      description:
        "Check non-blocking task status and paginated output by task_id (aligned with MCP 2026-07-28 Tasks: working / input_required / completed / failed / cancelled), cancel a running task, or report completion/failure/input_required.",
      inputSchema: {
        type: "object",
        properties: {
          task_id: { type: "string", description: "Durable taskId returned by agent_dispatch." },
          action: { type: "string", enum: ["get", "cancel", "complete", "fail", "input_required"], description: "Operation (default 'get')." },
          message: { type: "string", description: "Optional status message, cancel reason, or input prompt." },
          result_text: { type: "string", description: "Final result text when action is 'complete' or error detail on 'fail'." },
          output_cursor: { type: "integer", minimum: 0, description: "Character offset cursor for paginated output retrieval." },
          max_chars: { type: "integer", minimum: 200, maximum: 32000, description: "Max output characters to return (default 4000)." },
          from_agent: { type: "string", description: "Caller agent_id for implicit renewal and unread inbox piggyback." },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        required: ["task_id"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      _meta: toolMeta("Checking agent task result", "Agent task status ready", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        const result = await agentHub.getOrUpdateResult(args);
        return okResult(JSON.stringify(result, null, 2), result);
      },
    },
    {
      name: "agent_notify",
      title: "Send agent notification or read inbox",
      description:
        "Dual-mode cross-agent messaging: action='send' pushes directly to wake push-capable targets or persists to local inbox; action='inbox' reads and marks unread messages for from_agent.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["send", "inbox"], description: "Send a notification or read inbox messages." },
          to_agent: { type: "string", description: "Recipient agent_id, alias, or Antigravity conversation UUID (for send)." },
          message: { type: "string", description: "Notification or follow-up message content (for send)." },
          title: { type: "string", description: "Optional short title." },
          task_id: { type: "string", description: "Optional related task_id (also resumes input_required tasks)." },
          from_agent: { type: "string", description: "Sender/owner agent_id (auto-registers and returns unread piggyback on send)." },
          mark_read: { type: "boolean", description: "Mark returned messages as read when action='inbox' (default true)." },
          include_read: { type: "boolean", description: "Include previously read messages when action='inbox' (default false)." },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "Max inbox messages to return (default 20)." },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, idempotentHint: false },
      _meta: toolMeta("Delivering agent notification", "Agent notification complete", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_AGENTS", config.state.allowAgents, args.control_pin, authContext);
        const result = await agentHub.notifyOrInbox(args);
        return okResult(JSON.stringify(result, null, 2), result);
      },
    },
  ];
}
