'use strict'

// The packaged WebView exposes settings only. No HTTP endpoint, token, account
// identifier or station payload is accepted from these controls.
;(() => {
  const api = window.HuinengAlerts
  if (!api?.configureTask) return
  const box = $('alertOptions')
  const actions = $('alertHint').parentElement
  function option(id, title, change) {
    const label = el('label','setting',title)
    const select = el('select')
    select.id = id
    select.add(new Option('关闭','0'))
    select.add(new Option('开启','1'))
    select.onchange = () => change(select.value==='1')
    label.append(select)
    box.append(label)
    return select
  }
  function help(text) {
    const line = el('div','line')
    const hint = el('small','',text)
    line.append(hint)
    box.append(line)
    return hint
  }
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
      s.installed ? '桌面显示最近快照，失效值仅供参考。' :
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
