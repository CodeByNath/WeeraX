import { Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshBasicMaterial } from './vendor/three.module.min.js';

const portraitMaterials = [0x858585, 0x707070, 0xc8c8c8, 0x626262, 0xffffff, 0x525252]
  .map(color => new MeshBasicMaterial({ color }));

// The figure's outline in the original reference image, clockwise from the hair.
const portraitOutline = [
  [779, 38], [808, 30], [846, 34], [877, 48], [896, 70], [909, 97], [924, 125],
  [922, 165], [914, 185], [924, 192], [924, 216], [910, 244], [889, 257],
  [879, 282], [883, 296], [892, 311], [894, 331], [928, 344], [981, 361],
  [1020, 383], [1045, 415], [1058, 454], [1067, 510], [1077, 555],
  [1100, 629], [1110, 669], [1093, 721], [1075, 759], [1050, 803],
  [1034, 843], [1025, 886], [1022, 941], [563, 941], [558, 895],
  [547, 864], [531, 828], [520, 795], [502, 759], [488, 729],
  [476, 687], [475, 652], [482, 612], [507, 562], [525, 508],
  [532, 463], [552, 421], [579, 390], [609, 367], [647, 349],
  [699, 336], [734, 325], [744, 304], [752, 290], [749, 268],
  [729, 247], [720, 220], [721, 192], [732, 181], [720, 165],
  [719, 135], [727, 106], [743, 77], [762, 57],
].map(([x, y]) => [x / 1672, y / 941]);

export const portraitClip = `polygon(${portraitOutline.map(([x, y]) => `${x * 100}% ${y * 100}%`).join(', ')})`;

function insidePortrait(x, y) {
  let inside = false;
  for (let index = 0, previous = portraitOutline.length - 1; index < portraitOutline.length; previous = index++) {
    const [startX, startY] = portraitOutline[previous];
    const [endX, endY] = portraitOutline[index];
    if ((startY > y) !== (endY > y) && x < startX + (endX - startX) * (y - startY) / (endY - startY)) {
      inside = !inside;
    }
  }
  return inside;
}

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
  if (luminance < 14 || !insidePortrait(x, y)) return null;

  const head = Math.max(0, 1 - ((x - 0.491) / 0.073) ** 2 - ((y - 0.204) / 0.183) ** 2);
  const torso = Math.max(0, 1 - ((x - 0.477) / 0.201) ** 2 - ((y - 0.77) / 0.48) ** 2);
  const figure = Math.max(head, torso);
  if (luminance < 27 - 13 * figure) return null;

  const value = luminance / 255;
  return {
    brightness: Math.min(1, value ** 0.88 * 1.08),
    fill: 0.4 + 0.53 * Math.sqrt(value),
    depth: 1 + value * 3 + Math.sqrt(head) * 11 + Math.sqrt(torso) * 6,
  };
}

export function positionPortraitTile(matrix, tile, width, height, lift = 0, ripple = 0) {
  const { column, row, depth, fill } = tile;
  const thickness = depth + lift;
  matrix.makeScale(width * fill, height * fill, thickness);
  matrix.setPosition((column + 0.5) * width, -(row + 0.5) * height, thickness / 2 + ripple);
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
  tiles.forEach((tile, index) => {
    const { column, row, brightness, depth } = tile;
    positionPortraitTile(matrix, tile, tileWidth, tileHeight);
    mesh.setMatrixAt(index, matrix);
    color.setRGB(brightness, brightness, brightness).convertSRGBToLinear();
    mesh.setColorAt(index, color);
    locations.set(`${column},${row}`, { ...tile, index });
    maxDepth = Math.max(maxDepth, depth);
  });
  mesh.frustumCulled = false;
  return { mesh, locations, maxDepth };
}
