import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref } from 'vue'
import ImageAttachments from '../src/ImageAttachments.vue'
import type { ImageAttachment } from '../src/hermes/attachments'
let cleanup = () => {}
afterEach(() => { cleanup(); document.body.innerHTML = '' })
function mount() {
  const props = reactive({ images: [] as ImageAttachment[], disabled: false, scope: 'a' })
  const busy = vi.fn()
  const error = vi.fn()
  const added = vi.fn((image: ImageAttachment) => props.images.push(image))
  const component = ref<InstanceType<typeof ImageAttachments>>()
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(ImageAttachments, { ...props, ref: component, onBusy: busy, onError: error, onAdd: added, onRemove: id => { props.images = props.images.filter(image => image.id !== id) } }) })
  app.mount(host)
  cleanup = () => app.unmount()
  return { props, added, component, host, busy, error }
}
describe('image attachment composer controls', () => {
  it('previews selected PDFs as safe removable cards and keeps image previews', async () => {
    const { props, host, added } = mount()
    props.images.push({ id: 'png', name: 'photo.png', dataUrl: 'data:image/png;base64,eA==' })
    const filename = '<img src=x onerror=alert(1)>.pdf'
    const input = host.querySelector('input')!
    expect(input.accept).toBe('image/png,image/jpeg,image/webp,image/gif,application/pdf,.pdf')
    expect(input.getAttribute('aria-label')).toBe('Choose files')
    expect(host.querySelector('button.attach-image')?.getAttribute('aria-label')).toBe('Attach files')
    Object.defineProperty(input, 'files', { value: [new File(['%PDF-1.7'], filename, { type: 'application/pdf' })] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(added).toHaveBeenCalledTimes(1))
    await nextTick()
    expect(host.querySelectorAll('img')).toHaveLength(1)
    expect(host.querySelector('img')?.alt).toBe('photo.png')
    expect(host.textContent).toContain(filename)
    expect(host.textContent).toContain('PDF')
    expect(host.querySelector('iframe, object, embed')).toBeNull()
    const remove = [...host.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === `Remove ${filename}`)!
    remove.click()
    await nextTick()
    expect(props.images.map(image => image.id)).toEqual(['png'])
  })
  it.each(['paste', 'drop'] as const)('accepts PDFs through %s', async method => {
    const { component, added } = mount()
    const event = new Event(method, { cancelable: true })
    Object.defineProperty(event, method === 'paste' ? 'clipboardData' : 'dataTransfer', { value: { files: [new File(['%PDF-1.7'], 'report.PDF', { type: '' })] } })
    if (method === 'paste') component.value!.paste(event as ClipboardEvent)
    else component.value!.drop(event as DragEvent)
    expect(event.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(added).toHaveBeenCalledTimes(1))
    expect(added.mock.calls[0]![0].dataUrl).toMatch(/^data:application\/pdf;base64,/)
  })
  it('limits a mixed image and PDF batch to eight files', async () => {
    const { props, component, added, error } = mount()
    props.images = Array.from({ length: 7 }, (_, index) => ({ id: String(index), name: 'photo.png', dataUrl: 'data:image/png;base64,eA==' }))
    await nextTick()
    const drop = new Event('drop', { cancelable: true }) as DragEvent
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' }), new File(['image'], 'photo.png', { type: 'image/png' })] } })
    component.value!.drop(drop)
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith('Attach up to 8 files per message.'))
    expect(added).toHaveBeenCalledTimes(1)
    expect(props.images).toHaveLength(8)
  })
  it('accepts pasted and dropped images and lets users remove previews', async () => {
    const { component, added, host } = mount()
    const file = new File(['bytes'], 'clipboard.png', { type: 'image/png' })
    const paste = new Event('paste', { cancelable: true }) as ClipboardEvent
    Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } })
    component.value!.paste(paste)
    expect(paste.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(added).toHaveBeenCalledTimes(1))
    await nextTick()
    expect(host.querySelector('img')?.alt).toBe('clipboard.png')
    host.querySelector<HTMLButtonElement>('.attachment-preview button')!.click()
    await nextTick()
    expect(host.querySelector('img')).toBeNull()
    const drop = new Event('drop', { cancelable: true }) as DragEvent
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } })
    component.value!.drop(drop)
    await vi.waitFor(() => expect(added).toHaveBeenCalledTimes(2))
  })
  it('invalidates an old read even when navigation returns to its original scope', async () => {
    const { props, component, added, busy } = mount()
    const drop = new Event('drop', { cancelable: true }) as DragEvent
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' })] } })
    component.value!.drop(drop)
    props.scope = 'b'
    await nextTick()
    props.scope = 'a'
    await nextTick()
    await vi.waitFor(() => expect(busy).toHaveBeenLastCalledWith(false))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(added).not.toHaveBeenCalled()
  })
  it('lets a new scope read files without stale completion clearing its busy state', async () => {
    const { props, component, added, busy } = mount()
    const pending: (() => void)[] = []
    const read = FileReader.prototype.readAsDataURL
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, blob: Blob) {
      pending.push(() => read.call(this, blob))
    })
    function drop(name: string) {
      const event = new Event('drop', { cancelable: true }) as DragEvent
      Object.defineProperty(event, 'dataTransfer', { value: { files: [new File(['%PDF-1.7'], name, { type: 'application/pdf' })] } })
      component.value!.drop(event)
    }
    drop('old.pdf')
    props.scope = 'b'
    await nextTick()
    expect(busy).toHaveBeenLastCalledWith(false)
    drop('new.pdf')
    expect(pending).toHaveLength(2)
    pending[0]!()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(busy).toHaveBeenLastCalledWith(true)
    expect(added).not.toHaveBeenCalled()
    pending[1]!()
    await vi.waitFor(() => expect(added).toHaveBeenCalledTimes(1))
    expect(added.mock.calls[0]![0].name).toBe('new.pdf')
    expect(busy).toHaveBeenLastCalledWith(false)
  })
  it('discards delayed image reads when the conversation scope changes', async () => {
    const { props, component, added, busy } = mount()
    const paste = new Event('paste', { cancelable: true }) as ClipboardEvent
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new File(['bytes'], 'image.png', { type: 'image/png' })] } })
    component.value!.paste(paste)
    props.scope = 'b'
    await nextTick()
    await vi.waitFor(() => expect(busy).toHaveBeenLastCalledWith(false))
    expect(added).not.toHaveBeenCalled()
  })
})
