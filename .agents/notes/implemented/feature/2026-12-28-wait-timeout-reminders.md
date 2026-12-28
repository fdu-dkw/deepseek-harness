# Agent Note: Opt-in tiered wait timeout reminders

Status: implemented

English | [中文](2026-12-28-wait-timeout-reminders.zh.md)

## Problem

Models sometimes repeat blocking waits on a running background job or subagent even when ending the turn would let the completion notice resume them. The existing guidance already tells them not to busy-poll and names ending the turn as an option; a blocked guard or a denied second wait removes a legitimate capability, because waiting in person is reasonable when the result is imminent or the host has no wake path. The same reminder must also stay silent by default so one-shot hosts and deployments without evidence are unchanged.

## Decision

Both official waiting primitives own an optional `waitReminder` config, disabled by default: `job_output(wait: true)` in [`dsh-tool-jobs`](../../../../packages/jobs/tool-jobs/README.md) and `wait_agent` in [`dsh-tool-subagent-control`](../../../../packages/subagent/tool-subagent-control/README.md). Each policy has ordered `{ after, text }` tiers. `after` is an increasing positive whole number, `text` is non-empty, and `{count}` expands to the current consecutive wait count. The shipped tiers start at 1 and 3 waits without a result; validation fails at load even while disabled.

`job_output` keeps a process-local count per Agent and job id. A timed-out `wait: true` call that returns while the job is active counts as one wait without a result; non-wait reads do not count, a wait released early by user-authored input does not count and resets the job's count, and any terminal `job_output` result clears the job's count. `wait_agent` keeps a process-local count per Agent inbox: a timed-out wait increments it, and a wait that returns pending input clears it. Each primitive selects the last tier whose threshold is reached and defers the text as a notice after its normal tool result through `exec.deferContext()`. The tool value is unchanged, no wait is blocked or shortened, and every timed-out wait receives the active tier's reminder.

Enabling is scoped by profile or preset configuration. The jobs documentation warns that a one-shot host such as `dsh --profile headless`, which exits when the agent is idle without waiting for owned background jobs, must leave the job reminder disabled; `wait_agent` is safe there because the headless runner waits for the subagent tree and delivers completion notices to the parent. The feature is disabled by default, so the desktop profile can opt in without affecting one-shot profiles.

## Alternatives considered

**Block the second wait or intercept through a guard plugin.** A hard gate removes the capability to keep waiting when that is the right choice, and an external plugin can only infer timeouts from tool arguments and rendered results rather than owning the primitive's state. The reminder stays inside each primitive and advisory.

**Blocking headless detection inside the job tool.** Detecting a one-shot host would couple a general tool package to one host composition. Default-off tiered configuration plus per-profile opt-in already keeps one-shot profiles unchanged, and the README states the scope explicitly.

**Static single reminder instead of tiers.** One text avoids counters and configuration but cannot later distinguish an early nudge from repeated no-result waits as evidence accumulates. Tiers keep both texts configurable while the shipped policy remains conservative and off.

**Attach reminders as thrown tool errors.** Errors interrupt the successful wait-return path and can be treated as failures by callers. Deferred context after the result keeps the timeout semantics intact.

## Consequences

Disabled deployments incur no reminder tokens, state, or behavior change. Enabled deployments retain each appended reminder in history until compaction; appended notices do not invalidate the reusable request prefix. Counters are guidance state in plugin memory: a plugin reload, process restart, or replaced Agent resets them to zero and they are not reconstructed from Session history.
