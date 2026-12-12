import type { ObjectDirective } from 'vue'

type Axis = 'x' | 'y'
export function scrollAcross(event: WheelEvent) {
  const element = event.currentTarget as HTMLElement
  if (event.deltaX || !event.deltaY || event.ctrlKey || event.shiftKey) return
  const maximum = element.scrollWidth - element.clientWidth
  if (
    (event.deltaY < 0 && element.scrollLeft <= 0) ||
    (event.deltaY > 0 && element.scrollLeft >= maximum - 1)
  )
    return
  event.preventDefault()
  element.scrollLeft += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1)
}
interface ScrollEdges {
  refresh(): void
  destroy(): void
}

export function observeScrollEdges(element: HTMLElement, axis: Axis = 'y'): ScrollEdges {
  const metrics =
    axis === 'x'
      ? (['scrollLeft', 'scrollWidth', 'clientWidth'] as const)
      : (['scrollTop', 'scrollHeight', 'clientHeight'] as const)
  let frame = 0
  element.dataset.scrollAxis = axis

  function update() {
    frame = 0
    const [offset, extent, viewport] = metrics.map((metric) => element[metric])
    element.toggleAttribute('data-scroll-start', offset > 1)
    element.toggleAttribute('data-scroll-end', extent - viewport - offset > 1)
  }

  function refresh() {
    if (!frame) frame = requestAnimationFrame(update)
  }

  const resize = new ResizeObserver(refresh)
  resize.observe(element)
  element.addEventListener('scroll', refresh, { passive: true })
  element.addEventListener('toggle', refresh, true)
  refresh()

  return {
    refresh,
    destroy() {
      resize.disconnect()
      element.removeEventListener('scroll', refresh)
      element.removeEventListener('toggle', refresh, true)
      cancelAnimationFrame(frame)
      delete element.dataset.scrollAxis
      element.removeAttribute('data-scroll-start')
      element.removeAttribute('data-scroll-end')
    },
  }
}

const effects = new WeakMap<HTMLElement, ScrollEdges>()
export const scrollEdges: ObjectDirective<HTMLElement, Axis | undefined> = {
  mounted(element, { value }) {
    effects.set(element, observeScrollEdges(element, value))
  },
  updated(element) {
    effects.get(element)?.refresh()
  },
  unmounted(element) {
    effects.get(element)?.destroy()
    effects.delete(element)
  },
}
