import {
  BoxGeometry,
  Color,
  DynamicDrawUsage,
  InstancedMesh,
  Matrix4,
  OrthographicCamera,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
} from './vendor/three.module.min.js';
import { buildPortrait, portraitClip } from './portrait.mjs';

const depthOffset = 0.35;

export function pointerFootprint(x, y, size) {
  const radius = size / 2;
  return {
    x, y, radius,
    left: x - radius, top: y - radius, right: x + radius, bottom: y + radius,
  };
}

export function pointerLift(footprint, left, top, width, height) {
  const right = left + width;
  const bottom = top + height;
  const dx = footprint.x - Math.max(left, Math.min(footprint.x, right));
  const dy = footprint.y - Math.max(top, Math.min(footprint.y, bottom));
  return dx * dx + dy * dy < footprint.radius * footprint.radius ? 4 : 0;
}

class Wallpaper {
  constructor(canvas) {
    this.canvas = canvas;
    const styles = getComputedStyle(canvas);
    this.tileWidth = parseFloat(styles.getPropertyValue('--tile-width'));
    this.tileHeight = parseFloat(styles.getPropertyValue('--tile-height'));

    this.scene = new Scene();
    this.camera = new OrthographicCamera(0, 1, 0, -1, 0.1, 1024);
    this.camera.position.z = 512;
    this.geometry = new BoxGeometry();
    this.wallMaterial = new ShaderMaterial({
      uniforms: { outlineColor: { value: new Color(0x292929) } },
      vertexShader: /* glsl */ `
        varying vec2 faceUv;

        void main() {
          faceUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 faceUv;
        uniform vec3 outlineColor;

        void main() {
          vec2 edgeDistance = min(faceUv, 1.0 - faceUv) / max(fwidth(faceUv), vec2(0.0001));
          float outline = 1.0 - smoothstep(0.15, 1.05, min(edgeDistance.x, edgeDistance.y));
          gl_FragColor = vec4(outlineColor * outline, 1.0);
          #include <colorspace_fragment>
        }
      `,
    });
    this.lifts = new Map();
    this.matrix = new Matrix4();
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.frame = null;

    window.addEventListener('resize', () => {
      if (this.renderer) this.scheduleRender();
    });
  }

  tileAt(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

    const { left, top, width, height } = this.canvas.getBoundingClientRect();
    const localX = x - left;
    const localY = y - top;
    if (localX < 0 || localX >= width || localY < 0 || localY >= height) return null;

    return {
      column: Math.floor(localX / this.tileWidth),
      row: Math.floor(localY / this.tileHeight),
    };
  }

  setTileLift(column, row, depth) {
    if (!Number.isInteger(column) || column < 0 || !Number.isInteger(row) || row < 0) {
      throw new RangeError('Tile coordinates must be nonnegative integers.');
    }
    if (!Number.isFinite(depth) || depth < 0 || depth > 128) {
      throw new RangeError('Tile lift must be between 0 and 128 pixels.');
    }

    const key = `${column},${row}`;
    if (!depth && !this.lifts.has(key)) return;
    this.ensureRenderer();
    this.getLift(column, row).manual = depth;
    this.scheduleRender();
  }

  getLift(column, row) {
    const key = `${column},${row}`;
    if (!this.lifts.has(key)) this.lifts.set(key, { column, row, depth: 0, target: 0, manual: 0 });
    return this.lifts.get(key);
  }

  setPointer(pointer) {
    this.pointer = pointer;
    this.pointerChanged = true;
    this.scheduleRender();
  }

  updatePointerTargets() {
    for (const lift of this.lifts.values()) lift.target = 0;
    if (!this.pointer) return;

    const { x, y, element } = this.pointer;
    const footprint = pointerFootprint(x, y, element.getBoundingClientRect().width);
    const maxOffset = (this.portrait?.maxDepth ?? 0) * depthOffset;
    const firstColumn = Math.max(0, Math.floor((footprint.left - maxOffset) / this.tileWidth));
    const lastColumn = Math.min(Math.ceil(this.width / this.tileWidth), Math.ceil(footprint.right / this.tileWidth));
    const firstRow = Math.max(0, Math.floor(footprint.top / this.tileHeight));
    const lastRow = Math.min(Math.ceil(this.height / this.tileHeight), Math.ceil((footprint.bottom + maxOffset) / this.tileHeight));

    for (let row = firstRow; row < lastRow; row++) {
      for (let column = firstColumn; column < lastColumn; column++) {
        const relief = this.portrait?.locations.get(`${column},${row}`);
        const offset = (relief?.depth ?? 0) * depthOffset;
        const lift = pointerLift(footprint, column * this.tileWidth + offset, row * this.tileHeight - offset, this.tileWidth, this.tileHeight);
        if (lift) this.getLift(column, row).target = lift;
      }
    }
  }

