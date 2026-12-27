'use strict'

// The packaged WebView exposes settings only. No HTTP endpoint, token, account
// identifier or station payload is accepted from these controls.
;(() => {
  const api = window.HuinengAlerts
  if (!api?.configureTask) return
  const box = $('alertOptions')
  const actions = $('alertHint').parentElement
  function option(id, title, change, parent = box) {
    const label = el('label','setting',title)
    const select = el('select')
    select.id = id
    select.add(new Option('关闭','0'))
    select.add(new Option('开启','1'))
    select.onchange = () => change(select.value==='1')
    label.append(select)
    parent.append(label)
    return select
  }
  function help(text) {
    const line = el('div','line')
    const hint = el('small','',text)
    line.append(hint)
    box.append(line)
    return hint
  }
  function alarmPolicy() {
    const panel = el('div')
    panel.id = 'alarmPolicy'
    panel.hidden = true
    box.append(panel)
    const quiet = option('alarmQuiet','告警免打扰',save,panel)
    const hours = el('div')
    const range = el('div','quiet-range')
    const hint = el('small')
    hours.append(range)
    const start = time('quietStart','开始时间')
    const end = time('quietEnd','结束时间')
    const urgent = option('quietUrgent','紧急告警例外',save,hours)
    hours.append(hint)
    const diagnosis = el('details')
    const title = el('summary','','告警通知诊断')
    const status = el('span')
    title.append(status)
    const check = el('p'), recent = el('p')
    const totals = el('div','diagnosis')
    const counts = {}
    for (const [key,label] of Object.entries({submitted:'提交系统',filtered:'级别过滤',silenced:'免打扰',blocked:'系统受限'})) {
      const item = el('div')
      counts[key] = el('b')
      item.append(el('small','',label),counts[key])
      totals.append(item)
    }
    diagnosis.append(title,check,recent,totals,el('small','',
      '本次登录期间，仅统计开启通知后新发现的未恢复告警。首次读取作为基准，试发不计入。按告警条数统计，提交系统不代表已送达。'))
    panel.append(hours,diagnosis)

    function time(id,label) {
      const line = el('label','',label)
      const select = el('select')
      select.id = id
      const pad = n => String(n).padStart(2,'0')
      for (let i = 0; i < 1440; i += 15) {
        select.add(new Option(pad(Math.floor(i/60))+':'+pad(i%60),String(i)))
      }
      select.onchange = save
      line.append(select)
      range.append(line)
      return select
    }
    function save() {
      api.configureQuiet(quiet.value==='1',Number(start.value),Number(end.value),urgent.value==='1')
    }
    let timer
    return (s,locked) => {
      clearTimeout(timer)
      const a = s.alarm
      panel.hidden = !s.ready || !s.canAlarm || !s.level || !a
      if (panel.hidden) {
        diagnosis.open = false
        return
      }
      reflect(quiet,true,a.enabled,locked)
      hours.hidden = !a.enabled
      reflect(urgent,true,a.urgent,locked)
      for (const [select,value,other] of [[start,a.start,a.end],[end,a.end,a.start]]) {
        select.value = String(value)
        select.disabled = locked
        const previous = select.querySelector('option[disabled]')
        if (previous && Number(previous.value)!==other) previous.disabled = false
        if (!select.options[other/15].disabled) select.options[other/15].disabled = true
      }
      end.parentElement.firstChild.textContent = a.start>a.end ? '结束时间（次日）' : '结束时间'
      hint.textContent = '按本机检查时间，'+(a.urgent ? '时段内仅提醒紧急告警。' : '时段内所有告警均静默。')+
        '静默告警不补发。工单、巡检和手动试发不受影响。'
      status.textContent = !s.allowed ? '系统通知已关闭' : a.offline ? '告警读取失败' :
        !a.checked ? '等待首次读取' : a.active ? a.urgent ? '当前仅提醒紧急' : '当前静默' : '通道已开启'
      status.className = !s.allowed || a.offline || a.active ? 'warn' : a.checked ? 'ok' : 'small'
      check.textContent = '上次成功读取　'+date(a.checked,true)
      recent.textContent = '上次提交系统　'+date(a.lastSubmitted,true)
      for (const [key,count] of Object.entries(counts)) count.textContent = a[key]
      if (a.enabled && tab==='profile' && !document.hidden) {
        timer = setTimeout(() => {
          if (tab==='profile' && !document.hidden) window.onHuinengAlerts()
        }, 60050-Date.now()%60000)
      }
    }
  }
  const reflectPolicy = api.configureQuiet && alarmPolicy()
  const orders = option('orderAlerts','指派给我的工单',v => api.configureTask('orders',v))
  const plans = option('planAlerts','巡检到期提醒',v => api.configureTask('plans',v))
  const tasks = help('')
  box.append(actions)
  const duty = option('onDutyAlerts','在岗提醒',v => api.duty(v))
  const shift = help('')
  const widget = option('widgetDisplay','桌面小组件',v => api.showWidget(v))
  const pinHint = help('')
  const pin = button('link','添加到桌面',() => api.pinWidget())
  pin.id = 'pinWidget'
  pinHint.parentElement.append(pin)
  let pinUnsupported = false
  window.onHuinengPinUnavailable = () => {
    pinUnsupported = true
    window.onHuinengAlerts()
  }

  function reflect(select, visible, value, disabled) {
    select.parentElement.hidden = !visible
    select.value = String(Number(value))
    select.disabled = disabled
  }
  window.onHuinengAlerts = () => {
    box.hidden = sample || !session || !feed
    if (box.hidden) return
    const s = JSON.parse(api.status())
    const locked = !s.ready || s.pending
    reflect($('alertLevel'), s.canAlarm, s.level, locked)
    reflectPolicy?.(s,locked)
    reflect(orders, s.canOrder, s.orders, locked)
    reflect(plans, s.canPlan, s.plans, locked)
    tasks.parentElement.hidden = !s.canOrder && !s.canPlan
    tasks.textContent = [s.canOrder && '按登录名或姓名匹配未完工工单。',
      s.canPlan && '巡检提醒包含今日应检和逾期计划。'].filter(Boolean).join('')
    $('alertSettings').hidden = !s.ready || !s.blocked
    $('previewAlert').hidden = !s.ready || !s.enabled || s.blocked
    const timing = !s.enabled ? '通知默认关闭' : s.duty ? '在岗提醒已开启' :
      s.scheduled ? '后台约每 15 分钟检查，系统可能延迟' : '仅前台检查'
    $('alertHint').textContent = !s.ready ? '请重新连接站点' : s.pending ? '等待系统授权' :
      s.blocked ? '部分系统通知已关闭' : timing +
        (s.enabled && s.offline ? ' · 部分数据不可用' : s.enabled && s.lastCheck ? ' · 最近 '+date(s.lastCheck) : '')
    const hasChannel = s.canAlarm || s.canOrder || s.canPlan
    reflect(duty, hasChannel, s.duty, locked || (!s.duty && !s.dutyAllowed))
    shift.parentElement.hidden = !hasChannel
    shift.textContent = !s.dutyAllowed ? '先启用至少一项通知并允许系统提醒。' :
      (s.dutyMessage ? s.dutyMessage+'。' : '') + '在岗期间显示常驻通知，最长 6 小时，可随时停止。' +
      (s.duty ? '' : '支持事件订阅的站点可即时提醒，其他站点每分钟检查。') +
      '退出登录、进程结束或系统限制会中断提醒。'
    reflect(widget, true, s.widget, locked)
    pin.hidden = !s.widget || s.installed || pinUnsupported
    pinHint.textContent = !s.widget ? '开启后，桌面将显示本站名称、负荷和未恢复告警数。' :
      s.installed ? '拉高小组件可查看负荷趋势。失效值仅供参考。' :
      pinUnsupported ? '长按桌面，在小组件中添加「汇能 · 站点概览」。' : '允许显示当前账号的站点快照。'
  }

  window.onHuinengReminder = page => {
    if (!feed || sample || !session || window.fieldKit?.isBusy?.()) return
    const version = epoch
    function show() {
      if (version!==epoch || !feed || !session || sample || window.fieldKit?.isBusy?.()) return
      window.choicePicker?.reset()
      window.calendar?.reset()
      window.fieldKit?.reset()
      window.dailyReport?.reset()
      window.shiftEnergy?.reset()
      window.duty?.reset()
      window.watchDesk?.reset()
      if (page==='alarms') return window.onHuinengOpenAlarms()
      if (page==='orders' && window.workOrders.canRead()) {
        $('orderClear').click()
        window.workOrders.open()
      } else if (page==='plans' && window.inspections.canRead()) {
        window.inspections.open()
      } else if (page==='overview' || page==='profile') {
        switchTab(page)
        if (page==='overview') refresh()
      }
    }
    if (!window.fieldOps.guard(show)) show()
  }
})()
