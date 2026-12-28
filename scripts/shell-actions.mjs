// Interact with the real menu, including its accessible role and trigger.
export async function shellAction(page, label, action) {
  await page.getByRole('button', { name: label, exact: true }).click()
  await page.getByRole('menu', { name: label, exact: true }).getByRole('menuitem', { name: action, exact: true }).click()
}
export async function readyChatActions(page, pin) {
  await page.getByRole('button', { name: 'Project actions', exact: true }).click()
  const menu = page.getByRole('menu', { name: 'Project actions', exact: true })
  await menu.getByRole('menuitem', { name: pin || /^(Unpin|Pin) project$/ }).waitFor({ state: 'visible' })
  await menu.getByRole('menuitem', { name: pin || /^(Unpin|Pin) project$/ }).click({ trial: true })
  await page.keyboard.press('Escape')
}
