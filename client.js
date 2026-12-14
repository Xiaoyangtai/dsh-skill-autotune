/**
 * skill-autotune — 客户端一半：对话输入框左侧的「技能续调」开关。
 *
 * 状态不在客户端存：每次挂载先向宿主问一次 /skill-tune status，
 * 点击时发 /skill-tune toggle，从命令回显里的 [skill-tune:on:10] 机器标签读结果。
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-skill-autotune',
  factory: (require) => {
    const NS = 'skill-autotune'
    const React = require('react')
    const h = React.createElement

    /** @type {readonly string[]} */
    const inject = ['slots', 'locale', 'remote', 'remote.commands']

    const dictionaries = {
      zh: {
        label: '技能续调',
        loading: '读取中',
        on: '技能续调 · 开',
        off: '技能续调',
        titleOn: '本会话每 {interval} 轮检查一次：有新要求就写回 skill，没有就跳过。点一下关闭。',
        titleOff: '点一下开启：每 {interval} 轮把你的新要求写回本会话创建的 skill。',
        titleLoading: '正在读取本会话的技能续调状态',
        failed: '切换失败',
      },
      en: {
        label: 'Skill tune',
        loading: 'Loading',
        on: 'Skill tune · on',
        off: 'Skill tune',
        titleOn: 'Every {interval} turns this session folds your new requirements back into the skill. Click to turn off.',
        titleOff: 'Click to refine the skill created in this session with your new requirements every {interval} turns.',
        titleLoading: 'Reading this session\u2019s skill-tune state',
        failed: 'Toggle failed',
      },
    }

    const STATE_PATTERN = /\[skill-tune:(on|off):(\d+)\]/

    function parseState(text) {
      const match = STATE_PATTERN.exec(typeof text === 'string' ? text : '')
      if (match === null) return null
      return { on: match[1] === 'on', interval: Number.parseInt(match[2], 10) }
    }

    function createRunner(remote, sessionId) {
      return async function run(line) {
        const result = await remote.commands.execute(sessionId, line, [])
        if (result === undefined) return { error: 'command unavailable' }
        if (!result.ok) return { error: `${result.error.message} (${result.error.code})` }
        const execution = result.value
        const text = execution?.result?.text ?? ''
        return { text, state: parseState(text) }
      }
    }

    const lightning = () => h('svg', {
      width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
      'aria-hidden': true,
    }, h('path', { d: 'M13 2 4 14h7l-1 8 9-12h-7l1-8Z' }))

    function SkillTuneChip(props) {
      const { sessionId, tuneStatus, tuneToggle, t } = props
      const [state, setState] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [failure, setFailure] = React.useState(null)
      const latest = React.useRef({ tuneStatus, tuneToggle })
      latest.current = { tuneStatus, tuneToggle }

      React.useEffect(() => {
        let alive = true
        setState(null)
        setFailure(null)
        latest.current.tuneStatus().then((reply) => {
          if (!alive) return
          if (reply.error !== undefined) setFailure(reply.error)
          else if (reply.state !== null) setState(reply.state)
        }).catch((error) => {
          if (alive) setFailure(String(error?.message ?? error))
        })
        return () => { alive = false }
      }, [sessionId])

      const click = React.useCallback(() => {
        if (busy) return
        setBusy(true)
        setFailure(null)
        latest.current.tuneToggle().then((reply) => {
          if (reply.error !== undefined) setFailure(reply.error)
          else if (reply.state !== null) setState(reply.state)
        }).catch((error) => {
          setFailure(String(error?.message ?? error))
        }).finally(() => { setBusy(false) })
      }, [busy])

      const on = state?.on === true
      const label = state === null ? t('loading') : on ? t('on') : t('off')
      const title = state === null
        ? t('titleLoading')
        : on ? t('titleOn', { interval: state.interval }) : t('titleOff', { interval: state.interval })

      return h('button', {
        type: 'button',
        onClick: click,
        disabled: busy,
        title: failure === null ? title : `${t('failed')}: ${failure}`,
        'aria-pressed': on,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          height: 26,
          padding: '0 10px',
          margin: '0 2px',
          borderRadius: 8,
          border: on
            ? '1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent)'
            : '1px solid var(--dsw-alias-border-l1)',
          background: on
            ? 'color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent)'
            : 'var(--dsw-alias-bg-layer-2)',
          color: on ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)',
          font: 'inherit',
          fontSize: 12,
          lineHeight: 1,
          whiteSpace: 'nowrap',
          cursor: busy ? 'default' : 'pointer',
          opacity: busy ? 0.6 : 1,
          transition: 'background 120ms ease, color 120ms ease',
        },
      }, lightning(), h('span', null, label))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'skill-autotune: dictionaries')
      ctx.effect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'skill-autotune',
        order: 30,
        locale: NS,
        inject: (sessionId) => {
          const run = createRunner(ctx.remote, sessionId)
          return {
            tuneStatus: () => run('/skill-tune status'),
            tuneToggle: () => run('/skill-tune toggle'),
          }
        },
      }, SkillTuneChip)), 'skill-autotune: composer chip')
    }

    return { inject, apply, SkillTuneChip }
  },
})
