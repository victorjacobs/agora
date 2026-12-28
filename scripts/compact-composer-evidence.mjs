import assert from 'node:assert/strict'

// Runs inside the maintained full-app synthetic fixture, never a live server.
export async function checkCompactComposer(page, selector, name, report) {
  const input = page.locator(selector), form = input.locator('..')
  const draft = await input.inputValue()

  const expected = page.viewportSize().width <= 760 ? 56 : 54
  const singleLine = state => ['empty', 'short', 'clear'].includes(state)
  report.composers ||= []
  async function measure(state, text) {
    await input.fill(text)
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const geometry = await form.evaluate(form => {
      const bounds = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right } }
      return { form: bounds(form), textarea: bounds(form.querySelector('textarea')), footer: bounds(form.closest('footer')), controls: [...form.querySelectorAll('.attach-image, .composer-options-trigger, .composer-bottom')].map(bounds), inputScrollHeight: form.querySelector('textarea').scrollHeight }
    })
    report.composers.push({ name, state, viewport: page.viewportSize(), ...geometry })
    if (singleLine(state)) assert.equal(geometry.form.height, expected, `${name}/${state}: single-row form`)
    assert.ok(geometry.form.right <= page.viewportSize().width, `${name}: horizontal clipping`)
    assert.ok(geometry.footer.bottom <= page.viewportSize().height + 1, `${name}: footer below viewport`)
    for (const control of geometry.controls) {
      assert.ok(control.x >= geometry.form.x && control.right <= geometry.form.right, `${name}: control outside form`)
      assert.ok(control.y >= geometry.form.y && control.bottom <= geometry.form.bottom, `${name}: control outside form vertically`)
      assert.ok(control.right <= geometry.textarea.x || control.x >= geometry.textarea.right, `${name}: control overlaps text`)
      if (singleLine(state)) assert.equal(control.y + control.height / 2, geometry.textarea.y + geometry.textarea.height / 2, `${name}: one-line vertical alignment`)
    }
    return geometry
  }
  try {
    await measure('empty', '')
    await measure('short', 'Hello')
    const wrapped = await measure('wrapped', 'A longer fictional draft that wraps. '.repeat(20))
    assert.ok(wrapped.form.height > expected, `${name}: wrapping alone grows the composer`)
    const long = await measure('long', Array.from({ length: 30 }, () => 'A longer fictional draft that wraps.').join('\n'))
    assert.ok(long.form.height > expected, `${name}: content grows`)
    assert.ok(long.textarea.height <= 240, `${name}: draft remains capped`)
    assert.ok(long.inputScrollHeight > long.textarea.height, `${name}: long draft scrolls`)
    await measure('clear', '')
    await checkActions()
  } finally { await input.fill(draft) }
  async function checkActions() {
      const send = form.getByRole('button', { name: 'Send', exact: true })
      assert.equal(await send.locator('svg').count(), 1)
      assert.equal(await send.innerText(), '')
      if (expected === 56) {
        for (const button of [send, form.getByRole('button', { name: 'Attach images', exact: true })]) {
          const box = await button.boundingBox()
          assert.ok(box.width >= 44 && box.height >= 44, `${name}: mobile touch target`)
        }
      }
      const trigger = form.getByRole('button', { name: 'Message options', exact: true })
      if (selector === '#agent-reply') assert.equal(await trigger.count(), 0, 'Thread remains settings-free')
      else {
        assert.equal(await form.getByRole('combobox', { name: 'Model', exact: true }).isVisible(), false)
        await trigger.click()
        const settings = page.getByRole('dialog', { name: 'Message options', exact: true })
        await settings.waitFor()
        await settings.getByRole('combobox', { name: 'Model', exact: true }).waitFor()
        await settings.getByRole('combobox', { name: 'Reasoning effort', exact: true }).waitFor()
        const bounds = await settings.boundingBox()
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width, 'Options fits narrow screens')
        assert.equal(await settings.getByRole('combobox', { name: 'Model', exact: true }).evaluate(node => document.activeElement === node), true, 'Options starts at model')
        await page.keyboard.press('Tab')
        assert.equal(await settings.getByRole('combobox', { name: 'Reasoning effort', exact: true }).evaluate(node => document.activeElement === node), true)
        await page.keyboard.press('Shift+Tab')
        assert.equal(await settings.getByRole('combobox', { name: 'Model', exact: true }).evaluate(node => document.activeElement === node), true)
        assert.equal(await settings.evaluate(node => node.matches(':modal')), true, 'Native modal keeps the background inert')
        await page.keyboard.press('Escape')
        await settings.waitFor({ state: 'hidden' })
        assert.equal(await trigger.evaluate(node => document.activeElement === node), true, 'Escape restores options focus')
        await trigger.click()
        await settings.getByRole('button', { name: 'Done', exact: true }).click()
        await page.waitForFunction(selector => document.querySelector(selector)?.closest('form').querySelector('.composer-options-trigger')?.getAttribute('aria-expanded') === 'false', selector)
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
        await trigger.click()
        await page.mouse.click(1, 1)
        await settings.waitFor({ state: 'hidden' })
        assert.equal(await input.inputValue(), '', 'Options never sends or replaces the draft')
        if (expected === 56) {
          const box = await trigger.boundingBox()
          assert.ok(box.width >= 44 && box.height >= 44)
        }
      }
  }
}
