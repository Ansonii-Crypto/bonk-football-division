const { test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('../../frontend/js/group-layout-model.js');
const artboard = { width: 720, height: 150 };

test('legacy descriptions leave the artwork stack without changing the saved layout', () => {
  const legacy = {
    icon: { x: 42, y: 12, w: 64, h: 64 },
    description: { x: 0, y: 1, w: 1, h: .4 },
    layerOrder: ['description', 'invite', 'banner'],
    hiddenLayers: ['description', 'members'],
    lockedLayers: ['description', 'name']
  };
  const before = JSON.stringify(legacy);
  assert.deepEqual(model.normalize(legacy), {
    layerOrder: ['invite', 'banner', 'icon', 'name', 'members'],
    hiddenLayers: ['members'],
    lockedLayers: ['name']
  });
  assert.equal(JSON.stringify(legacy), before);
});

test('persisted layer metadata drops unknown and duplicate keys while retaining the user order', () => {
  const layout = { layerOrder: ['invite', 'unknown', 'banner', 'invite'],
    hiddenLayers: ['icon', null, 'icon', 'unknown'], lockedLayers: ['name', 'name'] };
  const clean = model.normalize(layout);
  assert.deepEqual(clean.layerOrder, ['invite', 'banner', 'icon', 'name', 'members']);
  assert.deepEqual(clean.hiddenLayers, ['icon']);
  assert.deepEqual(clean.lockedLayers, ['name']);
  assert.deepEqual(model.normalize(JSON.parse(JSON.stringify(clean))), clean);
});

test('moving a layer changes only one stack position, clamps edges and preserves the input', () => {
  const layout = model.normalize();
  const saved = JSON.stringify(layout);
  assert.deepEqual(model.move(layout, 'icon', 1), ['banner', 'name', 'icon', 'members', 'invite']);
  assert.deepEqual(model.move(layout, 'banner', -1), layout.layerOrder);
  assert.deepEqual(model.move(layout, 'invite', 1), layout.layerOrder);
  assert.deepEqual(model.move(layout, 'unknown', 1), layout.layerOrder);
  assert.equal(JSON.stringify(layout), saved);
});

test('legacy ratios and versioned signed or subpixel coordinates read correctly', () => {
  const fallback = { x: 0, y: 0, w: 75, h: 30 };
  assert.deepEqual(model.readRect({ x: .25, y: .5, w: .25, h: .25 }, fallback, artboard),
    { x: 180, y: 75, w: 180, h: 37.5 });
  assert.deepEqual(model.readRect({ x: .25, y: 165, w: 75, h: 30 }, fallback, artboard),
    { x: 180, y: 120, w: 75, h: 30 }, 'a legacy layer in the removed description strip stays accessible');

  const original = { x: -.75, y: .5, w: 75, h: 30 };
  const saved = JSON.parse(JSON.stringify({ units: 'base', icon: original }));
  assert.deepEqual(model.readRect(saved.icon, fallback, artboard, saved.units), original,
    'small and negative coordinates must not be reinterpreted as ratios after saving');
});

test('dragging snaps inside the stud grid and stops the exact original grip at the canvas edges', () => {
  const rect = { x: 120, y: 30, w: 75, h: 45 };
  const grip = { x: 20.5, y: 14.25 };
  assert.deepEqual(model.moveRect(rect, { x: 200, y: 80 }, grip, artboard),
    { x: 180, y: 67.5, w: 75, h: 45 });
  assert.deepEqual(model.moveRect(rect, { x: -8, y: 160 }, grip, artboard),
    { x: -20.5, y: 135.75, w: 75, h: 45 });
  assert.deepEqual(model.moveRect(rect, { x: 728, y: -10 }, grip, artboard),
    { x: 699.5, y: -14.25, w: 75, h: 45 });
  assert.deepEqual(rect, { x: 120, y: 30, w: 75, h: 45 });
});

test('resizing from the top or left retains the opposite edge', () => {
  const rect = { x: 120, y: 30, w: 75, h: 45 };
  const minimum = { w: 12, h: 12 };
  const resized = model.resizeRect(rect, { x: -30, y: 15 }, 'nw', artboard, minimum);
  assert.deepEqual(resized, { x: 90, y: 45, w: 105, h: 30 });
  assert.equal(resized.x + resized.w, rect.x + rect.w);
  assert.equal(resized.y + resized.h, rect.y + rect.h);
});
