import { Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshBasicMaterial } from './vendor/three.module.min.js';

const portraitMaterials = [0x858585, 0x707070, 0xc8c8c8, 0x626262, 0xffffff, 0x525252]
  .map(color => new MeshBasicMaterial({ color }));

export function portraitFrame(width, height, tileWidth, tileHeight, aspectRatio) {
  const frameWidth = Math.min(width / 0.58, height * 0.96 * aspectRatio);
  const columns = Math.max(1, Math.round(frameWidth / tileWidth));
  const rows = Math.max(1, Math.round(frameWidth / aspectRatio / tileHeight));

  return {
    columns,
    rows,
    firstColumn: Math.round((width / tileWidth - columns) / 2),
    firstRow: Math.round((height / tileHeight - rows) / 2),
    visibleColumns: Math.ceil(width / tileWidth),
    visibleRows: Math.ceil(height / tileHeight),
  };
}

export function portraitTile(x, y, luminance) {
  const head = Math.max(0, 1 - ((x - 0.491) / 0.073) ** 2 - ((y - 0.204) / 0.183) ** 2);
  const torso = Math.max(0, 1 - ((x - 0.477) / 0.201) ** 2 - ((y - 0.77) / 0.48) ** 2);
  const figure = Math.max(head, torso);
  if (luminance < 27 - 13 * figure) return null;

  const value = luminance / 255;
  return {
    brightness: Math.min(1, value ** 0.88 * 1.08),
    depth: 1 + value * 3 + Math.sqrt(head) * 11 + Math.sqrt(torso) * 6,
  };
}

export function buildPortrait(image, width, height, tileWidth, tileHeight, geometry) {
  const frame = portraitFrame(width, height, tileWidth, tileHeight, image.naturalWidth / image.naturalHeight);
  const { columns, rows, firstColumn, firstRow, visibleColumns, visibleRows } = frame;
  const surface = document.createElement('canvas');
  surface.width = columns;
  surface.height = rows;
  const context = surface.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, columns, rows);
  const { data } = context.getImageData(0, 0, columns, rows);

  const tiles = [];
  for (let row = Math.max(0, -firstRow); row < Math.min(rows, visibleRows - firstRow); row++) {
    for (let column = Math.max(0, -firstColumn); column < Math.min(columns, visibleColumns - firstColumn); column++) {
      const offset = (row * columns + column) * 4;
      const luminance = data[offset] * 0.2126 + data[offset + 1] * 0.7152 + data[offset + 2] * 0.0722;
      const tile = portraitTile((column + 0.5) / columns, (row + 0.5) / rows, luminance);
      if (tile) tiles.push({ ...tile, column: column + firstColumn, row: row + firstRow });
    }
  }

  const mesh = new InstancedMesh(geometry, portraitMaterials, tiles.length);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  const matrix = new Matrix4();
  const color = new Color();
  const locations = new Map();
  let maxDepth = 0;
  tiles.forEach(({ column, row, brightness, depth }, index) => {
    matrix.makeScale(tileWidth - 0.34, tileHeight - 0.34, depth);
    matrix.setPosition((column + 0.5) * tileWidth, -(row + 0.5) * tileHeight, depth / 2);
    mesh.setMatrixAt(index, matrix);
    color.setRGB(brightness, brightness, brightness).convertSRGBToLinear();
    mesh.setColorAt(index, color);
    locations.set(`${column},${row}`, { index, depth });
    maxDepth = Math.max(maxDepth, depth);
  });
  mesh.frustumCulled = false;
  return { mesh, locations, maxDepth };
}
