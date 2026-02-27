const GS3DReady = import('https://esm.sh/@mkkellogg/gaussian-splats-3d@0.4.2');

const card = document.getElementById('card');
const overlay = document.getElementById('overlay');
const overlayText = document.getElementById('overlay-text');
const spinner = document.getElementById('spinner');
const uploadBtn = document.getElementById('upload-btn');
const fileInput = document.getElementById('file-input');
const gyroBtn = document.getElementById('gyro-btn');

// ========== Generation camera parameters ==========
const GEN_FY = 712.9761866535534;
const GEN_CY = 616.0;
const GEN_FOCAL = 30;
const FOCAL_PARAM = 50;
const VFOV = 2 * Math.atan(GEN_CY / (GEN_FY * (FOCAL_PARAM / GEN_FOCAL))) * 180 / Math.PI;

// ========== Splat rendering ==========
const SPLAT_SCALE = 1.5;

// ========== Orbit / interaction constants ==========
const MAX_ORBIT = 5 * Math.PI / 180;
const DAMP = 0.12;
const TOUCH_SENS = 0.003;
const GYRO_SENS = 0.5;

// ========== State ==========
let viewer = null;
let loaded = false;
let currentBlobUrl = null;

let alpha = 0, beta = 0;
let touchDA = 0, touchDB = 0;
let gyroDA = 0, gyroDB = 0;
let targetA = 0, targetB = 0;

let dragging = false, lastX = 0, lastY = 0;
let gyroOn = false, gyroBeta0 = null, gyroGamma0 = null;

// Orbit reference frame (computed after scene loads from camera's initial state)
let orbitCx = 0, orbitCy = 0, orbitCz = 0;
let orbitRadius = 4;
let camBackX = 0, camBackY = 0, camBackZ = 1;
let camRightX = 1, camRightY = 0, camRightZ = 0;
let camUpX = 0, camUpY = 1, camUpZ = 0;

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function showMsg(text, spinning) {
  overlayText.textContent = text;
  spinner.classList.toggle('active', !!spinning);
  overlay.classList.remove('hidden');
}

// ========== Scene lifecycle ==========

function detectFormat(GS3D, nameOrUrl) {
  const lower = nameOrUrl.toLowerCase();
  if (lower.endsWith('.ply')) return GS3D.SceneFormat.Ply;
  if (lower.endsWith('.splat')) return GS3D.SceneFormat.Splat;
  if (lower.endsWith('.ksplat')) return GS3D.SceneFormat.KSplat;
  return GS3D.SceneFormat.Ply;
}

async function loadScene(url, fileName) {
  showMsg('加载模块中...', true);
  try {
    cleanup();
    const GS3D = await GS3DReady;

    viewer = new GS3D.Viewer({
      rootElement: card,
      selfDrivenMode: false,
      sharedMemoryForWorkers: false,
      useBuiltInControls: false,
      sceneRevealMode: GS3D.SceneRevealMode.Instant,
      initialCameraPosition: [0, 0, 0],
      initialCameraLookAt: [0, 0, -4],
      cameraUp: [0, 1, 0],
      focalAdjustment: 2.0,
    });

    showMsg('加载场景中...', true);

    const format = detectFormat(GS3D, fileName || url);

    await viewer.addSplatScene(url, {
      showLoadingUI: false,
      splatAlphaRemovalThreshold: 5,
      rotation: [1, 0, 0, 0],
      format: format,
      onProgress: (pct) => {
        const p = Math.min(Math.round(pct * 100), 100);
        overlayText.textContent = `加载中 ${p}%`;
      },
    });

    if (viewer.splatMesh) {
      viewer.splatMesh.setSplatScale(SPLAT_SCALE);
    }

    const cam = viewer.camera;
    if (cam) {
      cam.fov = VFOV;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);

      const m = cam.matrixWorld.elements;
      camRightX = m[0]; camRightY = m[1]; camRightZ = m[2];
      camUpX = m[4];    camUpY = m[5];    camUpZ = m[6];
      camBackX = m[8];  camBackY = m[9];  camBackZ = m[10];

      const bLen = Math.sqrt(camBackX ** 2 + camBackY ** 2 + camBackZ ** 2);
      camBackX /= bLen; camBackY /= bLen; camBackZ /= bLen;
      const rLen = Math.sqrt(camRightX ** 2 + camRightY ** 2 + camRightZ ** 2);
      camRightX /= rLen; camRightY /= rLen; camRightZ /= rLen;
      const uLen = Math.sqrt(camUpX ** 2 + camUpY ** 2 + camUpZ ** 2);
      camUpX /= uLen; camUpY /= uLen; camUpZ /= uLen;

      orbitRadius = Math.sqrt(cam.position.x ** 2 + cam.position.y ** 2 + cam.position.z ** 2);
      if (orbitRadius < 0.01) orbitRadius = 4;

      orbitCx = cam.position.x - camBackX * orbitRadius;
      orbitCy = cam.position.y - camBackY * orbitRadius;
      orbitCz = cam.position.z - camBackZ * orbitRadius;
    }

    touchDA = touchDB = gyroDA = gyroDB = 0;
    alpha = beta = targetA = targetB = 0;
    loaded = true;
    overlay.classList.add('hidden');
  } catch (err) {
    console.error('Load failed:', err);
    showMsg('加载失败: ' + err.message, false);
  }
}

function cleanup() {
  loaded = false;
  if (viewer) {
    try { if (typeof viewer.dispose === 'function') viewer.dispose(); } catch {}
    viewer = null;
  }
  card.querySelectorAll('canvas').forEach(c => c.remove());
}

// ========== Main loop ==========