  advanceLifts(elapsed) {
    let moving = false;
    const wallTiles = [];
    for (const [key, lift] of this.lifts) {
      const target = Math.max(lift.manual, lift.target);
      const rate = target > lift.depth ? 46 : 18;
      lift.depth += (target - lift.depth) * (1 - Math.exp(-rate * elapsed));
      if (Math.abs(target - lift.depth) < 0.025) lift.depth = target;
      moving ||= lift.depth !== target;

      const relief = this.portrait?.locations.get(key);
      if (relief) {
        this.positionTile(lift, relief.depth + lift.depth, 0.34);
        this.portrait.mesh.setMatrixAt(relief.index, this.matrix);
        this.portrait.mesh.instanceMatrix.needsUpdate = true;
      } else if (lift.depth) {
        wallTiles.push(lift);
      }
      if (lift.depth === 0 && target === 0) this.lifts.delete(key);
    }
    this.updateWallTiles(wallTiles);
    return moving;
  }

  positionTile({ column, row }, depth, gap = 0) {
    this.matrix.makeScale(this.tileWidth - gap, this.tileHeight - gap, depth);
    this.matrix.setPosition((column + 0.5) * this.tileWidth, -(row + 0.5) * this.tileHeight, depth / 2);
  }

  updateWallTiles(tiles) {
    if (!tiles.length && !this.wallMesh) return;
    if (tiles.length > (this.wallMesh?.instanceMatrix.count ?? 0)) {
      if (this.wallMesh) {
        this.scene.remove(this.wallMesh);
        this.wallMesh.dispose();
      }
      this.wallMesh = new InstancedMesh(this.geometry, this.wallMaterial, tiles.length * 2);
      this.wallMesh.frustumCulled = false;
      this.wallMesh.instanceMatrix.setUsage(DynamicDrawUsage);
      this.scene.add(this.wallMesh);
    }
    this.wallMesh.count = tiles.length;
    tiles.forEach((lift, index) => {
      this.positionTile(lift, lift.depth);
      this.wallMesh.setMatrixAt(index, this.matrix);
    });
    this.wallMesh.instanceMatrix.needsUpdate = true;
  }

  ensureRenderer() {
    if (!this.renderer) {
      this.renderer = new WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true });
    }
  }

  showPortrait(image) {
    this.ensureRenderer();
    this.portraitImage = image;
    this.scheduleRender();
  }

  scheduleRender() {
    if (this.frame !== null) return;

    this.frame = requestAnimationFrame(time => {
      this.frame = null;
      const { clientWidth: width, clientHeight: height } = this.canvas;
      if (!width || !height) return;

      const resized = width !== this.width || height !== this.height;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      if (resized || pixelRatio !== this.pixelRatio) {
        this.width = width;
        this.height = height;
        this.pixelRatio = pixelRatio;
        this.renderer.setPixelRatio(pixelRatio);
        this.renderer.setSize(width, height, false);
        this.camera.right = width;
        this.camera.bottom = -height;
        this.camera.updateProjectionMatrix();

        // Tilt the view of depth while keeping the flat tile positions pixel-aligned.
        const projection = this.camera.projectionMatrix.elements;
        projection[8] = 2 * depthOffset / width;
        projection[9] = 2 * depthOffset / height;
        projection[12] += projection[8] * this.camera.position.z;
        projection[13] += projection[9] * this.camera.position.z;
        this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
      }

      const rebuildPortrait = this.portraitImage && (resized || !this.portrait);
      if (rebuildPortrait) {
        if (this.portrait) {
          this.scene.remove(this.portrait.mesh);
          this.portrait.mesh.dispose();
        }
        this.portrait = buildPortrait(this.portraitImage, width, height, this.tileWidth, this.tileHeight, this.geometry);
        this.scene.add(this.portrait.mesh);
      }

      if (this.pointerChanged || resized || rebuildPortrait) {
        this.updatePointerTargets();
        this.pointerChanged = false;
      }
      const elapsed = this.reducedMotion.matches ? Infinity : Math.min((time - (this.lastFrameTime ?? time - 16.7)) / 1000, 0.04);
      const moving = this.advanceLifts(elapsed);
      this.renderer.render(this.scene, this.camera);
      this.lastFrameTime = moving ? time : null;
      if (moving) this.scheduleRender();
    });
  }
}

export const wallpaper = new Wallpaper(document.querySelector('#tile-lifts'));

const portrait = document.querySelector('#portrait-reference');
portrait.style.clipPath = portraitClip;
portrait.decode().then(() => wallpaper.showPortrait(portrait)).catch(() => {
  portrait.hidden = false;
});

const wall = document.querySelector('.wallpaper');
const pointerSize = document.querySelector('#pointer-size');

wall.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse' || !wallpaper.renderer) return;

  const { clientX: x, clientY: y } = event;
  wall.classList.add('has-custom-pointer');
  wallpaper.setPointer({ x, y, element: pointerSize });
});

function clearPointer() {
  if (!wallpaper.pointer) return;
  wall.classList.remove('has-custom-pointer');
  wallpaper.setPointer(null);
}

wall.addEventListener('pointerleave', clearPointer);
wall.addEventListener('pointercancel', clearPointer);
window.addEventListener('blur', clearPointer);
