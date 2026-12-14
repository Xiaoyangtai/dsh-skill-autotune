/**
 * skill-autotune — 按会话开启的「技能定时续调」插件。
 *
 * 会话里让模型按你的要求写了一个 skill 之后，打开本插件；此后每隔 N 轮对话
 * （默认 10 轮）插件会自己起一轮检查：把这段时间里你提出的新要求固化进那个
 * skill 文件。没有新要求时模型只回一句话，不动任何文件。
 *
 * - 状态按会话隔离，默认关闭。
 * - 状态只存在内存里（不往会话日志里写自定义事件）；进程重启后回到关闭。
 * - 开关入口：对话输入框左侧的「技能续调」胶囊按钮，或 /skill-tune 命令。
 */

import { randomUUID } from 'node:crypto'

export const name = 'skill-autotune'
export const inject = ['commands']

const COMMAND_NAME = 'skill-tune'
const DEFAULT_INTERVAL = 10
/** interval=1 会让检查轮自己触发下一轮，形成死循环，因此下限取 2。 */
const MIN_INTERVAL = 2
const MAX_INTERVAL = 100
const MAX_SKILL_PATHS = 8
const TAG = 'skill-tune'

/** @type {Map<string, SessionTune>} */
const states = new Map()

/**
 * @typedef {object} SessionTune
 * @property {boolean} on           本会话是否开启
 * @property {number} interval      每多少轮检查一次
 * @property {number} turn          最近一轮的轮次号
 * @property {number} armedTurn     开启（或改了间隔）时的轮次号：从这里开始数
 * @property {number} firedTurn     最近一次触发检查的轮次
 * @property {number} lastRefinedTurn 最近一次检查开始时的轮次
 * @property {string[]} skills      本会话写过的 SKILL.md 路径
 */

function stateOf(sessionId) {
  let state = states.get(sessionId)
  if (state === undefined) {
    state = { on: false, interval: DEFAULT_INTERVAL, turn: 0, armedTurn: 0, firedTurn: 0, lastRefinedTurn: 0, skills: [] }
    states.set(sessionId, state)
  }
  return state
}

function sessionIdOf(agent) {
  const session = agent?.session
  if (session !== undefined && typeof session.id === 'string' && session.id !== '') return session.id
  return String(agent?.id ?? '')
}

function nextCheckpoint(state) {
  if (!state.on) return null
  const since = state.turn - state.armedTurn
  const remainder = since > 0 ? since % state.interval : 0
  return state.turn + (remainder === 0 ? state.interval : state.interval - remainder)
}

function summaryLine(state) {
  const parts = [state.on ? '已开启' : '未开启', `每 ${state.interval} 轮检查一次`]
  if (state.on) parts.push(`下次检查在第 ${nextCheckpoint(state)} 轮`)
  if (state.skills.length > 0) parts.push(`已记录 ${state.skills.length} 个技能文件`)
  return parts.join(' · ')
}

/** 人类可读的一行 + 客户端解析用的机器标签。 */
function render(state) {
  return `${summaryLine(state)}\n[${TAG}:${state.on ? 'on' : 'off'}:${state.interval}]`
}

/** 打开（或重设间隔）时从当前轮次重新起算。 */
function arm(state, on) {
  if (on && !state.on) state.armedTurn = state.turn
  state.on = on
}

const USAGE = [
  '/skill-tune          查看当前状态',
  '/skill-tune on       本会话开启自动续调',
  '/skill-tune off      本会话关闭',
  '/skill-tune toggle   切换',
  '/skill-tune interval 20  改成每 20 轮检查一次',
].join('\n')

/* ------------------------------------------------------------------ */
/* 检查点指令                                                          */
/* ------------------------------------------------------------------ */

function checkpointPrompt(state, turn, previous) {
  const skills = state.skills.length > 0
    ? state.skills.map(path => `- ${path}`).join('\n')
    : '（未记录，请在会话里找出我让你创建/维护的那个 skill 的 SKILL.md）'
  return [
    `【技能续调 · 自动检查点】本会话已开启「每 ${state.interval} 轮自动优化 skill」，现在到了第 ${turn} 轮。`,
    '',
    '请直接按下面步骤做，不要向我提问、不要等确认：',
    '',
    '1. 定位目标 skill：就是这个会话里我要求你创建的 skill（SKILL.md）。候选：',
    skills,
    `2. 对比${previous > 0 ? `自上次优化（第 ${previous} 轮）以来` : '自本会话开始以来'}我提出的新要求、纠正和偏好。只算「新」的：现有 skill 已经写到的内容不算。`,
    '3. 如果没有新要求：只回一句「无新增要求，本轮跳过优化」，不修改任何文件，然后结束。这是正常结果，不要为了完成检查点而编造改动。',
    '4. 如果有新要求：直接编辑那个 SKILL.md（必要时连同它引用的 references/、scripts/），把新要求固化进去。要求：',
    '   - 保持原有结构和文风，只改必要的地方，不要重写无关段落；',
    '   - 新要求与旧内容冲突时，以我最新要求为准；',
    '   - 不要顺手扩写、不要新建无关文件、不要新建新的 skill（除非我明确要求）。',
    '5. 最后用 1-2 句话说清：改了哪个文件、对应我哪条新要求。',
    '',
    '如果本会话的语言不是中文，用会话的语言回答。',
  ].join('\n')
}

