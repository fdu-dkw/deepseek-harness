/** Input waiting owned by the subagent control plugin. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContextFormed, MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'tool-subagent-control': { kind: 'tool-subagent-control' } & ContextFormed
  }
}

/** Wait failures retain a stable machine-readable reason through tool execution. */
class AgentWaitError extends HarnessError {
  constructor(message: string, code: 'WAIT_INVALID_TIMEOUT' | 'WAIT_UNAVAILABLE') {
    super(message, code)
    this.name = 'AgentWaitError'
  }
}

/** One threshold at which the text appended to a timed-out `wait_agent` call changes. */
export interface WaitReminderTier {
  /** Consecutive timed-out waits at which this tier starts; a positive whole number, strictly increasing across tiers. */
  after: number
  /** Reminder text appended after the result; `{count}` expands to the current consecutive timed-out wait count. */
  text: string
}

/** Tiered reminders for timed-out `wait_agent` calls, disabled unless enabled explicitly. */
export interface WaitReminderConfig {
  /** Whether timed-out waits append the active tier's reminder; defaults to false. */
  enabled?: boolean
  /** Ascending tiers; omitted uses the shipped tiers at one and three consecutive timed-out waits. */
  tiers?: WaitReminderTier[]
}

/** Shipped tiers for `wait_agent`: one gentle reminder, then a firmer one that names the wait count. */
export const DEFAULT_WAIT_REMINDER_TIERS: WaitReminderTier[] = [
  {
    after: 1,
    text: 'This wait timed out with no new input.\n'
      + '`tool:subagent` guidance: "When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn."\n'
      + 'If you are otherwise idle, end your turn with a short status; if you truly must keep monitoring, write a script to watch for the state change or poll the status instead of waiting yourself.',
  },
  {
    after: 3,
    text: 'This wait has now timed out {count} times with no new input.\n'
      + 'Repeated waits are not producing a result. `tool:subagent` guidance: "When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn."\n'
      + 'If you are otherwise idle, end your turn with a short status; if you truly must keep monitoring, write a script to watch for the state change or poll the status instead of waiting yourself.',
  },
]

/**
 * Validate the configured tiers and return the active policy when enabled.
 * Misconfiguration fails at plugin load even while the policy is disabled.
 */
function resolveWaitReminder(config: WaitReminderConfig | undefined): readonly WaitReminderTier[] | undefined {
  const tiers = (config?.tiers ?? DEFAULT_WAIT_REMINDER_TIERS).map(tier => ({ ...tier }))
  if (tiers.length === 0) throw new Error('tool-subagent-control: waitReminder.tiers must contain at least one tier')
  let previous = 0
  for (const [index, tier] of tiers.entries()) {
    if (!Number.isSafeInteger(tier.after) || tier.after <= previous) {
      throw new Error(`tool-subagent-control: waitReminder.tiers[${index}].after must be an increasing positive whole number`)
    }
    if (tier.text.trim().length === 0) {
      throw new Error(`tool-subagent-control: waitReminder.tiers[${index}].text must be non-empty`)
    }
    previous = tier.after
  }
  return config?.enabled === true ? tiers : undefined
}

/** Select the last tier whose threshold is reached and expand its wait count. */
function renderWaitReminder(tiers: readonly WaitReminderTier[], count: number): string | undefined {
  let selected: WaitReminderTier | undefined
  for (const tier of tiers) {
    if (tier.after <= count) selected = tier
  }
  return selected?.text.replaceAll('{count}', String(count))
}

/** Pending input ids that the latest successful wait of one model tool call reported. */
type ReportedInput = WeakMap<Agent, { readonly rootCallId: ToolCallId; readonly ids: ReadonlySet<MessageId> }>

/**
 * Wait without consuming input; every settlement removes its live resources.
 * Within one model tool call, such as a `run_code` program, pending input that
 * an earlier wait already reported does not end this wait: that input reaches
 * the model only after the call finishes, so a waiting loop cannot spin on it.
 */
