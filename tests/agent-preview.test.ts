import { expect, it } from 'vitest'
import { markdownExcerpt } from '../src/markdown'
it('summarizes feed previews as inert text without Markdown syntax or loading media', () => {
  expect(markdownExcerpt('Try **Dapper** or [Mandrake](https://example.test).\n\n- A `KDE` desktop\n- ![screen](https://example.test/private.png)')).toBe('Try Dapper or Mandrake. A KDE desktop screen')
})
