import { expect, type Locator, type Page } from '@playwright/test';

export async function assertAdminTableViewport(page: Page, title: 'Products' | 'Orders', action: Locator) {
  const main = page.getByRole('main');
  const region = main.getByRole('region', { name: title, exact: true });
  const table = region.getByRole('table');
  await expect(table).toBeVisible();
  await expect(action).toBeVisible();
  await expect.poll(() => region.evaluate(element => {
    const main = element.closest('main')!;
    const fits = main.scrollWidth <= main.clientWidth + 1
      && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1;
    const style = getComputedStyle(element);
    return fits && (element.scrollWidth <= element.clientWidth + 1
      || (style.overflowX === 'auto' && element.tabIndex === 0));
  }), { message: 'Only the named, keyboard-scrollable table region may own horizontal overflow' }).toBe(true);

  const inScrollport = () => action.evaluate(element => {
    const region = element.closest('[data-slot="admin-table-viewport"]') as HTMLElement;
    const edge = region.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return box.left >= edge.left - 1 && box.right <= edge.left + region.clientWidth + 1
      && getComputedStyle(element).visibility === 'visible';
  });
  await expect.poll(inScrollport, { message: 'The critical row action fits inside the table before focus' }).toBe(true);

  // Reach the action by keyboard, beginning at its row, without activating data changes.
  const actionName = await action.getAttribute('aria-label');
  expect(actionName).toBeTruthy();
  const namedAction = page.getByRole(title === 'Products' ? 'button' : 'link', { name: actionName!, exact: true });
  const row = region.getByRole('row').filter({ has: namedAction }).first();
  if (title === 'Products') {
    await row.getByRole('checkbox').focus();
    for (let index = 0; index < 6 && !(await action.evaluate(element => element === document.activeElement)); index++) {
      await page.keyboard.press('Tab');
    }
  } else {
    await row.getByRole('checkbox').focus();
    await page.keyboard.press('Tab');
  }
  await expect(action).toBeFocused();
  await expect.poll(inScrollport, { message: 'The focus target stays visible inside the table' }).toBe(true);
  await expect.poll(() => action.evaluate(element => {
    const style = getComputedStyle(element);
    const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1;
    return element.matches(':focus-visible') && (outline || style.boxShadow !== 'none');
  }), { message: 'The keyboard focus target has a visible focus indicator' }).toBe(true);
  if (title === 'Products') {
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(action).toBeFocused();
  }
}

export async function assertAdminControlSize(control: Locator) {
  await expect(control).toBeVisible();
  await expect.poll(async () => {
    const box = await control.boundingBox();
    return !!box && box.height >= 32 && box.height <= 34;
  }, { message: 'The shared control uses the standard 32–34px height' }).toBe(true);
}

export async function readAdminEditorHeader(page: Page) {
  const heading = page.getByRole('main').getByRole('heading', { level: 1 });
  const save = page.getByRole('main').getByRole('button', { name: 'Save', exact: true });
  await expect(heading).toHaveCSS('font-size', '26px');
  await expect(save).toBeVisible();
  const titleBox = (await heading.boundingBox())!;
  const saveBox = (await save.boundingBox())!;
  expect(saveBox.x).toBeGreaterThan(titleBox.x);
  expect(Math.abs(titleBox.y - saveBox.y)).toBeLessThan(24);
  return { x: Math.round(titleBox.x), y: Math.round(titleBox.y) };
}
