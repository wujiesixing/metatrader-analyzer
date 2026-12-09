import { nextTick, ref, watch } from 'vue'

const gap = 4
const margin = 8

export function useDropdown(minimumWidth = () => 0) {
  const open = ref(false)
  const root = ref<HTMLElement | null>(null)
  const trigger = ref<HTMLButtonElement | null>(null)
  const panel = ref<HTMLElement | null>(null)
  const search = ref<HTMLInputElement | null>(null)
  const nativePopover = typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function'

  function contains(target: EventTarget | null) {
    return target instanceof Node && (!!root.value?.contains(target) || !!panel.value?.contains(target))
  }

  function closeAndFocus() {
    open.value = false
    trigger.value?.focus({ preventScroll: true })
  }

  function onFocusOut(event: FocusEvent) {
    if (event.relatedTarget && !contains(event.relatedTarget)) open.value = false
  }

  async function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && open.value) {
      event.preventDefault()
      event.stopPropagation()
      closeAndFocus()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    event.stopPropagation()
    if (!open.value) {
      open.value = true
      await nextTick()
      if (search.value) return
    }
    const options = Array.from(panel.value?.querySelectorAll<HTMLElement>(
      'button[role="option"]:not(:disabled), input[type="checkbox"]:not(:disabled)',
    ) ?? [])
    const index = options.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown'
      ? Math.min(index + 1, options.length - 1)
      : index < 0 ? options.length - 1 : Math.max(0, index - 1)
    options[next]?.focus()
  }

  watch(open, (isOpen, _, onCleanup) => {
    const menu = panel.value
    if (!isOpen || !menu) return
    let frame = 0
    let observer: ResizeObserver | undefined
    const viewport = window.visualViewport

    function place() {
      const anchor = trigger.value
      const menu = panel.value
      if (!anchor || !menu) return
      const rect = anchor.getBoundingClientRect()
      const bounds = anchor.closest('[data-select-boundary]')?.getBoundingClientRect()
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight)
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportWidth = viewport?.width ?? document.documentElement.clientWidth
      if (rect.bottom <= Math.max(viewportTop, bounds?.top ?? viewportTop)
          || rect.top >= Math.min(viewportBottom, bounds?.bottom ?? viewportBottom)) {
        open.value = false
        return
      }

      const width = Math.min(Math.max(rect.width, minimumWidth()), Math.max(0, viewportWidth - 2 * margin))
      menu.style.width = `${width}px`
      menu.style.left = `${Math.min(Math.max(rect.left, viewportLeft + margin), viewportLeft + viewportWidth - margin - width)}px`
      menu.style.removeProperty('--select-available-height')
      const below = viewportBottom - margin - rect.bottom - gap
      const above = rect.top - gap - viewportTop - margin
      const up = menu.offsetHeight > below && above > below
      menu.style.setProperty('--select-available-height', `${Math.max(0, Math.floor(up ? above : below))}px`)
      menu.style.top = `${up ? rect.top - gap - menu.offsetHeight : rect.bottom + gap}px`
    }

    function schedule(event?: Event) {
      if (event?.target instanceof Node && panel.value?.contains(event.target)) return
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        place()
      })
    }

    function outside(event: PointerEvent) {
      if (!contains(event.target)) open.value = false
    }

    onCleanup(() => {
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
    })

    if (nativePopover) menu.showPopover()
    place()
    search.value?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    if (typeof ResizeObserver !== 'undefined' && trigger.value) {
      observer = new ResizeObserver(() => schedule())
      observer.observe(trigger.value)
      observer.observe(menu)
    }
  }, { flush: 'post' })

  return { open, root, trigger, panel, search, nativePopover, closeAndFocus, onFocusOut, onKeydown }
}