/* ------------------------------------------------------------------ */
/* 监听                                                                */
/* ------------------------------------------------------------------ */

function onTurnStopping(payload) {
  const { agent, turn } = payload ?? {}
  if (agent === undefined || typeof turn !== 'number') return
  const sessionId = sessionIdOf(agent)
  if (sessionId === '') return
  const state = stateOf(sessionId)

  state.turn = turn
  if (!state.on) return
  // 从开启那一轮起算：开启后第 interval、2*interval… 轮的收尾触发。
  // interval=1 时 % 恒为 0，会让检查轮自己再触发一次，所以下限卡在 2。
  const since = turn - state.armedTurn
  if (since <= 0 || since % state.interval !== 0) return
  if (state.firedTurn === turn) return

  const previous = state.lastRefinedTurn
  state.firedTurn = turn
  state.lastRefinedTurn = turn
  const message = {
    id: `skill-tune-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text: checkpointPrompt(state, turn, previous) }],
    source: { kind: 'skill-tune' },
  }
  try {
    agent.followup(message)
  } catch (error) {
    ctxLogger.warn(`skill-autotune: 第 ${turn} 轮检查点排队失败: ${describeThrown(error)}`)
  }
}

let ctxLogger = { warn() {} }

function describeThrown(error) {
  return error instanceof Error ? error.message : String(error)
}

function onSessionEvent(session, event) {
  if (event?.type !== 'tool/call') return
  const args = event.data?.arguments
  if (typeof args !== 'string' || !args.includes('SKILL.md')) return
  const sessionId = typeof session?.id === 'string' ? session.id : ''
  if (sessionId === '') return
  const state = stateOf(sessionId)
  for (const match of args.matchAll(/("(?:[^"\\]|\\.)*SKILL\.md")/g)) {
    try {
      const path = JSON.parse(match[1])
      if (typeof path !== 'string' || path === '') continue
      if (state.skills.includes(path)) continue
      if (state.skills.length >= MAX_SKILL_PATHS) break
      state.skills.push(path)
    } catch {
      // 不是合法 JSON 片段就跳过
    }
  }
}

/* ------------------------------------------------------------------ */
/* 命令                                                                */
/* ------------------------------------------------------------------ */

function handleCommand(invocation) {
  const agent = invocation?.agent
  if (agent === undefined) return { kind: 'error', text: '这个命令只能在会话里用。' }
  const state = stateOf(sessionIdOf(agent))
  const raw = typeof invocation.rawInput === 'string' ? invocation.rawInput.trim() : ''
  const [verb = '', argument = ''] = raw.split(/\s+/, 2)

  switch (verb.toLowerCase()) {
    case '':
    case 'status':
      return { kind: 'success', text: render(state) }
    case 'on':
      arm(state, true)
      return { kind: 'success', text: render(state) }
    case 'off':
      state.on = false
      return { kind: 'success', text: render(state) }
    case 'toggle':
      arm(state, !state.on)
      return { kind: 'success', text: render(state) }
    case 'interval': {
      const value = Number.parseInt(argument, 10)
      if (!Number.isFinite(value) || value < MIN_INTERVAL || value > MAX_INTERVAL) {
        return { kind: 'error', text: `interval 需要 ${MIN_INTERVAL}-${MAX_INTERVAL} 之间的整数。\n${render(state)}` }
      }
      state.interval = value
      // 改了节奏就从当前轮重新起算，别沿用旧相位。
      if (state.on) state.armedTurn = state.turn
      return { kind: 'success', text: render(state) }
    }
    case 'help':
      return { kind: 'success', text: USAGE }
    default:
      return { kind: 'error', text: `不认识的子命令「${verb}」。\n${USAGE}` }
  }
}

/* ------------------------------------------------------------------ */
/* 插件入口                                                            */
/* ------------------------------------------------------------------ */

export function apply(ctx) {
  ctxLogger = ctx.logger

  ctx.effect(() => ctx.commands.register({
    definitionId: '@local/dsh-skill-autotune',
    name: COMMAND_NAME,
    description: '定时把新要求回写进本会话创建的 skill（默认每 10 轮检查一次）',
    handler: handleCommand,
  }), 'skill-autotune: /skill-tune command')

  ctx.effect(() => ctx.on('agent/turn-stopping', onTurnStopping), 'skill-autotune: turn checkpoint')
  ctx.effect(() => ctx.on('session/event', onSessionEvent), 'skill-autotune: skill path tracking')
}
