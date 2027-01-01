(() => {
const localKey = 'mindlab:conversations:v1'
const loginKey = 'mindlab:login:v1'
let account = null
let saving = false
let syncIssue = ''
let syncing = Promise.resolve()
let changingAccount = false

function snapshot() {
  const chats = []
  for (const [item, chat] of sessions) {
    if (!chat.turns.length && !chat.mode) continue
    const turns = chat.turns.map(({message, answer, error, stopped, handoff, photo, hadPhoto}) => ({
      message, answer, stopped, handoff, hadPhoto: !!photo || hadPhoto,
      error: error || (!answer && !stopped ? '回复中断，请重试。' : undefined)
    }))
    chats.push({name: item.name, mode: chat.mode, turns})
  }
  return {current: current.name, chats}
}

function restore(saved) {
  for (const chat of sessions.values()) chat.pending?.abort()
  sessions.clear()
  selected.clear()
  for (const record of Array.isArray(saved?.chats) ? saved.chats : []) {
    if (!record || !Array.isArray(record.turns)) continue
    const item = items.find(entry => entry.name === record.name)
    if (!item) continue
    const turns = record.turns.filter(turn => typeof turn?.message === 'string' &&
      (typeof turn.answer === 'string' || typeof turn.error === 'string' || turn.stopped))
    for (const turn of turns) {
      delete turn.photo
      turn.read = !!turn.answer
      if (turn.hadPhoto && turn.error) turn.error = '请撤回这条消息，重新选择照片后发送。'
      if (typeof turn.handoff?.summary !== 'string' || typeof turn.handoff?.source !== 'string') {
        delete turn.handoff
      }
    }
    const mode = ['listen', 'solve'].includes(record.mode) ? record.mode : undefined
    sessions.set(item, {turns, draft: '', mode})
    selected.set(item.category, item)
  }
  const item = items.find(entry => entry.name === saved?.current) || items.find(entry => entry.name === data.initial)
  input.value = ''
  select(item)
}

function updateStorageLabel() {
  byId('saveStatus').textContent = syncIssue || (saving ? account ? '账号同步已开启' : '本机保存已开启' : '仅当前页面 · 开启保存')
  byId('saveStatus').classList.toggle('warning', !!syncIssue)
}

async function accountRequest(payload) {
  const response = await fetch(new URL('api/account', document.baseURI), {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({data: [payload]})
  })
  if (!response.ok) throw new Error('账号服务暂时不可用。')
  return (await response.json()).data[0]
}

function persist() {
  if (!saving || changingAccount || syncIssue) return
  const data = snapshot()
  if (!account) {
    try {
      localStorage.setItem(localKey, JSON.stringify(data))
      syncIssue = ''
    } catch {
      syncIssue = '本机保存失败，检查浏览器存储'
    }
    updateStorageLabel()
    return
  }
  const owner = account
  syncing = syncing.then(async () => {
    if (account !== owner || !saving || syncIssue) return
    const result = await accountRequest({action: 'save', token: owner.token, revision: owner.revision, data})
    if (account !== owner) return
    if (result.error) {
      syncIssue = result.error
      owner.conflict = result.conflict
      owner.expired = result.expired
    } else owner.revision = result.revision
    updateStorageLabel()
  }).catch(() => {
    if (account !== owner) return
    syncIssue = '同步失败，点击重试'
    updateStorageLabel()
  })
}

function loadLocal() {
  syncIssue = ''
  let stored
  try {
    stored = JSON.parse(localStorage.getItem(localKey))
  } catch {
    syncIssue = '无法读取本机记录'
  }
  saving = Array.isArray(stored?.chats)
  restore(saving ? stored : null)
  updateStorageLabel()
}

window.addEventListener('storage', event => {
  if (account || !saving || (event.key !== localKey && event.key !== null)) return
  if (!event.newValue) {
    saving = false
    syncIssue = ''
  } else syncIssue = '另一个页面已更新记录，点击载入'
  updateStorageLabel()
})

async function loadAccount(token, keepCurrent = false) {
  const result = await accountRequest({action: 'load', token})
  if (result.error) {
    if (result.expired) sessionStorage.removeItem(loginKey)
    throw new Error(result.error)
  }
  account = {token, username: result.username, revision: result.revision}
  sessionStorage.setItem(loginKey, token)
  saving = !!result.data
  syncIssue = ''
  if (result.data || !keepCurrent) restore(result.data)
  updateStorageLabel()
}

async function startChat() {
  byId('storage').onclick = byId('saveStatus').onclick = storagePanel
  if (data.prompts) {
    byId('storage').setAttribute('aria-label', '本机保存')
    byId('storage').lastElementChild.textContent = '本机保存'
    loadLocal()
    return
  }
  try {
    const token = sessionStorage.getItem(loginKey)
    if (token) {
      changingAccount = true
      select(current)
      updateInput()
      await loadAccount(token)
    } else loadLocal()
  } catch (error) {
    loadLocal()
    syncIssue = error.message
    updateStorageLabel()
  } finally {
    changingAccount = false
    updateInput()
  }
}

function storageButton(label, handler) {
  const button = element('button', 'clear', label)
  button.type = 'button'
  button.onclick = async () => {
    if (changingAccount) return
    changingAccount = true
    updateInput()
    const notice = content.querySelector('.storage-error')
    notice.textContent = ''
    try {
      await syncing
      await handler()
    } catch (error) {
      notice.textContent = error.message || '操作未完成，请稍后重试。'
    } finally {
      changingAccount = false
      updateStorageLabel()
      updateInput()
    }
  }
  return button
}

function storagePanel() {
  openPanel(data.prompts ? '本机保存' : '保存与同步')
  const description = account
    ? '已登录 ' + account.username + '。开启同步后，对话和陪伴偏好会保存在这台 MindLab 服务上，其他设备登录同一账号即可继续。'
    : '开启本机保存后，此浏览器会保留对话和陪伴偏好。使用同一浏览器的人可以看到这些记录。'
  content.append(element('p', '', description),
    element('p', 'muted', '消息由 DeepSeek 处理。照片和草稿只在当前页面保留。'),
    element('p', 'storage-error', syncIssue))
  if (saving) {
    const disable = storageButton('关闭保存并删除已保存记录', async () => {
      if (!disable.dataset.confirm) {
        disable.dataset.confirm = 'true'
        disable.textContent = '确认关闭并删除全部已保存记录'
        return
      }
      if (account) {
        const result = await accountRequest({action: 'save', token: account.token, revision: account.revision, data: null})
        if (result.error) throw new Error(result.error)
        account.revision = result.revision
      } else localStorage.removeItem(localKey)
      saving = false
      syncIssue = ''
      panel.close()
    })
    disable.classList.add('danger')
    content.append(disable, element('p', 'muted', '关闭后，当前页面的对话仍可继续。'))
    if (!account && syncIssue) {
      content.append(storageButton('载入本机最新记录', () => {
        loadLocal()
        panel.close()
      }))
    }
  } else {
    content.append(storageButton(account ? '开启账号同步' : '开启本机保存', () => {
      if (account) account.conflict = false
      saving = true
      syncIssue = ''
      panel.close()
      changingAccount = false
      persist()
    }))
  }
  if (data.prompts) return
  if (account) {
    if (syncIssue && !account.expired) {
      content.append(storageButton(account.conflict ? '载入账号最新记录' : '重试同步', async () => {
        if (account.conflict) await loadAccount(account.token)
        else {
          syncIssue = ''
          changingAccount = false
          persist()
        }
        panel.close()
      }))
    }
    content.append(storageButton('退出登录', async () => {
      const result = await accountRequest({action: 'logout', token: account.token})
      if (result.error && !result.expired) throw new Error(result.error)
      sessionStorage.removeItem(loginKey)
      account = null
      syncIssue = ''
      loadLocal()
      panel.close()
    }))
  } else {
    const form = element('form', 'account-form')
    const username = element('input', 'query')
    username.placeholder = '用户名'
    username.autocomplete = 'username'
    const password = element('input', 'query')
    password.placeholder = '密码（至少 8 位）'
    password.type = 'password'
    password.autocomplete = 'current-password'
    for (const field of [username, password]) {
      field.setAttribute('aria-label', field.placeholder)
      field.required = true
    }
    const signIn = action => storageButton(action === 'login' ? '登录' : '注册', async () => {
      if (!form.reportValidity()) return
      const result = await accountRequest({action, username: username.value, password: password.value})
      if (result.error) throw new Error(result.error)
      await loadAccount(result.token, true)
      storagePanel()
    })
    const login = signIn('login')
    form.onsubmit = event => {
      event.preventDefault()
      login.click()
    }
    form.append(username, password, login, signIn('register'))
    content.append(element('h3', '', '跨设备续聊'),
      element('p', 'muted', '登录已有记录的账号会切换到账号对话。请先保存想保留的本机记录。'),
      form)
  }
}


// 流式片段可能只有半个强调标记。只在展示层处理星号，保留原始对话和代码。
function prose(text) {
  return text.replace(/\\\*|\*+/g, (stars, index) => {
    if (stars === '\\*') return '*'
    const before = text.slice(0, index).trimEnd().slice(-1)
    const after = text.slice(index + stars.length).trimStart().slice(0, 1)
    if (stars === '*' && /[\da-zA-Z)]/.test(before) && /[\da-zA-Z(]/.test(after)) return '*'
    return ''
  })
}

// 模型回复和历史记录都按纯文本处理，只创建明确允许的 DOM 元素。
function inlineText(parent, text) {
  const tokens = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(\*{1,3}|__|~~|_)(?!\s)([^\n]+?)(?<!\s)\3/g
  let end = 0
  for (const match of text.matchAll(tokens)) {
    const [full, code, label, url, marker, value] = match
    if (marker === '_' && /\w/.test(text[match.index - 1])) continue
    if (marker?.startsWith('*') && text[match.index - 1] === '\\') continue
    if (marker === '*' && /[\da-zA-Z)]/.test(text[match.index - 1] || '') &&
        /[\da-zA-Z(]/.test(value[0])) continue
    parent.append(prose(text.slice(end, match.index)))
    if (code) parent.append(element('code', '', code))
    else if (url) parent.append(link(label, url))
    else {
      const tag = marker === '~~' ? 's' : marker.length >= 2 ? 'strong' : 'em'
      parent.append(element(tag, '', prose(value)))
    }
    end = match.index + full.length
  }
  parent.append(prose(text.slice(end)))
}

function tableCells(line) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
}

function tableRow(table, line, tag) {
  const row = element('tr', '')
  for (const text of tableCells(line)) {
    const cell = element(tag, '')
    inlineText(cell, text)
    row.append(cell)
  }
  table.append(row)
}

function formatAnswer(bubble, text) {
  const content = document.createDocumentFragment()
  let list = null
  let code = null
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const fence = line.match(/^\s*```(?:[\w.+-]+)?\s*$/)
    if (fence) {
      if (code) code = null
      else {
        code = element('pre', '')
        content.append(code)
      }
      list = null
      continue
    }
    if (code) {
      if (code.textContent) code.append('\n')
      code.append(line)
      continue
    }
    if (line.includes('|') && lines[index + 1]?.includes('|') &&
        tableCells(lines[index + 1]).every(cell => /^:?-{3,}:?$/.test(cell))) {
      const table = element('table', '')
      tableRow(table, line, 'th')
      index++
      while (lines[index + 1]?.includes('|')) tableRow(table, lines[++index], 'td')
      const wrapper = element('div', 'table-scroll')
      wrapper.append(table)
      content.append(wrapper)
      list = null
      continue
    }
    const bullet = line.match(/^\s*(?:([-+*])|(\d+)[.)])\s+(.+)/)
    if (bullet) {
      const tag = bullet[2] ? 'ol' : 'ul'
      if (list?.localName !== tag) {
        list = element(tag, '')
        if (tag === 'ol') list.start = Number(bullet[2])
        content.append(list)
      }
      const item = element('li', '')
      inlineText(item, bullet[3])
      list.append(item)
      continue
    }
    list = null
    if (!line.trim() || /^\s*(?:-{3,}|\*+|_{3,})\s*$/.test(line)) continue
    const title = line.match(/^\s*#{1,6}\s+(.+)/)
    const quote = line.match(/^\s*>\s?(.*)/)
    const row = element(title ? 'strong' : quote ? 'blockquote' : 'p', '')
    inlineText(row, title?.[1] || quote?.[1] || line)
    content.append(row)
  }
  bubble.replaceChildren(content)
}

const perspectives = [
  {name: '舔狗', title: '练习怎么开口', prompt: '陪我练习一下怎么开口，先给我一句可以直接说的话。'},
  {name: '芒格', title: '换个角度看问题', prompt: '帮我换个角度看看这件事，还有哪些因素值得考虑？'}
]

function messageForModel(turn) {
  if (turn.photo || turn.hadPhoto) return turn.message || '我分享了一张照片。'
  if (!turn.handoff) return turn.message
  return '我确认可以带过来的背景：\n' + turn.handoff.summary + '\n\n我现在想聊：\n' + turn.message
}

function addHandoffButton() {
  const button = element('button', 'handoff-button', '换个角度聊')
  button.onclick = () => openHandoff(current, sessions.get(current))
  messages.lastElementChild.querySelector('.body').append(button)
}

function showHandoff(row, handoff) {
  const note = element('details', 'handoff-note')
  note.append(element('summary', '', '来自' + handoff.source + '的背景'),
              element('div', '', handoff.summary))
  row.append(note)
}

async function summarize(source, turns, signal) {
  const recent = turns.slice(-6)
  const last = recent.pop()
  const history = recent.map(turn => [messageForModel(turn), turn.answer])
  const message = '请用我的口吻，简短整理这段对话中的事情、感受和接下来想做什么。' +
    '只写两三句背景，不要建议、标题或猜测。\n\n我的话：' + messageForModel(last) +
    '\n对方的回应：' + last.answer
  const response = await requestStream({name: source.name, history, message, mode: 'summary'}, signal)
  let summary = ''
  for await (const event of readEvents(response)) {
    if (event.error) throw new Error()
    if (event.done && summary.trim()) return summary.trim()
    summary += event.text || ''
  }
  throw new Error()
}

function openHandoff(source, chat) {
  const turns = chat.turns.filter(turn => turn.answer && !turn.error)
  if (!turns.length || chat.pending) return
  openPanel('换个角度聊')
  const choices = element('div', 'perspectives')
  const options = perspectives.filter(choice => choice.name !== source.name)
  const field = element('textarea', 'handoff-summary')
  field.rows = 5
  field.id = 'handoff-summary'
  field.placeholder = '写下你愿意带过去的背景'
  const label = element('label', '', '带过去的背景')
  label.htmlFor = field.id
  const status = element('p', 'handoff-status')
  status.setAttribute('role', 'status')
  const goal = element('textarea', 'handoff-goal')
  goal.rows = 2
  goal.id = 'handoff-goal'
  const goalLabel = element('label', '', '接下来想聊什么')
  goalLabel.htmlFor = goal.id
  const confirm = element('button', 'clear handoff-confirm')
  const controller = new AbortController()
  let target
  let edited = false
  let loading = true

  function updateConfirm() {
    const destination = sessions.get(target)
    const busy = destination?.pending || destination?.turns.at(-1)?.error
    confirm.disabled = loading || !!busy || !field.value.trim() || !goal.value.trim() || changingAccount
    confirm.textContent = busy ? '请先处理' + target.label + '的上一条消息' : '确认并发给' + target.label
  }

  function choose(item, prompt) {
    if (target === item) return
    target = item
    goal.value = prompt
    for (const button of choices.children) {
      button.setAttribute('aria-pressed', String(button.dataset.name === item.name))
    }
    updateConfirm()
  }

  for (const option of options) {
    const item = items.find(entry => entry.name === option.name)
    const button = element('button', 'perspective')
    button.dataset.name = item.name
    const description = element('span', '')
    description.append(element('strong', '', option.title), element('span', 'muted', item.label))
    button.append(portrait(item), description)
    button.onclick = () => choose(item, option.prompt)
    choices.append(button)
  }
  const others = element('select', 'handoff-others')
  others.setAttribute('aria-label', '选择其他角色')
  const placeholder = element('option', '', '其他角色')
  placeholder.disabled = true
  others.append(placeholder)
  for (const item of items) {
    if (item === source || options.some(choice => choice.name === item.name)) continue
    const option = element('option', '', item.label)
    option.value = item.name
    others.append(option)
  }
  others.onchange = () => {
    const item = items.find(entry => entry.name === others.value)
    if (item) choose(item, '我想听听你对这件事的看法。')
  }
  choices.addEventListener('click', () => { others.selectedIndex = 0 })
  field.oninput = () => {
    edited = true
    loading = false
    controller.abort()
    status.textContent = '只会带过去你保留的文字。'
    updateConfirm()
  }
  goal.oninput = updateConfirm
  confirm.onclick = () => {
    updateConfirm()
    if (confirm.disabled || current !== source || sessions.get(source) !== chat) return
    controller.abort()
    const handoff = {source: source.label, summary: field.value.trim()}
    const turn = {message: goal.value.trim(), handoff}
    panel.close()
    select(target)
    beginTurn(target, turn)
  }

  content.append(choices, others, label, field, status, goalLabel, goal, confirm)
  choices.firstElementChild.click()
  field.placeholder = '正在整理背景，也可以直接输入…'
  status.textContent = '正在整理最近的对话。你可以随时编辑或删掉细节。'
  updateConfirm()
  panel.addEventListener('close', () => controller.abort(), {once: true})
  summarize(source, turns, controller.signal).then(summary => {
    if (edited || controller.signal.aborted) return
    loading = false
    field.value = summary
    status.textContent = '请核对摘要。只有这里保留的文字会带过去。'
    updateConfirm()
  }).catch(() => {
    if (controller.signal.aborted) return
    loading = false
    field.value = turns.at(-1).message
    status.textContent = '暂时无法整理摘要，已填入你最后说的话。可以手动修改。'
    updateConfirm()
  })
}

function startIntro() {
  const intro = byId('intro')
  const workspace = byId('workspace')
  const choices = byId('scenarios')
  const example = byId('example')
  const enter = byId('enter')
  const home = byId('home')
  const actions = root.querySelector('.actions')
  const scenes = [
    ['想倾诉', '倾听', '今天有点累，什么都不想做。', '那就先歇会儿。今天最累的那一刻，发生了什么？'],
    ['想笑一下', '户晨风', '为了省五块运费，我多买了二十块的东西。', '你花十五块买了两个字，包邮。'],
    ['换个角度', '芒格', '我想换工作，又怕选错。', '先倒过来想。什么样的工作，你去了肯定会后悔？']
  ]
  let chosen = null
  byId('hero').src = images.hero

  function showExample(scene) {
    const [title, name, question, answer] = scene
    const item = items.find(entry => entry.name === name)
    for (const button of choices.children) {
      button.setAttribute('aria-pressed', String(button.textContent === title))
    }
    const response = element('div', 'example-reply')
    response.append(portrait(item), element('span', '', answer))
    example.replaceChildren(element('div', 'example-question', question), response)
    if (!reduced.matches) {
      example.animate([{opacity: 0, transform: 'translateY(7px)'}, {opacity: 1, transform: 'none'}],
                      {duration: 310, easing: 'ease-out'})
    }
  }
  for (const scene of scenes) {
    const button = element('button', 'scene-choice', scene[0])
    button.onclick = () => {
      chosen = items.find(item => item.name === scene[1])
      showExample(scene)
    }
    choices.append(button)
  }
  showExample(scenes[0])

  function updatePage() {
    const landing = location.hash !== '#chat'
    root.classList.toggle('intro-active', landing)
    workspace.inert = actions.inert = landing
    intro.inert = !landing
    home.disabled = landing
    if (!landing) {
      measureWheel()
      placeGlass()
      if (nearBottom()) scrollToLatest()
    }
  }
  enter.onclick = () => {
    if (chosen && chosen !== current) select(chosen)
    history.pushState(null, '', '#chat')
    updatePage()
    byId('detail').focus({preventScroll: true})
  }
  home.onclick = () => {
    history.pushState(null, '', location.pathname + location.search)
    updatePage()
    enter.focus({preventScroll: true})
  }
  window.addEventListener('popstate', updatePage)
  updatePage()
}

function showPhoto(url) {
  const photo = element('img', 'chat-photo')
  photo.src = url
  photo.alt = '已发送的照片'
  const button = element('button', 'photo-preview')
  button.type = 'button'
  button.setAttribute('aria-label', '查看大图')
  button.append(photo)
  button.onclick = () => {
    openPanel('照片')
    const image = element('img', 'full-photo')
    image.src = url
    image.alt = '照片预览'
    content.append(image)
  }
  return button
}

function updateAttachment(chat) {
  if (attachment.photo === chat?.photo && attachment.notice === chat?.photoNotice) return
  attachment.photo = chat?.photo
  attachment.notice = chat?.photoNotice
  attachment.replaceChildren()
  attachment.hidden = !chat?.photo && !chat?.photoNotice
  if (attachment.hidden) return
  if (chat.photo) attachment.append(showPhoto(chat.photo))
  const text = chat.photoNotice || data.photoNotice
  attachment.append(element('span', '', text))
  const remove = element('button', 'remove-photo', '×')
  remove.type = 'button'
  remove.setAttribute('aria-label', '移除照片')
  remove.onclick = () => {
    chat.photo = chat.photoNotice = null
    chat.loadingPhoto = false
    updateInput()
  }
  attachment.append(remove)
}

async function attachPhoto(file) {
  if (!file || upload.disabled) return
  const item = current
  const chat = session(item)
  const selection = Symbol()
  chat.photoSelection = selection
  chat.photo = null
  chat.loadingPhoto = true
  chat.photoNotice = '正在准备照片…'
  updateInput()
  try {
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
      throw new Error('请选择 JPG、PNG、WebP 或 GIF 图片。')
    }
    if (file.size > 15 * 1024 * 1024) throw new Error('请选一张小于 15 MB 的照片。')
    const bitmap = await createImageBitmap(file)
    const factor = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * factor))
    canvas.height = Math.max(1, Math.round(bitmap.height * factor))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const photo = canvas.toDataURL('image/jpeg', .86)
    if (chat.photoSelection === selection && chat.loadingPhoto) {
      chat.photo = photo
      chat.photoNotice = ''
    }
  } catch (error) {
    if (chat.photoSelection === selection && chat.loadingPhoto) chat.photoNotice = error.message || '照片无法读取，请重新选择。'
  } finally {
    if (chat.photoSelection === selection) {
      chat.loadingPhoto = false
      if (item === current && sessions.get(item) === chat) updateInput()
    }
  }
}

function startPhotos() {
  const fileInput = byId('file')
  const composer = byId('composer')
  upload.onclick = () => fileInput.click()
  fileInput.onchange = () => {
    attachPhoto(fileInput.files[0])
    fileInput.value = ''
  }
  input.addEventListener('paste', event => {
    const file = [...event.clipboardData.files].find(file => file.type.startsWith('image/'))
    if (file) {
      event.preventDefault()
      attachPhoto(file)
    }
  })
  composer.ondragover = event => {
    if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault()
      composer.classList.add('drop-active')
    }
  }
  composer.ondragleave = () => composer.classList.remove('drop-active')
  composer.ondrop = event => {
    event.preventDefault()
    composer.classList.remove('drop-active')
    attachPhoto(event.dataTransfer.files[0])
  }
}

// Pages 版使用访客自己的密钥。密钥只供本页请求使用。
let visitorKey = ''

function configureDeepSeek() {
  if (!data.prompts) return
  const button = element('button', 'api-settings', '接入 DeepSeek')
  button.setAttribute('aria-label', '配置 DeepSeek API')
  root.querySelector('.actions').prepend(button)
  button.onclick = () => {
    openPanel('DeepSeek API')
    const field = element('input', 'query')
    field.type = 'password'
    field.autocomplete = 'off'
    field.spellcheck = false
    field.placeholder = '粘贴你的 API 密钥'
    field.setAttribute('aria-label', field.placeholder)
    const apply = element('button', 'clear', '使用此密钥')
    apply.disabled = true
    field.oninput = () => { apply.disabled = !field.value.trim() }
    apply.onclick = () => {
      visitorKey = field.value.trim()
      field.value = ''
      button.textContent = 'API 设置'
      panel.close()
      input.focus()
    }
    field.onkeydown = event => {
      if (event.key === 'Enter' && !apply.disabled) apply.click()
    }
    content.append(element('p', '', '聊天和照片由浏览器直接发送给 DeepSeek，费用计入你自己的账号。密钥仅在本页使用，刷新后需要重新输入。'),
      link('获取 API 密钥 ↗', 'https://platform.deepseek.com/api_keys'), field, apply)
    if (visitorKey) {
      const clear = element('button', 'clear danger', '移除密钥')
      clear.onclick = () => {
        visitorKey = ''
        button.textContent = '接入 DeepSeek'
        panel.close()
      }
      content.append(clear)
    }
    field.focus()
  }
}

async function directStream({name, history, message, mode, image}, signal) {
  const prompt = data.prompts[mode === 'summary' ? 'summary' : name]
  const system = name === '倾听' && ['listen', 'solve'].includes(mode) ? data.prompts[mode] : prompt
  const messages = [{role: 'system', content: system + (image ? data.prompts.photo : '')}]
  for (const [user, assistant] of history) {
    messages.push({role: 'user', content: user}, {role: 'assistant', content: assistant})
  }
  messages.push({role: 'user', content: image ? [
    {type: 'image_url', image_url: {url: image}}, {type: 'text', text: message}
  ] : message})
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST', signal, redirect: 'error', credentials: 'omit',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + visitorKey},
    body: JSON.stringify({model: 'deepseek-flash', messages, stream: true, thinking: {type: 'disabled'}})
  })
  if (!response.ok) {
    const errors = {401: '密钥无效，请在「API 设置」中更换后重试。', 402: 'DeepSeek 余额不足。', 429: '请求过于频繁，请稍后重试。'}
    throw new Error(errors[response.status] || 'DeepSeek 请求失败（HTTP ' + response.status + '）。')
  }
  return response
}

const root = document.querySelector('#lab')
if (!root || root.dataset.ready) return
root.dataset.ready = 'true'
const byId = id => root.querySelector('#' + id)
const {items, images, categories} = data
const sessions = new Map()
const selected = new Map()
const wheel = byId('portraits')
const hint = byId('hint')
const panel = byId('panel')
const content = byId('content')
const input = byId('input')
const attachment = byId('attachment')
const upload = byId('upload')
const messages = byId('messages')
const send = byId('send')
const detail = byId('detail')
let current = items.find(item => item.name === data.initial)
let group = []
let drag = null

function element(tag, cls, text) {
  const node = document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  return node
}

function portrait(item) {
  const node = element('span', 'photo ' + (item.framing || ''))
  node.style.backgroundImage = 'url(' + images[item.atlas || item.name] + ')'
  if (item.art !== undefined) {
    node.style.backgroundSize = '600% 600%'
    node.style.backgroundPosition = (item.art % 6) * 20 + '% ' + Math.floor(item.art / 6) * 20 + '%'
  }
  return node
}

function link(label, url) {
  const node = element('a', '', label)
  node.href = url
  node.target = '_blank'
  node.rel = 'noopener noreferrer'
  return node
}

function openPanel(title) {
  byId('title').textContent = title
  content.replaceChildren()
  panel.showModal()
}

function showDetail(item) {
  openPanel(item.label)
  content.append(portrait(item), element('h3', '', item.area))
  if (item.name !== item.label) content.append(element('p', 'muted', '原技能名 · ' + item.name))
  if (item.bio) content.append(element('p', '', item.bio))
  content.append(element('p', '', item.method))
  if (item.name === '老板') content.append(element('p', '', '根据目录简介改编，源仓库暂时无法访问。'))
  if (item.source) content.append(link('查看技能来源 ↗', item.source))
  if (item.photo) {
    const credits = element('p', 'credits')
    credits.append(link('肖像来源 ↗', item.photo), ' · ')
    credits.append(item.license ? link(item.credit, item.license) : item.credit)
    content.append(credits)
  }
}

byId('close').onclick = () => panel.close()
panel.onclick = event => {
  if (event.target === panel) panel.close()
}
byId('about').onclick = () => {
  openPanel('关于 MindLab')
  content.append(
    element('p', '', '人物与角色均为 AI 模拟，回复不代表本人观点。人物框架参考 alchaincyf 的开源技能。'),
    element('p', '', '技能经过对话式改编，可以分析你提供的文字、模拟交流和起草内容。请先隐去私人信息。'),
    element('p', '', data.prompts
      ? '对话由你自己的 DeepSeek API 处理。可开启本机保存，在「最近对话」删除单条对话。'
      : '对话由 DeepSeek 处理。默认只保留当前页面的记录。可在「保存与同步」开启本机保存或账号同步，在「最近对话」删除单条对话。'),
    link('Awesome Persona Skills ↗', 'https://github.com/tmstack/awesome-persona-skills'))
}
detail.onclick = () => root.classList.contains('compact') ? togglePicker(true) : showDetail(current)

function listItems(list) {
  const results = element('div', 'results')
  for (const item of list) {
    const button = element('button', 'result')
    button.append(portrait(item), element('strong', '', item.label), element('span', 'muted', item.category))
    button.onclick = () => {
      panel.close()
      select(item)
    }
    results.append(button)
  }
  if (!list.length) results.append(element('p', '', '没有匹配的技能'))
  return results
}

byId('search').onclick = () => {
  openPanel('搜索技能')
  const field = element('input', 'query')
  field.placeholder = '输入名称、分类或关键词'
  field.setAttribute('aria-label', field.placeholder)
  const results = element('div', '')
  content.append(field, results)
  field.oninput = () => {
    const term = field.value.trim().toLowerCase()
    results.replaceChildren(listItems(items.filter(item =>
      [item.name, item.label, item.english, item.category, item.method, item.area].join(' ').toLowerCase().includes(term))))
  }
  field.oninput()
  field.focus()
}

byId('recent').onclick = () => {
  openPanel('最近对话')
  const recent = [...sessions.keys()].reverse().filter(item => sessions.get(item).turns.length)
  if (!recent.length) content.append(element('p', '', '发送第一条消息后，对话会出现在这里。'))
  for (const item of recent) {
    const row = element('div', 'recent-row')
    const open = element('button', 'result')
    const description = element('span', 'summary')
    const last = sessions.get(item).turns.at(-1)
    const preview = element('span', 'muted')
    if (last.answer) inlineText(preview, last.answer)
    else preview.textContent = last.message
    description.append(element('strong', '', item.label), preview)
    open.append(portrait(item), description)
    open.onclick = () => {
      panel.close()
      select(item)
    }
    const remove = element('button', 'remove', '删除')
    remove.onclick = () => confirmClear(item, false)
    row.append(open, remove)
    content.append(row)
  }
}

function showHint(item, button) {
  if (drag || frame) return
  hint.replaceChildren(element('strong', '', item.label + ' · ' + item.area), element('p', '', item.method))
  hint.hidden = false
  const rect = button.getBoundingClientRect()
  const bounds = hint.parentElement.getBoundingClientRect()
  const center = rect.left + rect.width / 2
  const edge = hint.offsetWidth / 2 + 10
  hint.style.left = Math.max(edge, Math.min(innerWidth - edge, center)) - bounds.left + 'px'
  hint.style.top = rect.bottom - bounds.top + 5 + 'px'
}

const nav = byId('categories')
const glass = element('span', 'glass')
glass.setAttribute('aria-hidden', 'true')
nav.append(glass)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
let position = 0
let target = 0
let frame = 0
let radius = 0
let stepSize = 0
let sizes = []
let centers = []
let faces = []

function placeGlass() {
  const active = nav.querySelector('[aria-pressed=true]')
  if (!active) return
  glass.style.width = active.offsetWidth + 'px'
  glass.style.height = active.offsetHeight + 'px'
  glass.style.transform = 'translate(' + active.offsetLeft + 'px,' + active.offsetTop + 'px)'
}

function measureWheel() {
  radius = Math.min(innerWidth < 540 ? 2 : innerWidth < 840 ? 3 : 4, Math.floor(group.length / 2))
  const diameter = wheel.clientHeight - 32
  const gap = Math.min(group.length === 5 ? 44 : 23, wheel.clientWidth * (group.length === 5 ? .045 : .022))
  const ratios = [1, .83, .69, .57, .48, .4]
  if (innerWidth < 540) ratios.splice(1, 2, .76, .6)
  const width = 1 + 2 * ratios.slice(1, radius + 1).reduce((a, b) => a + b, 0)
  const base = Math.min(diameter, (wheel.clientWidth - 2 * radius * gap - 10) / width)
  sizes = ratios.map(ratio => ratio * base)
  centers = [0]
  for (let i = 1; i <= radius + 1; i++) {
    centers.push(centers[i - 1] + (sizes[i - 1] + sizes[i]) / 2 + gap)
  }
  stepSize = centers[1]
  paintWheel()
}

function distance(index, origin) {
  const count = group.length
  return ((index - origin + count / 2) % count + count) % count - count / 2
}

function paintWheel() {
  const nearest = Math.round(position)
  for (const [index, button] of faces.entries()) {
    const offset = distance(index, position)
    const d = Math.abs(offset)
    const visible = d < radius + .95 && d < group.length / 2
    button.hidden = !visible
    if (!visible) continue
    const slot = Math.floor(d)
    const fraction = d - slot
    const size = sizes[slot] + (sizes[slot + 1] - sizes[slot]) * fraction
    const x = centers[slot] + (centers[slot + 1] - centers[slot]) * fraction
    const emphasis = Math.max(0, 1 - d)
    const fade = Math.min(1, (radius + .95 - d) * 1.35, (group.length / 2 - d) * 2)
    button.style.transform = 'translate3d(' + Math.sign(offset) * x + 'px,0,0)'
    button.style.opacity = fade
    button.style.setProperty('--size', size + 'px')
    button.style.setProperty('--focus', emphasis)
    button.style.zIndex = Math.round(10 - d)
    button.style.pointerEvents = fade < .3 ? 'none' : ''
    button.tabIndex = Math.abs(distance(index, nearest)) <= radius && fade > .3 ? 0 : -1
    button.setAttribute('aria-pressed', String(distance(index, nearest) === 0))
  }
}

function drawWheel() {
  const previous = faces.length > 0
  if (previous && !reduced.matches) {
    const outgoing = element('div', 'outgoing')
    outgoing.append(...faces)
    wheel.append(outgoing)
    outgoing.inert = true
    outgoing.setAttribute('aria-hidden', 'true')
    outgoing.animate([{opacity: 1}, {opacity: 0, transform: 'scale(.94)'}],
                     {duration: 170, easing: 'ease-out'}).onfinish = () => outgoing.remove()
  } else wheel.replaceChildren()
  faces = group.map((item, index) => {
    const button = element('button', 'face')
    button.setAttribute('aria-label', item.label)
    const label = item.name === 'Ilya Sutskever' ? 'Ilya' : item.label
    button.append(portrait(item), element('span', 'label', label))
    button.onmouseenter = () => showHint(item, button)
    button.onmouseleave = button.onblur = () => { hint.hidden = true }
    button.onfocus = () => {
      if (button.matches(':focus-visible')) showHint(item, button)
    }
    button.onclick = event => {
      if (item === current && !frame) showDetail(item)
      else glide(position + distance(index, position), !event.detail)
    }
    return button
  })
  wheel.append(...faces)
  measureWheel()
  if (previous && !reduced.matches) {
    for (const face of faces) {
      face.animate([{filter: 'blur(5px)', scale: '.85', opacity: 0},
                    {filter: 'none', scale: '1', opacity: face.style.opacity}],
                   {duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)'})
    }
  }
}

function stopMotion() {
  cancelAnimationFrame(frame)
  frame = 0
  hint.hidden = true
}

function glide(destination, focus = false) {
  stopMotion()
  target = Math.round(destination)
  const start = position
  const delta = target - start
  const duration = reduced.matches || !delta ? 0 : Math.min(530, 200 + Math.abs(delta) * 85)
  const began = performance.now()
  function advance(now) {
    const t = duration ? Math.min(1, (now - began) / duration) : 1
    position = start + delta * (1 - (1 - t) ** 3)
    paintWheel()
    if (t < 1) {
      frame = requestAnimationFrame(advance)
      return
    }
    frame = 0
    position = target = (target % group.length + group.length) % group.length
    const item = group[position]
    if (current !== item) select(item)
    if (focus) faces[position].focus({preventScroll: true})
  }
  if (duration) frame = requestAnimationFrame(advance)
  else advance(began)
}

function shift(step, focus = false) {
  glide((frame ? target : Math.round(position)) + step, focus)
}

byId('prev').onclick = () => shift(-1)
byId('next').onclick = () => shift(1)
wheel.onkeydown = event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  shift(event.key === 'ArrowLeft' ? -1 : 1, true)
}
wheel.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0) return
  const interrupted = Boolean(frame)
  stopMotion()
  drag = {id: event.pointerId, x: event.clientX, start: position, lastX: event.clientX,
          time: event.timeStamp, velocity: 0, moved: false}
  if (interrupted) {
    wheel.setPointerCapture(event.pointerId)
    drag.moved = true
  }
}
window.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.id || !event.buttons) return
  const delta = drag.x - event.clientX
  if (!drag.moved && Math.abs(delta) < 4) return
  if (!wheel.hasPointerCapture(event.pointerId)) {
    wheel.setPointerCapture(event.pointerId)
  }
  if (!drag.moved) {
    drag.moved = true
    wheel.classList.add('dragging')
  }
  const elapsed = Math.max(1, event.timeStamp - drag.time)
  const speed = (drag.lastX - event.clientX) / elapsed
  drag.velocity = elapsed > 90 ? speed : drag.velocity * .42 + speed * .58
  drag.lastX = event.clientX
  drag.time = event.timeStamp
  position = drag.start + delta / stepSize
  paintWheel()
})
function endDrag(event) {
  if (!drag || event.pointerId !== drag.id) return
  const {moved, velocity, time} = drag
  drag = null
  wheel.classList.remove('dragging')
  if (!moved) {
    if (position !== Math.round(position)) glide(position)
    return
  }
  const flick = event.type === 'pointerup' && event.timeStamp - time < 90 && !reduced.matches
  const momentum = flick ? Math.max(-1.35, Math.min(1.35, velocity * 95 / stepSize)) : 0
  glide(position + momentum)
}
window.addEventListener('pointerup', endDrag)
window.addEventListener('pointercancel', endDrag)
window.addEventListener('blur', () => {
  if (drag) endDrag({pointerId: drag.id, type: 'pointercancel'})
})
window.addEventListener('resize', () => {
  placeGlass()
  measureWheel()
})

function session(item) {
  if (!sessions.has(item)) sessions.set(item, {turns: [], draft: ''})
  return sessions.get(item)
}

function beginTurn(item, turn) {
  const chat = session(item)
  sessions.delete(item)
  sessions.set(item, chat)
  chat.turns.push(turn)
  deliver(item, chat, turn)
  input.focus()
}

function togglePicker(expanded) {
  root.classList.toggle('compact', !expanded)
  root.querySelector('.picker').inert = !expanded
  byId('expand').setAttribute('aria-expanded', String(expanded))
  byId('expand').textContent = expanded ? '收起' : '切换角色'
  detail.setAttribute('aria-label', expanded ? '查看当前技能详情' : '切换角色')
  hint.hidden = true
  if (expanded) {
    placeGlass()
    measureWheel()
  }
}
byId('expand').onclick = () => togglePicker(root.classList.contains('compact'))

function select(item) {
  stopMotion()
  drag = null
  wheel.classList.remove('dragging')
  const changed = item.category !== group[0]?.category
  if (sessions.has(current)) sessions.get(current).draft = input.value
  current = item
  selected.set(item.category, item)
  if (changed) group = items.filter(entry => entry.category === item.category)
  position = target = group.indexOf(current)
  for (const button of nav.querySelectorAll('button')) {
    const active = button.dataset.category === item.category
    button.setAttribute('aria-pressed', String(active))
  }
  placeGlass()
  if (changed) drawWheel()
  else paintWheel()
  detail.replaceChildren(portrait(item), element('strong', '', item.label))
  if (item.area !== item.category) detail.append(element('span', 'muted', item.area))
  input.value = sessions.get(item)?.draft || ''
  input.placeholder = item.name === '倾听' ? '想说点什么？' : '给' + item.label + '发消息…'
  togglePicker(!sessions.get(item)?.turns.length)
  render()
}

for (const category of categories) {
  const button = element('button', '', category.replace('与学术', '').replace('与哲学', ''))
  button.dataset.category = category
  button.onclick = () => select(selected.get(category) || items.find(item => item.category === category))
  nav.append(button)
}
document.fonts.ready.then(placeGlass)

function updateInput() {
  input.style.height = 'auto'
  input.style.height = Math.min(input.scrollHeight, 155) + 'px'
  const chat = sessions.get(current)
  upload.disabled = !!chat?.loadingPhoto || !!chat?.pending || changingAccount
  updateAttachment(chat)
  send.hidden = !!chat?.pending
  byId('stop').hidden = !chat?.pending
  send.disabled = changingAccount || (!input.value.trim() && !chat?.photo) ||
    !!chat?.loadingPhoto || !!chat?.pending || !!chat?.turns.at(-1)?.error
}
input.oninput = updateInput
input.onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && !event.shiftKey) {
    event.preventDefault()
    if (!send.disabled) byId('composer').requestSubmit()
  }
}

function reply(text) {
  const row = element('div', 'reply')
  const body = element('div', 'body')
  body.append(element('div', 'bubble', text))
  row.append(portrait(current), body)
  messages.append(row)
  return body
}

function typingIndicator() {
  const body = reply('')
  const dots = element('span', 'dots')
  dots.setAttribute('role', 'status')
  dots.setAttribute('aria-label', current.label + '正在输入')
  for (let i = 0; i < 3; i++) dots.append(element('i', ''))
  body.firstElementChild.append(dots)
}

const modes = {
  listen: ['先听我说', '我想先说说，暂时不用给建议。'],
  solve: ['陪我想办法', '有件事想和你一起想想。']
}
const modeButton = byId('mode')
function chooseMode(mode, prompt = false) {
  session(current).mode = mode
  if (prompt && (!input.value.trim() || Object.values(modes).some(option => option[1] === input.value))) {
    input.value = modes[mode][1]
  }
  render()
  persist()
  input.focus()
}

modeButton.onclick = () => {
  openPanel('你希望我怎么回应？')
  for (const [mode, [label, text]] of Object.entries(modes)) {
    const choice = element('button', 'clear', label)
    choice.onclick = () => {
      panel.close()
      chooseMode(mode)
    }
    content.append(choice, element('p', 'muted', text))
  }
}

const latest = byId('latest')
function nearBottom() {
  return messages.scrollHeight - messages.scrollTop - messages.clientHeight < 48
}
function scrollToLatest() {
  messages.scrollTop = messages.scrollHeight
  latest.hidden = true
}
latest.onclick = scrollToLatest
messages.onscroll = () => { latest.hidden = nearBottom() }

function render() {
  const chat = sessions.get(current)
  messages.replaceChildren()
  byId('reset').disabled = !chat?.turns.length
  modeButton.hidden = current.name !== '倾听' || !chat?.turns.length
  modeButton.textContent = modes[chat?.mode]?.[0] || '陪伴偏好'
  if (!chat?.turns.length) {
    const welcome = reply(current.greeting || current.bio || current.method)
    if (current.name === '倾听') {
      const options = element('div', 'options')
      for (const [mode, [label]] of Object.entries(modes)) {
        const choice = element('button', 'sample', label)
        choice.setAttribute('aria-pressed', String(chat?.mode === mode))
        choice.onclick = () => chooseMode(mode, true)
        options.append(choice)
      }
      welcome.append(options)
    } else {
      const sample = element('button', 'sample', current.sample)
      sample.onclick = () => {
        input.value = current.sample
        updateInput()
        input.focus()
      }
      welcome.append(sample)
    }
  }
  for (const turn of chat?.turns || []) {
    const row = element('div', 'mine')
    if (turn.handoff) showHandoff(row, turn.handoff)
    if (turn.photo) row.append(showPhoto(turn.photo))
    else if (turn.hadPhoto) row.append(element('small', '', '照片仅在发送时的页面可见'))
    if (turn.message) row.append(element('div', 'bubble', turn.message))
    row.append(element('small', '', turn.error ? '发送失败' : turn.read ? '已读' : turn.stopped ? '已停止' : '发送中'))
    messages.append(row)
    if (turn.answer) formatAnswer(reply('').firstElementChild, turn.answer)
    if (turn.stopped) {
      messages.append(element('small', 'stopped', '已停止生成'))
    } else if (turn.error) {
      const error = reply(turn.error)
      const retry = element('button', 'sample', '重试')
      retry.onclick = () => deliver(current, chat, turn)
      const discard = element('button', 'sample', '撤回')
      discard.onclick = () => {
        chat.turns.pop()
        if (!input.value) input.value = turn.message
        if (turn.photo && !chat.photo) chat.photo = turn.photo
        render()
        persist()
      }
      error.append(retry, discard)
    } else if (!turn.answer) typingIndicator()
  }
  const last = chat?.turns.at(-1)
  if (last?.answer && !last.error && !last.stopped && !chat.pending) addHandoffButton()
  updateInput()
  scrollToLatest()
}

function refreshMessages() {
  const follow = nearBottom()
  const top = messages.scrollTop
  render()
  if (!follow) {
    messages.scrollTop = top
    latest.hidden = nearBottom()
  }
}

function confirmClear(item, reset) {
  openPanel(reset ? '新对话' : '删除对话')
  content.append(element('p', '', '清空与' + item.label + '的对话' + (saving ? '及已保存的记录' : '') + '？'))
  const clear = element('button', 'clear danger', reset ? '清空并开始新对话' : '确认删除')
  clear.onclick = () => {
    sessions.get(item)?.pending?.abort()
    sessions.delete(item)
    panel.close()
    if (current === item) {
      input.value = ''
      togglePicker(true)
      render()
      input.focus()
    }
    persist()
  }
  content.append(clear)
}
byId('reset').onclick = () => confirmClear(current, true)

function showReply(item, chat, turn, text) {
  turn.answer = text
  if (current !== item || sessions.get(item) !== chat) return
  const follow = nearBottom()
  const bubble = messages.lastElementChild.querySelector('.bubble')
  if (bubble.querySelector('.dots')) bubble.classList.add('arriving')
  formatAnswer(bubble, text)
  if (follow) scrollToLatest()
  else latest.hidden = false
}

async function requestStream(payload, signal) {
  if (data.prompts) return directStream(payload, signal)
  const response = await fetch(new URL('mindlab/stream', document.baseURI), {
    signal, method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload)
  })
  if (!response.ok) throw new Error()
  return response
}

async function* readEvents(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const {value, done} = await reader.read()
      if (done) break
      buffer += decoder.decode(value, {stream: true})
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        if (!data.prompts) {
          yield JSON.parse(line)
        } else if (line.startsWith('data:')) {
          const chunk = line.slice(5).trim()
          if (chunk === '[DONE]') {
            yield {done: true}
            return
          }
          const text = JSON.parse(chunk).choices?.[0]?.delta?.content
          if (text) yield {text}
        }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

// 长回复优先按段落、句子切分，避免一次渲染一整屏。
function nextChunk(text) {
  if (text.length <= 120) return text
  const paragraph = text.indexOf('\n\n', 30)
  if (paragraph > 0 && paragraph < 160) return text.slice(0, paragraph + 2)
  const sentence = text.slice(65, 145).search(/[。！？；\n]/)
  return text.slice(0, sentence < 0 ? 120 : 66 + sentence)
}

async function deliver(item, chat, turn) {
  if (chat.pending) return
  const controller = new AbortController()
  chat.pending = controller
  turn.error = turn.answer = undefined
  turn.read = false
  if (current === item) {
    togglePicker(false)
    render()
  }
  persist()
  const started = performance.now()
  const history = chat.turns.filter(t => t.answer && !t.error).map(t => [messageForModel(t), t.answer])
  let received = ''
  let done = false
  try {
    const response = await requestStream({
      name: item.name, message: messageForModel(turn), history, mode: chat.mode, image: turn.photo
    }, controller.signal)
    for await (const event of readEvents(response)) {
      if (event.error) {
        turn.error = event.error
        break
      }
      if (event.done) {
        done = true
        break
      }
      received += event.text
      if (!turn.read && received.trim()) {
        turn.read = true
        if (current === item && sessions.get(item) === chat) {
          messages.lastElementChild.previousElementSibling.querySelector('small').textContent = '已读'
        }
        const wait = 1150 - (performance.now() - started)
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
      }
      if (controller.signal.aborted) return
      if (!turn.read) continue
      while (received.length > (turn.answer?.length || 0)) {
        const chunk = nextChunk(received.slice(turn.answer?.length || 0))
        showReply(item, chat, turn, (turn.answer || '') + chunk)
        if (turn.answer.length < received.length && !reduced.matches) {
          await new Promise(resolve => setTimeout(resolve, 130))
        }
        if (controller.signal.aborted) return
      }
    }
    if (!turn.error && (!done || !received.trim())) throw new Error()
  } catch (error) {
    if (!controller.signal.aborted) turn.error = error.message?.startsWith('DeepSeek') || error.message?.startsWith('密钥')
      ? error.message : '连接中断，请重试。'
  } finally {
    if (chat.pending === controller) {
      chat.pending = null
      if (current === item && sessions.get(item) === chat) {
        if (turn.error) refreshMessages()
        else {
          const follow = nearBottom()
          addHandoffButton()
          updateInput()
          if (follow) scrollToLatest()
        }
      }
      persist()
    }
  }
}

byId('stop').onclick = () => {
  const chat = sessions.get(current)
  if (!chat?.pending) return
  chat.pending.abort()
  chat.pending = null
  chat.turns.at(-1).stopped = true
  refreshMessages()
  persist()
  input.focus()
}
byId('composer').onsubmit = event => {
  event.preventDefault()
  const message = input.value.trim()
  if (send.disabled) return
  if (data.prompts && !visitorKey) {
    root.querySelector('.api-settings').click()
    return
  }
  const chat = session(current)
  const photo = chat.photo
  chat.photo = chat.photoNotice = null
  input.value = ''
  beginTurn(current, {message, photo})
}

startPhotos()
configureDeepSeek()
startIntro()
startChat()

})()