function tick() {
  requestAnimationFrame(tick);
  if (!viewer) return;

  if (loaded && viewer.camera) {
    targetA = clamp(touchDA + gyroDA, -MAX_ORBIT, MAX_ORBIT);
    targetB = clamp(touchDB + gyroDB, -MAX_ORBIT, MAX_ORBIT);
    alpha += (targetA - alpha) * DAMP;
    beta += (targetB - beta) * DAMP;

    const cosA = Math.cos(alpha), sinA = Math.sin(alpha);
    const cosB = Math.cos(beta), sinB = Math.sin(beta);

    const offX = orbitRadius * (camBackX * cosA * cosB + camRightX * sinA * cosB + camUpX * sinB);
    const offY = orbitRadius * (camBackY * cosA * cosB + camRightY * sinA * cosB + camUpY * sinB);
    const offZ = orbitRadius * (camBackZ * cosA * cosB + camRightZ * sinA * cosB + camUpZ * sinB);

    const cam = viewer.camera;
    cam.position.set(orbitCx + offX, orbitCy + offY, orbitCz + offZ);
    cam.lookAt(orbitCx, orbitCy, orbitCz);
  }

  try {
    viewer.update();
    viewer.render();
  } catch {}
}

requestAnimationFrame(tick);

// ========== Touch / Mouse (on card with stopPropagation) ==========

function ptrDown(px, py) { dragging = true; lastX = px; lastY = py; }

function ptrMove(px, py) {
  if (!dragging) return;
  touchDA = clamp(touchDA + (px - lastX) * TOUCH_SENS, -MAX_ORBIT, MAX_ORBIT);
  touchDB = clamp(touchDB - (py - lastY) * TOUCH_SENS, -MAX_ORBIT, MAX_ORBIT);
  lastX = px;
  lastY = py;
}

function ptrUp() { dragging = false; }

card.addEventListener('pointerdown', e => {
  e.stopPropagation();
  e.preventDefault();
  ptrDown(e.clientX, e.clientY);
}, { capture: true });

card.addEventListener('pointermove', e => {
  e.stopPropagation();
  e.preventDefault();
  ptrMove(e.clientX, e.clientY);
}, { capture: true });

card.addEventListener('pointerup', e => {
  e.stopPropagation();
  ptrUp();
}, { capture: true });

card.addEventListener('pointercancel', e => {
  e.stopPropagation();
  ptrUp();
}, { capture: true });

// ========== Gyroscope ==========

const isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
if (isMobile || 'DeviceOrientationEvent' in window) {
  gyroBtn.style.display = 'flex';
}

let gyroTimeout = null;

gyroBtn.addEventListener('click', async () => {
  if (gyroOn) {
    gyroOn = false;
    gyroBtn.classList.remove('active');
    gyroDA = gyroDB = 0;
    touchDA = touchDB = 0;
    window.removeEventListener('deviceorientation', onGyro);
    if (gyroTimeout) { clearTimeout(gyroTimeout); gyroTimeout = null; }
    return;
  }

  if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') {
    showMsg('陀螺仪需要 HTTPS，请用 https:// 访问', false);
    setTimeout(() => { if (!loaded) return; overlay.classList.add('hidden'); }, 2500);
    return;
  }

  if (typeof DeviceOrientationEvent.requestPermission === 'function') {
    try {
      const perm = await DeviceOrientationEvent.requestPermission();
      if (perm !== 'granted') {
        showMsg('陀螺仪权限被拒绝', false);
        setTimeout(() => { if (!loaded) return; overlay.classList.add('hidden'); }, 2000);
        return;
      }
    } catch (err) {
      showMsg('无法请求陀螺仪权限', false);
      setTimeout(() => { if (!loaded) return; overlay.classList.add('hidden'); }, 2000);
      return;
    }
  }

  touchDA = touchDB = 0;

  gyroOn = true;
  gyroBeta0 = gyroGamma0 = null;
  gyroBtn.classList.add('active');
  window.addEventListener('deviceorientation', onGyro);

  gyroTimeout = setTimeout(() => {
    if (gyroOn && gyroBeta0 == null) {
      showMsg('未检测到陀螺仪数据', false);
      setTimeout(() => { if (!loaded) return; overlay.classList.add('hidden'); }, 2000);
      gyroOn = false;
      gyroBtn.classList.remove('active');
      window.removeEventListener('deviceorientation', onGyro);
    }
    gyroTimeout = null;
  }, 3000);
});

function onGyro(e) {
  if (!gyroOn || e.beta == null || e.gamma == null) return;
  if (gyroBeta0 == null) {
    gyroBeta0 = e.beta;
    gyroGamma0 = e.gamma;
    if (gyroTimeout) { clearTimeout(gyroTimeout); gyroTimeout = null; }
  }
  gyroDA = clamp((e.gamma - gyroGamma0) * Math.PI / 180 * GYRO_SENS, -MAX_ORBIT, MAX_ORBIT);
  gyroDB = clamp((e.beta - gyroBeta0) * Math.PI / 180 * GYRO_SENS, -MAX_ORBIT, MAX_ORBIT);
}

// ========== File upload ==========

uploadBtn.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', () => {
  const f = fileInput.files[0];
  if (!f) return;
  if (currentBlobUrl) URL.revokeObjectURL(currentBlobUrl);
  currentBlobUrl = URL.createObjectURL(f);
  loadScene(currentBlobUrl, f.name);
  fileInput.value = '';
});

// ========== Resize ==========

new ResizeObserver(() => {
  if (!viewer?.camera) return;
  const { width, height } = card.getBoundingClientRect();
  const renderer = viewer.renderer || viewer.renderModule?.renderer;
  if (renderer) {
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(width, height);
  }
  viewer.camera.aspect = width / height;
  viewer.camera.updateProjectionMatrix();
}).observe(card);

// ========== Start ==========

loadScene('./scene.ksplat');
