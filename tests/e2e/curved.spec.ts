import { test, expect } from '@playwright/test'
import { dropImage, dragHandle, dragPin, edgeBow, edgeEndpoint, pinPos } from './helpers'
import { strings } from '../../src/strings/en'

test('dragging an edge midpoint bows that edge and leaves the corners fixed', async ({page}) => {
  await page.goto('/');
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('radio', {name: strings.warpCurved}).check();
  const before = await pinPos(page, 'top-left');
  await dragHandle(page, 'top', 0, -60);
  expect(await edgeBow(page, 'top')).toBeLessThan(-20);   // curve moved up; control moved twice as far
  expect(await pinPos(page, 'top-left')).toEqual(before);
});
test('dragging a corner moves both adjacent edges together, leaving no gap', async ({page}) => {
  await page.goto('/');
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('radio', {name: strings.warpCurved}).check();
  await dragPin(page, 'top-left', 25, 15);
  // CurvedEdges stores each corner twice – top[0] and left[2]. Dragging only one
  // opens a hole at the corner: the patch then misses a point the user can see.
  const p = await pinPos(page, 'top-left');
  expect(await edgeEndpoint(page, 'top', 'start')).toEqual(p);
  expect(await edgeEndpoint(page, 'left', 'end')).toEqual(p);
});
test('a bowed edge survives switching to grid and back', async ({page}) => {
  await page.goto('/');
  await dropImage(page, 'receipt.jpg');
  await page.getByRole('radio', {name: strings.warpCurved}).check();
  await dragHandle(page, 'top', 0, -60);
  await page.getByRole('radio', {name: strings.warpGrid}).check();
  await page.getByRole('radio', {name: strings.warpCurved}).check();
  expect(await edgeBow(page, 'top')).toBeLessThan(-20);
});