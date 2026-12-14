import { apply } from '../index.js'

const reg = {}
const listeners = {}
const warned = []
const disposers = []
const ctx = {
  logger: { warn: (m) => warned.push(m), info() {}, debug() {} },
  effect: (fn) => { disposers.push(fn()); return undefined },
  commands: { register: (def) => { reg.command = def; return () => {} } },
  on: (event, fn) => { listeners[event] = fn; return () => {} },
}
apply(ctx)

const sent = []
const agent = (id) => ({ id, session: { id }, followup: (m) => sent.push(m) })
const cmd = (id, rawInput) => reg.command.handler({ commandId: 'c1', agent: agent(id), rawInput, attachments: [], signal: new AbortController().signal })
const turn = (id, n) => listeners['agent/turn-stopping']({ agent: agent(id), turn: n, signal: new AbortController().signal })
const toolCall = (id, path) => listeners['session/event']({ id }, {
  type: 'tool/call', seq: 1, data: { turn: 1, step: 1, callId: 'x', name: 'write', arguments: JSON.stringify({ file_path: path, content: '# hi' }) },
})

const assert = (cond, why) => { if (!cond) { console.error('FAIL:', why); process.exitCode = 1 } else console.log('ok  ', why) }

assert(reg.command.name === 'skill-tune', 'command registered as skill-tune')
assert(cmd('s1', '').text.includes('未开启'), 'defaults to off')
assert(cmd('s1', 'on').text.includes('[skill-tune:on:10]'), 'on returns machine tag')

for (const n of [1, 5, 9]) turn('s1', n)
assert(sent.length === 0, 'no checkpoint before turn 10')
turn('s1', 10)
assert(sent.length === 1, 'fires at turn 10')
assert(sent[0].role === 'user' && sent[0].source.kind === 'skill-tune', 'message shape')
assert(sent[0].content[0].text.includes('第 10 轮'), 'prompt names the turn')
turn('s1', 10)
assert(sent.length === 1, 'same turn does not re-fire')
for (const n of [11, 12, 19]) turn('s1', n)
assert(sent.length === 1, 'no fire between checkpoints')
turn('s1', 20)
assert(sent.length === 2, 'fires again at turn 20')
assert(sent[1].content[0].text.includes('第 10 轮'), 'second checkpoint cites previous refinement turn')

// other session stays off
turn('s2', 10)
assert(sent.length === 2, 'session isolation: s2 is off')

toolCall('s1', '/w/skills/foo/SKILL.md')
toolCall('s1', '/w/skills/foo/SKILL.md')
toolCall('s1', '/w/skills/bar/SKILL.md')
const status = cmd('s1', 'status').text
assert(status.includes('已记录 2 个技能文件'), 'dedupes and counts skill paths')
assert(sent[1].content[0].text.includes('/w/skills/foo/SKILL.md') === false, 'earlier prompt unaffected')
turn('s1', 30)
assert(sent[2].content[0].text.includes('/w/skills/foo/SKILL.md'), 'prompt lists recorded skill path')

assert(cmd('s1', 'off').text.includes('[skill-tune:off:10]'), 'off works')
assert(cmd('s1', 'toggle').text.includes('[skill-tune:on:10]'), 'toggle works')
assert(cmd('s1', 'interval 3').text.includes('[skill-tune:on:3]'), 'interval set')
// 改间隔从当前轮（30）重新起算：下次 33
assert(cmd('s1', 'status').text.includes('下次检查在第 33 轮'), 'interval change re-arms from now')
assert(cmd('s1', 'interval 1').kind === 'error', 'interval 1 rejected')
assert(cmd('s1', 'interval abc').kind === 'error', 'non-numeric rejected')
assert(cmd('s1', 'nope').kind === 'error', 'unknown subcommand rejected')
turn('s1', 33)
assert(sent.length === 4, 're-fires on the new interval (turn 33 = 11*3)')
assert(warned.length === 0, 'no warnings')

// 从开启那一刻起算，而不是绝对轮次号
for (const n of [1, 2, 3, 4, 5, 6, 7]) turn('s5', n)
cmd('s5', 'on')
assert(cmd('s5', 'status').text.includes('下次检查在第 17 轮'), 'arming at turn 7 schedules turn 17')
const before = sent.length
for (const n of [8, 12, 16]) turn('s5', n)
assert(sent.length === before, 'no check before the arming-relative checkpoint')
turn('s5', 17)
assert(sent.length === before + 1, 'fires at turn 17 after arming at turn 7')
assert(sent[before].content[0].text.includes('第 7 轮开启') === false && sent[before].content[0].text.includes('第 17 轮'), 'prompt reports the firing turn')

// a throwing followup must be logged, not thrown
const bad = { id: 's3', session: { id: 's3' }, followup: () => { throw new Error('boom') } }
cmd('s3', 'on')
listeners['agent/turn-stopping']({ agent: bad, turn: 10 })
assert(warned.length === 1 && warned[0].includes('boom'), 'followup failure is logged')

console.log(process.exitCode ? '\nFAILED' : '\nALL PASS')
