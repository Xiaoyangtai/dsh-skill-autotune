// 客户端一半的契约自测：不需要浏览器，只看模块对象、槽注册和命令回显解析。
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

const captured = {}
globalThis.window = {
  __ModuleLoader__: {
    load: ({ id, factory }) => { captured.id = id; captured.factory = factory },
  },
}

// 执行客户端脚本（它是 classic script，不是 ESM）
new Function('window', source)(globalThis.window)

const react = { createElement: (type, props, ...children) => ({ type, props, children }), useState() {}, useEffect() {}, useRef() {}, useCallback() {} }
const executed = []
const module = captured.factory((id) => {
  if (id === 'react') return react
  throw new Error('unexpected module: ' + id)
})

const assert = (cond, why) => { if (!cond) { console.error('FAIL:', why); process.exitCode = 1 } else console.log('ok  ', why) }

assert(captured.id === '@local/dsh-skill-autotune', 'registers under the package id')
assert(Array.isArray(module.inject) && module.inject.includes('slots') && module.inject.includes('remote.commands'), 'declares slots + remote.commands')
assert(typeof module.apply === 'function', 'exports apply')
assert(typeof module.SkillTuneChip === 'function', 'exports the chip component')

let localeCall
let hole
let registration
let component
const ctx = {
  effect: (fn) => { fn() },
  locale: { register: (ns, dict) => { localeCall = { ns, dict }; return () => {} } },
  slots: {
    inject: (name, cb) => { hole = name; return cb() },
    register: (reg, comp) => { registration = reg; component = comp; return () => {} },
  },
  remote: {
    commands: {
      execute: async (sessionId, line, attachments) => {
        executed.push({ sessionId, line, attachments })
        return { ok: true, value: { commandId: 'c1', result: { kind: 'success', text: '已开启 · 每 10 轮检查一次\n[skill-tune:on:10]' } } }
      },
    },
  },
}
module.apply(ctx)

assert(localeCall?.ns === 'skill-autotune' && localeCall.dict.zh && localeCall.dict.en, 'registers zh+en dictionaries')
assert(hole === 'conversation.input.left', 'targets the composer tool row')
assert(registration.name === 'conversation.input.left' && registration.id === 'skill-autotune', 'registration shape')
assert(registration.locale === 'skill-autotune' && typeof registration.inject === 'function', 'registration locale + per-session inject')
assert(component === module.SkillTuneChip, 'registers the chip component')

const props = registration.inject('s1')
assert(typeof props.tuneStatus === 'function' && typeof props.tuneToggle === 'function', 'injects status + toggle')
const status = await props.tuneStatus()
assert(executed[0].sessionId === 's1' && executed[0].line === '/skill-tune status', 'status goes through /skill-tune status')
assert(executed[0].attachments.length === 0, 'passes an empty attachment list')
assert(status.state?.on === true && status.state.interval === 10, 'parses [skill-tune:on:10]')

const toggle = await props.tuneToggle()
assert(executed[1].line === '/skill-tune toggle', 'toggle goes through /skill-tune toggle')
assert(toggle.state?.on === true, 'parses toggle echo')

// 失败路径：remote 返回 !ok 时把错误交回组件
ctx.remote.commands.execute = async () => ({ ok: false, error: { code: 'unavailable', message: 'no such command' } })
const failed = await registration.inject('s1').tuneToggle()
assert(failed.error?.includes('no such command'), 'surfaces remote errors')

console.log(process.exitCode ? '\nFAILED' : '\nALL PASS')
