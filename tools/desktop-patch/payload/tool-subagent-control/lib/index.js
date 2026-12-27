import z from "@deepseek-ai/schemastery";
import { ToolContextUnavailableError, defineTool } from "@deepseek-ai/dsh-tools";
import { ROOT_AGENT_NAME } from "@deepseek-ai/dsh-subagent";
import { HarnessError, createUserMessage } from "@deepseek-ai/dsh-llm";
//#region lib/types/list-agents.js
/** Discover the caller's entire subagent tree; the control plugin owns registration. */
/** Report turn activity without exposing whether the child is loaded. */
function statusOf(agents, id) {
	return agents.get(id)?.status === "running" ? "running" : "inactive";
}
/** Project one service row into the model-facing entry, or omit a one-shot or external child. */
function project(agents, entry) {
	const name = entry.path ?? entry.id;
	if (entry.kind === "diagnostic") return {
		name,
		status: entry.reason
	};
	if (entry.mode !== "continuable") return void 0;
	return {
		name,
		status: statusOf(agents, entry.id),
		description: entry.label
	};
}
/**
* Register the `list_agents` tool.
* @param ctx - context carrying the tool registry, subagent service, and live Agent registry.
* @returns the registered definition for scoped availability checks.
*/
function registerListAgents(ctx) {
	const definition = defineTool({
		name: "list_agents",
		host: "independent",
		description: "List your entire subagent tree: the root agent and all reachable continuable descendants, including yourself. Shared capacity reports running/limit; do not spawn more agents when capacity is limited. Rows carry names, descriptions, and status. A descendant's name is its path from the root, such as reviewer/checker. You can message any other agent in the subagent tree. running means it is working; inactive means no turn is executing; it does not indicate task completion, success, or failure. corrupt, unsupported, or unavailable means this row's own descendants could not be read; the row itself is still a member you can message. While you remain active, you will be notified when a direct child finishes; there is no need to keep checking its status. Use send_message to continue the conversation.",
		parameters: {},
		isConcurrencySafe: () => true,
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					running: {
						type: "integer",
						required: true
					},
					limit: {
						type: "integer",
						required: true
					},
					agents: {
						type: "array",
						required: true,
						items: {
							type: "object",
							additionalProperties: false,
							properties: {
								name: {
									type: "string",
									required: true
								},
								status: {
									type: "string",
									required: true,
									enum: [
										"running",
										"inactive",
										"corrupt",
										"unsupported",
										"unavailable"
									]
								},
								description: { type: "string" }
							}
						}
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: [`Subagent capacity: running=${value.running}, limit=${value.limit}`, ...value.agents.map((entry) => `${entry.name} [${entry.status}]${entry.description === void 0 ? "" : ` — ${entry.description}`}`)].join("\n")
			}]
		},
		async execute(_args, exec) {
			const parent = exec.agent;
			if (!parent) throw new ToolContextUnavailableError("list_agents requires a calling agent (exec.agent was undefined)");
			const root = ctx.subagents.rootOf(parent);
			const entries = await ctx.subagents.listDescendants(root.id, exec.signal);
			return {
				...ctx.subagents.capacityOf(parent),
				agents: [{
					name: ROOT_AGENT_NAME,
					status: statusOf(ctx.agents, root.id),
					description: "root agent"
				}, ...entries.map((entry) => project(ctx.agents, entry)).filter((entry) => entry !== void 0)]
			};
		}
	});
	ctx.tools.register(definition);
	return definition;
}
//#endregion
//#region lib/types/wait-agent.js
/** Input waiting owned by the subagent control plugin. */
/** Wait failures retain a stable machine-readable reason through tool execution. */
var AgentWaitError = class extends HarnessError {
	constructor(message, code) {
		super(message, code);
		this.name = "AgentWaitError";
	}
};
/** Shipped tiers for `wait_agent`: one gentle reminder, then a firmer one that names the wait count. */
const DEFAULT_WAIT_REMINDER_TIERS = [{
	after: 1,
	text: "This wait timed out with no new input.\n`tool:subagent` guidance: \"When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn.\"\nIf you are otherwise idle, end your turn with a short status; if you truly must keep monitoring, write a script to watch for the state change or poll the status instead of waiting yourself."
}, {
	after: 3,
	text: "This wait has now timed out {count} times with no new input.\nRepeated waits are not producing a result. `tool:subagent` guidance: \"When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn.\"\nIf you are otherwise idle, end your turn with a short status; if you truly must keep monitoring, write a script to watch for the state change or poll the status instead of waiting yourself."
}];
/**
* Validate the configured tiers and return the active policy when enabled.
* Misconfiguration fails at plugin load even while the policy is disabled.
*/
function resolveWaitReminder(config) {
	const tiers = (config?.tiers ?? DEFAULT_WAIT_REMINDER_TIERS).map((tier) => ({ ...tier }));
	if (tiers.length === 0) throw new Error("tool-subagent-control: waitReminder.tiers must contain at least one tier");
	let previous = 0;
	for (const [index, tier] of tiers.entries()) {
		if (!Number.isSafeInteger(tier.after) || tier.after <= previous) throw new Error(`tool-subagent-control: waitReminder.tiers[${index}].after must be an increasing positive whole number`);
		if (tier.text.trim().length === 0) throw new Error(`tool-subagent-control: waitReminder.tiers[${index}].text must be non-empty`);
		previous = tier.after;
	}
	return config?.enabled === true ? tiers : void 0;
}
/** Select the last tier whose threshold is reached and expand its wait count. */
function renderWaitReminder(tiers, count) {
	let selected;
	for (const tier of tiers) if (tier.after <= count) selected = tier;
	return selected?.text.replaceAll("{count}", String(count));
}
/**
* Wait without consuming input; every settlement removes its live resources.
* Within one model tool call, such as a `run_code` program, pending input that
* an earlier wait already reported does not end this wait: that input reaches
* the model only after the call finishes, so a waiting loop cannot spin on it.
*/
function waitForInput(ctx, agent, timeoutMs, signal, lifetime, reported, rootCallId) {
	lifetime.throwIfAborted();
	if (ctx.agents.get(agent.id) !== agent) throw new AgentWaitError("wait_agent requires the exact live calling agent", "WAIT_UNAVAILABLE");
	const previous = reported.get(agent);
	const seen = previous?.rootCallId === rootCallId ? previous.ids : void 0;
	return new Promise((resolve, reject) => {
		const finish = (settle) => {
			clearTimeout(timer);
			offInbox();
			offDisposed();
			signal.removeEventListener("abort", onAbort);
			lifetime.removeEventListener("abort", onUnload);
			settle();
		};
		const onInput = () => {
			const pending = agent.inbox.nextStep;
			if (pending.some((message) => seen?.has(message.id) !== true)) {
				reported.set(agent, {
					rootCallId,
					ids: new Set(pending.map((message) => message.id))
				});
				finish(() => {
					resolve({ timedOut: false });
				});
			}
		};
		const onAbort = () => {
			finish(() => {
				reject(signal.reason);
			});
		};
		const onUnload = () => {
			finish(() => {
				reject(lifetime.reason);
			});
		};
		const offInbox = ctx.on("agent/inbox/inserted", ({ agent: recipient }) => {
			if (recipient === agent) onInput();
		});
		const offDisposed = ctx.on("agent/disposed", ({ agent: disposed }) => {
			if (disposed === agent) finish(() => {
				reject(new AgentWaitError("wait_agent ended because the calling agent was disposed", "WAIT_UNAVAILABLE"));
			});
		});
		signal.addEventListener("abort", onAbort, { once: true });
		lifetime.addEventListener("abort", onUnload, { once: true });
		const timer = setTimeout(() => {
			finish(() => {
				resolve({ timedOut: true });
			});
		}, timeoutMs);
		if (signal.aborted) onAbort();
		else onInput();
	});
}
/**
* Register one inbox wait tool and cancel its waits when the plugin unloads.
* @param ctx - plugin context owning the tool, event listeners, and wait lifetime.
* @param config - optional tiered reminders for timed-out waits.
*/
function registerWaitAgent(ctx, config) {
	const lifetime = new AbortController();
	const reported = /* @__PURE__ */ new WeakMap();
	const waitReminder = resolveWaitReminder(config);
	const waitCounts = /* @__PURE__ */ new WeakMap();
	ctx.effect(() => () => {
		lifetime.abort(new AgentWaitError("wait_agent ended because its plugin was unloaded", "WAIT_UNAVAILABLE"));
	}, "subagent-control.waits()");
	ctx.tools.register(defineTool({
		name: "wait_agent",
		host: "independent",
		description: "Wait for input at your next step, including agent messages, completion notifications, and user steering. Returns immediately if new input is pending. `timedOut: false` means new input is pending. Pending input is delivered to the model after code execution finishes.",
		parameters: { timeout_ms: {
			type: "integer",
			description: "Wait duration in milliseconds, from 10000 through 3600000. Defaults to 30000."
		} },
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: { timedOut: {
					type: "boolean",
					required: true
				} }
			},
			render: (_args, value) => [{
				type: "text",
				text: JSON.stringify(value)
			}]
		},
		async execute(args, exec) {
			const timeoutMs = args.timeout_ms ?? 3e4;
			if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1e4 || timeoutMs > 36e5) throw new AgentWaitError("timeout_ms must be an integer from 10000 through 3600000", "WAIT_INVALID_TIMEOUT");
			if (exec.agent === void 0) throw new AgentWaitError("wait_agent requires a calling agent", "WAIT_UNAVAILABLE");
			const result = await waitForInput(ctx, exec.agent, timeoutMs, exec.signal, lifetime.signal, reported, exec.rootCallId);
			if (waitReminder !== void 0) if (!result.timedOut) waitCounts.delete(exec.agent);
			else {
				const count = (waitCounts.get(exec.agent) ?? 0) + 1;
				waitCounts.set(exec.agent, count);
				const text = renderWaitReminder(waitReminder, count);
				if (text !== void 0) exec.deferContext(createUserMessage({
					content: [{
						type: "text",
						text
					}],
					source: {
						kind: "tool-subagent-control",
						form: "notice",
						summary: "wait_agent wait reminder"
					}
				}));
			}
			return result;
		}
	}));
}
//#endregion
//#region lib/types/index.js
/**
* Shared messaging, inbox waiting, interruption, and child discovery tools.
* They perform no lifecycle routing of their own —
* residency, cold resume, and interrupt authorization belong to the subagent
* service — and they live apart from the provider-bound
* `@deepseek-ai/dsh-tool-subagent` instances so multiple delegation tools share
* one control API.
* @module @deepseek-ai/dsh-tool-subagent-control
*/
const name = "tool-subagent-control";
const inject = [
	"tools",
	"subagents",
	"agents",
	"systemPrompt"
];
/** Loader schema for subagent control tools and their optional wait reminders. */
const Config = z.object({
	interrupt: z.boolean().default(true),
	waitReminder: z.object({
		enabled: z.boolean().default(false),
		tiers: z.array(z.object({
			after: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
			text: z.string().min(1)
		})).default(DEFAULT_WAIT_REMINDER_TIERS.map((tier) => ({ ...tier })))
	}).default({})
});
/**
* Register the shared subagent control and discovery tools.
* @param ctx - context carrying tools, subagents, live Agents, and prompt assembly.
* @param config - optional tool registration settings.
*/
function apply(ctx, config = {}) {
	const interrupt = config.interrupt !== false;
	registerListAgents(ctx);
	registerWaitAgent(ctx, config.waitReminder);
	const sendMessage = defineTool({
		name: "send_message",
		host: "independent",
		description: "Send a message to an agent. A working agent receives it at its next step; an idle agent starts a new turn with it. Returns delivery confirmation.",
		parameters: {
			agent: {
				type: "string",
				required: true,
				description: "The name of another agent in your subagent tree, as shown by list_agents."
			},
			message: {
				type: "string",
				required: true,
				description: "The message to deliver to the agent."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: { messageId: {
					type: "string",
					required: true
				} }
			},
			render: (args, _value) => [{
				type: "text",
				text: `message delivered to agent ${args.agent}`
			}]
		},
		async execute(args, exec) {
			const sender = exec.agent;
			if (!sender) throw new ToolContextUnavailableError("send_message requires a calling agent (exec.agent was undefined)");
			const message = [{
				type: "text",
				text: args.message
			}];
			const targetId = await ctx.subagents.resolveName(sender, args.agent, exec.signal);
			return { messageId: await ctx.subagents.sendMessage(sender, targetId, message, { signal: exec.signal }) };
		}
	});
	ctx.tools.register(sendMessage);
	ctx.systemPrompt.context({
		name: "subagent:identity",
		order: ctx.systemPrompt.getContextOrder("SUBAGENT_DELEGATION"),
		required: true,
		interpolate: false,
		text: ({ agent }) => {
			if (agent === void 0) return "";
			try {
				const names = ctx.subagents.namesOf(agent);
				let identity = names.parent === void 0 ? `You are the root agent. Your name is ${JSON.stringify(names.self)}.` : `You are a subagent delegated by agent ${JSON.stringify(names.parent)}.\nYour name is ${JSON.stringify(names.self)}.\nThe root agent of your collaboration tree is ${JSON.stringify(ROOT_AGENT_NAME)}.`;
				const guidance = ["To message other agents, use send_message({ agent: \"<agent-name>\", message: \"...\" })."];
				if (names.parent !== void 0 && ctx.get("agentTeams")?.isEnabled(agent) !== true) guidance.push("When you finish, use send_message to send a self-contained result to the agent that delegated you. Message any agent as soon as a finding changes what it should do next; sending a message does not end your turn.");
				guidance.push("Use list_agents({}) to find your collaborator agents and their names.");
				identity += "\n\n" + guidance.join("\n");
				return identity;
			} catch (error) {
				if (!(typeof error === "object" && error !== null && "name" in error && error.name === "SubagentError" && "code" in error && error.code === "UNAUTHORIZED")) throw error;
				return `Your agent id is ${JSON.stringify(agent.id)}. Your subagent tree root is unavailable. Continue independent work; subagent discovery and messaging require an active root.`;
			}
		}
	});
	if (!interrupt) return;
	ctx.tools.register(defineTool({
		name: "interrupt_agent",
		host: "independent",
		description: "Ask a subagent to stop its current work. This call returns without waiting for it to stop. You can continue a local subagent's conversation later with send_message. External executions stop permanently and cannot receive follow-ups. Subagents it started will keep running.",
		parameters: { agent: {
			type: "string",
			required: true,
			description: "The name of an agent created under you: your direct child or a deeper descendant."
		} },
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: { accepted: {
					type: "boolean",
					required: true
				} }
			},
			render: (args, _value) => [{
				type: "text",
				text: `interrupt requested for agent ${args.agent}`
			}]
		},
		async execute(args, exec) {
			const caller = exec.agent;
			if (!caller) throw new ToolContextUnavailableError("interrupt_agent requires a calling agent (exec.agent was undefined)");
			const targetId = await ctx.subagents.resolveName(caller, args.agent, exec.signal);
			ctx.subagents.interrupt(targetId, {
				kind: "ancestor",
				agent: caller
			});
			return { accepted: true };
		}
	}));
}
//#endregion
export { Config, apply, inject, name };
