import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, markRaw, nextTick } from 'vue'
import { useDropdown } from '../../src/composables/useDropdown.ts'

function setup(t: TestContext, coarse = false) {
  const scope = effectScope()
  t.after(() => scope.stop())
  const viewport = Object.assign(new EventTarget(), { width: 390, height: 760, offsetTop: 0, offsetLeft: 0 })
  const browser = Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: coarse }),
    visualViewport: viewport,
    innerHeight: 760,
  })
  let frame: FrameRequestCallback | undefined
  const globals = {
    window: browser,
    document: new EventTarget(),
    Node: class {},
    requestAnimationFrame: (callback: FrameRequestCallback) => { frame = callback; return 1 },
    cancelAnimationFrame: () => { frame = undefined },
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const dropdown = scope.run(() => useDropdown(() => 260))!
  const anchor = { top: 530, bottom: 566, left: 210, width: 150 }
  let limit = Infinity
  const style = {
    top: '', left: '', width: '',
    setProperty(_name: string, value: string) { limit = parseFloat(value) },
    removeProperty() { limit = Infinity },
  }
  const menu = markRaw({
    style, naturalHeight: 900,
    get offsetHeight() { return Math.min(this.naturalHeight, limit) },
    getBoundingClientRect() { return { top: parseFloat(style.top), height: this.offsetHeight } },
  })
  const input = markRaw(Object.assign(new EventTarget(), { focus: t.mock.fn() }))
  dropdown.panel.value = menu as unknown as HTMLElement
  dropdown.trigger.value = { getBoundingClientRect: () => anchor, closest: () => null, focus() {} } as unknown as HTMLButtonElement
  dropdown.search.value = input as unknown as HTMLInputElement
  function resize(height: number, offsetTop = 0) {
    Object.assign(viewport, { height, offsetTop })
    viewport.dispatchEvent(new Event('resize'))
    frame?.(0)
  }
  return { dropdown, input, menu, anchor, resize }
}

test('触屏展开不唤起输入法，主动搜索后即使键盘遮住触发按钮也保留列表', async (t) => {
  const { dropdown, input, menu, resize } = setup(t)
  dropdown.toggle({ pointerType: 'touch' } as PointerEvent)
  await nextTick()
  assert.equal(input.focus.mock.callCount(), 0)
  assert.equal(menu.style.left, '122px')
  assert.equal(menu.style.top, '8px')
  input.dispatchEvent(new Event('focus'))
  resize(360, 40)
  assert.equal(dropdown.open.value, true)
  assert.equal(menu.style.top, '48px')
  assert.equal(menu.offsetHeight, 344)
  menu.naturalHeight = 90
  resize(360, 40)
  assert.equal(menu.style.top, '48px', '过滤结果减少时搜索框保持原位')
  input.dispatchEvent(new Event('blur'))
  resize(420)
  resize(760)
  assert.equal(dropdown.open.value, true)
  dropdown.closeAndFocus()
  await nextTick()
  assert.equal(dropdown.open.value, false)
})

test('手机浏览器缺少点击设备信息时也不自动聚焦，正常滚动出屏仍会收起', async (t) => {
  const { dropdown, input, resize } = setup(t, true)
  dropdown.toggle({} as MouseEvent)
  await nextTick()
  assert.equal(input.focus.mock.callCount(), 0)
  resize(300)
  assert.equal(dropdown.open.value, false)
})

test('原本向下展开的列表会为键盘留出空间，收起键盘后回到原位', async (t) => {
  const { dropdown, input, menu, anchor, resize } = setup(t, true)
  Object.assign(anchor, { top: 100, bottom: 136 })
  dropdown.toggle({} as MouseEvent)
  await nextTick()
  assert.equal(menu.style.top, '140px')
  input.dispatchEvent(new Event('focus'))
  resize(280)
  assert.equal(menu.style.top, '8px')
  assert.equal(menu.offsetHeight, 264)
  resize(760)
  assert.equal(menu.style.top, '140px')
  assert.equal(menu.offsetHeight, 612)
})

test('鼠标展开仍聚焦搜索框，输入法组词时不拦截方向键和退出键', async (t) => {
  const { dropdown, input } = setup(t)
  dropdown.toggle({ pointerType: 'mouse' } as PointerEvent)
  await nextTick()
  assert.equal(input.focus.mock.callCount(), 1)
  for (const key of ['Escape', 'ArrowUp', 'ArrowDown']) {
    await dropdown.onKeydown({ key, isComposing: true } as KeyboardEvent)
    assert.equal(dropdown.open.value, true)
  }
})
