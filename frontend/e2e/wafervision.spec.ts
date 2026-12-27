import { expect, test } from '@playwright/test'

test('WaferVision full platform E2E smoke & WebGL views', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))

  await page.goto('/')
  await expect(page.getByText('WaferVision')).toBeVisible()
  await expect(page.getByTestId('wafer-webgl-canvas')).toBeVisible()

  // Switch through all 6 industrial modules
  await page.getByTestId('nav-batch').click()
  await expect(page.getByText('WM-811K 晶圆批次与失效模式管理')).toBeVisible()

  await page.getByTestId('nav-equipment').click()
  await expect(page.getByTestId('equipment-webgl-canvas')).toBeVisible()

  await page.getByTestId('nav-defects').click()
  await expect(page.getByText('Carinthia SEM 缺陷库')).toBeVisible()

  await page.getByTestId('nav-monitoring').click()
  await expect(page.getByText('UCI SECOM 半导体制造过程时序回放与异常监控')).toBeVisible()

  await page.getByTestId('nav-benchmark').click()
  await expect(page.getByTestId('benchmark-webgl-canvas')).toBeVisible()
  await expect(page.getByTestId('run-benchmark-suite-btn')).toBeVisible()

  expect(errors).toEqual([])
})