function waitForInput(
  ctx: Context,
  agent: Agent,
  timeoutMs: number,
  signal: AbortSignal,
  lifetime: AbortSignal,
  reported: ReportedInput,
  rootCallId: ToolCallId,
): Promise<{ timedOut: boolean }> {
  lifetime.throwIfAborted()
  if (ctx.agents.get(agent.id) !== agent) {
    throw new AgentWaitError('wait_agent requires the exact live calling agent', 'WAIT_UNAVAILABLE')
  }
  const previous = reported.get(agent)
  const seen = previous?.rootCallId === rootCallId ? previous.ids : undefined
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void): void => {
      clearTimeout(timer)
      offInbox()
      offDisposed()
      signal.removeEventListener('abort', onAbort)
      lifetime.removeEventListener('abort', onUnload)
      settle()
    }
    const onInput = (): void => {
      const pending = agent.inbox.nextStep
      if (pending.some(message => seen?.has(message.id) !== true)) {
        reported.set(agent, { rootCallId, ids: new Set(pending.map(message => message.id)) })
        finish(() => { resolve({ timedOut: false }) })
      }
    }
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Cancellation preserves the caller's exact AbortSignal reason.
    const onAbort = (): void => { finish(() => { reject(signal.reason) }) }
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- This plugin aborts its lifetime only with AgentWaitError.
    const onUnload = (): void => { finish(() => { reject(lifetime.reason) }) }
    const offInbox = ctx.on('agent/inbox/inserted', ({ agent: recipient }) => {
      if (recipient === agent) onInput()
    })
    const offDisposed = ctx.on('agent/disposed', ({ agent: disposed }) => {
      if (disposed === agent) {
        finish(() => {
          reject(new AgentWaitError('wait_agent ended because the calling agent was disposed', 'WAIT_UNAVAILABLE'))
        })
      }
    })
    signal.addEventListener('abort', onAbort, { once: true })
    lifetime.addEventListener('abort', onUnload, { once: true })
    const timer = setTimeout(() => { finish(() => { resolve({ timedOut: true }) }) }, timeoutMs)
    // Subscribe before reading pending input so an arrival cannot fall between them.
    if (signal.aborted) onAbort()
    else onInput()
  })
}

/**
 * Register one inbox wait tool and cancel its waits when the plugin unloads.
 * @param ctx - plugin context owning the tool, event listeners, and wait lifetime.
 * @param config - optional tiered reminders for timed-out waits.
 */
export function registerWaitAgent(ctx: Context, config?: WaitReminderConfig): void {
  const lifetime = new AbortController()
  const reported: ReportedInput = new WeakMap()
  const waitReminder = resolveWaitReminder(config)
  const waitCounts = new WeakMap<Agent, number>()
  ctx.effect(() => () => {
    lifetime.abort(new AgentWaitError('wait_agent ended because its plugin was unloaded', 'WAIT_UNAVAILABLE'))
  }, 'subagent-control.waits()')
  ctx.tools.register(defineTool({
    name: 'wait_agent',
    host: 'independent',
    description: 'Wait for input at your next step, including agent messages, completion notifications, and user steering. Returns immediately if new input is pending. `timedOut: false` means new input is pending. Pending input is delivered to the model after code execution finishes.',
    parameters: {
      timeout_ms: {
        type: 'integer',
        description: 'Wait duration in milliseconds, from 10000 through 3600000. Defaults to 30000.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { timedOut: { type: 'boolean', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const timeoutMs = args.timeout_ms ?? 30_000
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 10_000 || timeoutMs > 3_600_000) {
        throw new AgentWaitError('timeout_ms must be an integer from 10000 through 3600000', 'WAIT_INVALID_TIMEOUT')
      }
      if (exec.agent === undefined) {
        throw new AgentWaitError('wait_agent requires a calling agent', 'WAIT_UNAVAILABLE')
      }
      const result = await waitForInput(ctx, exec.agent, timeoutMs, exec.signal, lifetime.signal, reported, exec.rootCallId)
      if (waitReminder !== undefined) {
        if (!result.timedOut) {
          waitCounts.delete(exec.agent)
        } else {
          const count = (waitCounts.get(exec.agent) ?? 0) + 1
          waitCounts.set(exec.agent, count)
          const text = renderWaitReminder(waitReminder, count)
          if (text !== undefined) {
            exec.deferContext(createUserMessage({
              content: [{ type: 'text', text }],
              source: { kind: 'tool-subagent-control', form: 'notice', summary: 'wait_agent wait reminder' },
            }))
          }
        }
      }
      return result
    },
  }))
}
